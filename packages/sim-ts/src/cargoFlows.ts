import type { Entity } from '@kharos/ecs'
import { isStore } from './buildings'
import { NONE, isOwn } from './common'
import { Batch, Fetch, Hauler, Inventory, Site, Trade } from './components'
import { deliveredTo } from './inventory'
import type { Amounts, Good } from './resources'
import type { Sim } from './sim'
import { amountOf, roomFor } from './storage'

/** Снимок рейсов и пачек на один проход системы. После назначения нового рейса учитывают его в обоих направлениях. */
export interface Flows {
  incoming: Map<Entity, Amounts>
  outgoing: Map<Entity, Amounts>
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

/**
 * Что сейчас везут грузовики, трубы и строители. Набравший груз везёт то, что в кузове; ещё не набравший обещал привезти
 * и забрать столько, сколько в его работе.
 */
export function flowsOf(sim: Sim, except = NONE as Entity): Flows {
  const flows = emptyFlows()
  // Пачки в трубах, ещё не пришедшие: их груз уже ушёл со склада отправителя.
  for (const [, batch] of sim.world.query(Batch)) {
    if (batch.arrive > sim.time.tick) addCargo(flows.incoming, batch.to as Entity, batch.resource, batch.amount)
  }
  countTruckTrips(sim, flows, except)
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
  return flows
}

function countTruckTrips(sim: Sim, flows: Flows, except: Entity) {
  let hasManualOrders = false
  for (const [truck, hauler, cargo] of sim.world.query(Hauler, Inventory)) {
    if (truck === except) continue
    if (hauler.order) hasManualOrders = true
    if (hauler.to === NONE && hauler.from === NONE) continue
    const carried = amountOf(cargo, hauler.resource)
    if (hauler.to !== NONE) {
      const delivery = hauler.full ? carried : Math.max(carried, hauler.amount)
      addCargo(flows.incoming, hauler.to as Entity, hauler.resource, delivery)
    }
    if (!hauler.full && hauler.from !== NONE) {
      addCargo(flows.outgoing, hauler.from as Entity, hauler.resource, hauler.amount - carried)
    }
  }
  if (!hasManualOrders) return

  // Порядок сложения дробных партий влияет на остаток. Ручные рейсы учитываются после автоматических.
  for (const [truck, hauler, cargo] of sim.world.query(Hauler, Inventory)) {
    const order = hauler.order
    if (truck === except || !order) continue
    const carried = amountOf(cargo, order.resource)
    const planned = Math.min(order.left, cargo.capacity)
    const delivery = order.full ? carried : Math.max(carried, planned)
    addCargo(flows.incoming, order.to as Entity, order.resource, delivery)
    if (!order.full && order.from !== NONE) {
      addCargo(flows.outgoing, order.from as Entity, order.resource, planned - carried)
    }
  }
}

/** Сколько ресурса едет на склад всеми видами транспорта. */
export const incomingTo = (sim: Sim, entity: Entity, resource: Good) => flowsOf(sim).incoming.get(entity)?.[resource] ?? 0

/** Сколько груза склада занято заявкой на продажу: его не тратят на производство. */
function reservedIn(sim: Sim, entity: Entity, resource: Good) {
  const order = sim.world.get(entity, Trade)
  return order && order.resource === resource ? deliveredTo(sim, entity) : 0
}

/**
 * Доступный груз на складе. Товар открытой продажи остаётся в космопорте. При отгрузке на обычные заявки
 * хранилище дополнительно сохраняет резерв игрока, продажа может забрать и его.
 */
function withdrawable(sim: Sim, entity: Entity, resource: Good, keepReserve: boolean) {
  const inventory = sim.world.get(entity, Inventory)
  if (!inventory) return 0
  const reserve = keepReserve ? inventory.reserve ?? 0 : 0
  return Math.max(0, amountOf(inventory, resource) - reservedIn(sim, entity, resource) - reserve)
}

/** Сколько груза можно потратить на нужды самого здания. */
export const spareOf = (sim: Sim, entity: Entity, resource: Good) => withdrawable(sim, entity, resource, false)

/** Сколько груза склад отдаст по заявке или маршруту. */
export const givenBy = (sim: Sim, entity: Entity, resource: Good, sale = false) => withdrawable(sim, entity, resource, !sale)

/**
 * Ставит своим готовым хранилищам резерв: сколько груза не выдавать. Не больше, чем хранилище вмещает; ноль — снять.
 * Не хранилища, стройки и чужое из списка выбрасываются.
 */
export function setReserve(sim: Sim, player: number, buildings: Entity[], amount: number) {
  if (!Number.isFinite(amount)) return false
  let count = 0
  for (const building of new Set(buildings)) {
    const inventory = sim.world.get(building, Inventory)
    if (!inventory || !isStore(sim, building) || sim.world.has(building, Site) || !isOwn(sim, player, building)) continue
    inventory.reserve = Math.max(0, Math.min(inventory.capacity, Math.round(amount)))
    count++
  }
  return count > 0
}

/** Сколько груза можно забрать со склада, кроме того, что уже обещано другим грузовикам; sale — берёт продажа, см. givenBy. */
export const availableIn = (sim: Sim, flows: Flows, entity: Entity, resource: Good, sale = false) =>
  Math.max(0, givenBy(sim, entity, resource, sale) - (flows.outgoing.get(entity)?.[resource] ?? 0))

/**
 * Сколько груза ещё поместится на склад для этого грузовика: место за вычетом того, что туда уже везут другие.
 * Иначе грузовики, глядя на одно свободное место, набрали бы каждый по кузову и остались с грузом, который некуда деть.
 */
export function spaceFor(sim: Sim, truck: Entity, to: Entity, resource: Good, flows = flowsOf(sim, truck)) {
  const inventory = sim.world.get(to, Inventory)
  return inventory ? roomFor(inventory, resource, flows.incoming.get(to)) : 0
}
