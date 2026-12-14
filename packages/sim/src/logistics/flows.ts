import type { Entity } from '@kharos/engine/ecs'
import { isStore } from '../base/buildings'
import type { CarryOrder } from './carrying'
import { NONE, isOwn } from '../common'
import { Airlift, Batch, Fetch, Hauler, Inventory, Site, Trade } from '../components'
import { deliveredTo } from '../economy/inventory'
import type { Amounts, Good } from '../economy/resources'
import type { GameView, Sim } from '../state'
import { amountOf, roomFor } from '../economy/storage'

/** Снимок рейсов и пачек на один проход системы. После назначения нового рейса учитывают его в обоих направлениях. */
export interface Flows {
  incoming: Map<Entity, Amounts>
  outgoing: Map<Entity, Amounts>
  /** Остаток, который приёмники линий держат для своих потребителей. */
  targets?: Map<Entity, Amounts>
}

export const emptyFlows = (): Flows => ({ incoming: new Map(), outgoing: new Map() })

export const addCargo = (map: Map<Entity, Amounts>, entity: Entity, resource: Good, amount: number) => {
  if (amount <= 0) return
  let amounts = map.get(entity)
  if (!amounts) {
    amounts = {}
    map.set(entity, amounts)
  }
  amounts[resource] = (amounts[resource] ?? 0) + amount
}

/** При сборе ничейных грузов считаем только свои брони. Чужой рейс не даёт прав на кучу до погрузки. */
export function flowsOf(sim: GameView, except = NONE as Entity, player?: number): Flows {
  const flows = emptyFlows()
  countPipeDeliveries(sim, flows)
  // Дробные партии суммируются в одном порядке на каждом тике.
  const hasManualOrders = countAutomaticTrips(sim, flows, except, player)
  if (hasManualOrders) countManualTrips(sim, flows, except, player)
  countBuilderTrips(sim, flows, except)
  if (sim.world.count(Airlift)) {
    for (const [plane, flight, cargo] of sim.world.query(Airlift, Inventory)) {
      if (plane !== except && flight.from !== NONE) {
        addCargo(flows.outgoing, flight.from as Entity, flight.resource, flight.amount - amountOf(cargo, flight.resource))
      }
    }
  }
  return flows
}

function countPipeDeliveries(sim: GameView, flows: Flows) {
  // Пачки в трубах, ещё не пришедшие: их груз уже ушёл со склада отправителя.
  sim.world.batch([Batch], (_, batch) => {
    if (batch.arrive > sim.time.tick) addCargo(flows.incoming, batch.to as Entity, batch.resource, batch.amount)
  })
}

function countBuilderTrips(sim: GameView, flows: Flows, except: Entity) {
  for (const [builder, fetch, cargo] of sim.world.query(Fetch, Inventory)) {
    if (builder === except) continue
    const carried = amountOf(cargo, fetch.resource)
    // После погрузки строитель везёт на эту площадку не больше указанного в поручении.
    const delivery = fetch.full ? Math.min(carried, fetch.amount) : Math.max(carried, fetch.amount)
    addCargo(flows.incoming, fetch.to as Entity, fetch.resource, delivery)
    if (!fetch.full && fetch.from !== NONE) {
      addCargo(flows.outgoing, fetch.from as Entity, fetch.resource, fetch.amount - carried)
    }
  }
}

function countAutomaticTrips(sim: GameView, flows: Flows, except: Entity, player?: number) {
  let hasManualOrders = false
  sim.world.batch([Hauler, Inventory], (truck, hauler, cargo) => {
    if (truck === except || (player !== undefined && !isOwn(sim, player, truck))) return
    if (hauler.order) hasManualOrders = true
    if (hauler.to === NONE && hauler.from === NONE) return
    const carried = amountOf(cargo, hauler.resource)
    if (hauler.to !== NONE) {
      const delivery = hauler.full ? carried : Math.max(carried, hauler.amount)
      addCargo(flows.incoming, hauler.to as Entity, hauler.resource, delivery)
    }
    if (!hauler.full && hauler.from !== NONE) {
      addCargo(flows.outgoing, hauler.from as Entity, hauler.resource, hauler.amount - carried)
    }
  })
  return hasManualOrders
}

/** Сколько ручной рейс довезёт: остаток поручения, ограниченный грузом или доступным местом под него. */
export function manualTripAmount(order: CarryOrder, cargo: ReturnType<typeof Inventory.create>, carried: number) {
  const load = order.full ? carried : carried + roomFor(cargo, order.resource)
  return Math.min(order.left, load)
}

function countManualTrips(sim: GameView, flows: Flows, except: Entity, player?: number) {
  sim.world.batch([Hauler, Inventory], (truck, hauler, cargo) => {
    const order = hauler.order
    if (truck === except || !order || (player !== undefined && !isOwn(sim, player, truck))) return
    const carried = amountOf(cargo, order.resource)
    const planned = manualTripAmount(order, cargo, carried)
    addCargo(flows.incoming, order.to as Entity, order.resource, planned)
    if (!order.full && order.from !== NONE) {
      addCargo(flows.outgoing, order.from as Entity, order.resource, planned - carried)
    }
  })
}

export const incomingTo = (sim: Sim, entity: Entity, resource: Good) => flowsOf(sim).incoming.get(entity)?.[resource] ?? 0

function reservedForSale(sim: GameView, entity: Entity, resource: Good) {
  const order = sim.world.get(entity, Trade)
  return order && order.resource === resource ? deliveredTo(sim, entity) : 0
}

// Открытая продажа удерживает товар в космопорте. Остальные рейсы оставляют также резерв игрока.
function withdrawable(sim: GameView, entity: Entity, resource: Good, keepReserve: boolean) {
  const inventory = sim.world.get(entity, Inventory)
  if (!inventory) return 0
  const reserve = keepReserve ? inventory.reserve ?? 0 : 0
  return Math.max(0, amountOf(inventory, resource) - reservedForSale(sim, entity, resource) - reserve)
}

/** Сколько груза можно потратить на нужды самого здания. */
export const spareOf = (sim: GameView, entity: Entity, resource: Good) => withdrawable(sim, entity, resource, false)

/** Сколько груза склад отдаст по заявке или маршруту. */
export const givenBy = (sim: GameView, entity: Entity, resource: Good, sale = false) => withdrawable(sim, entity, resource, !sale)

export function setReserve(sim: Sim, player: number, buildings: Entity[], amount: number) {
  if (!Number.isFinite(amount)) return false
  let accepted = false
  for (const building of new Set(buildings)) {
    const inventory = sim.world.get(building, Inventory)
    if (!inventory || !isStore(sim, building) || sim.world.has(building, Site) || !isOwn(sim, player, building)) continue
    inventory.reserve = Math.max(0, Math.min(inventory.capacity, Math.round(amount)))
    accepted = true
  }
  return accepted
}

/** Сколько груза можно забрать со склада, кроме того, что уже обещано другим грузовикам; sale — берёт продажа, см. givenBy. */
export const availableIn = (sim: GameView, flows: Flows, entity: Entity, resource: Good, sale = false) =>
  Math.max(0, givenBy(sim, entity, resource, sale) - (flows.outgoing.get(entity)?.[resource] ?? 0))

export function spaceFor(sim: Sim, truck: Entity, to: Entity, resource: Good, flows = flowsOf(sim, truck)) {
  const inventory = sim.world.get(to, Inventory)
  return inventory ? roomFor(inventory, resource, flows.incoming.get(to)) : 0
}
