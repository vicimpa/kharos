import type { Entity } from '@kharos/engine/ecs'
import { NONE, isOwn, ownerOf } from '../common'
import { Landing, Airlift, Boarding, Building, Converting, Doomed, Inventory, Passenger, Path, Position, Unit } from '../components'
import { amountOf, centerOf, loadOf, reaches, transfer } from '../economy/inventory'
import { GOODS, type Good } from '../economy/resources'
import { stopUnit } from '../orders/assignments'
import type { PlayerCommand } from '../orders/command'
import type { GameView, Sim } from '../state'
import { orderMove } from '../units/destination'
import { servicing, unitSpec } from '../units/unitTypes'
import { dropItems } from './drops'
import { availableIn, flowsOf, givenBy } from './flows'
import { board, land } from './passengers'

type Flight = ReturnType<typeof Airlift.create>
type Ticket = Extract<PlayerCommand, { type: 'airlift' }>
const EPSILON = 1e-9
const BOARD_RADIUS = 2.5
/** Через сколько секунд без продвижения оставить пассажира на земле и отправить остальных. */
const BOARD_TIMEOUT = 30

function seatCost(sim: GameView, player: number, entity: Entity) {
  const { world } = sim
  const unit = world.get(entity, Unit)
  if (!unit || !isOwn(sim, player, entity) || world.has(entity, Doomed) || world.has(entity, Converting)) return 0
  const inventory = world.get(entity, Inventory)
  if (inventory && loadOf(inventory) > EPSILON) return 0
  return unitSpec(unit.type).boardingSize ?? 0
}

/** HUD и хост укладывают пассажиров в том же порядке, что и при реальной посадке. */
export function airliftPlan(sim: GameView, plane: Entity, selection: readonly number[]) {
  const { world } = sim
  const type = world.get(plane, Unit)?.type
  const seats = type ? unitSpec(type).seats ?? 0 : 0
  const player = ownerOf(sim, plane)
  const inventory = world.get(plane, Inventory)
  const share = inventory && seats ? inventory.capacity / seats : 0
  const carried = inventory && share ? Math.ceil(loadOf(inventory) / share) : 0
  const units: Entity[] = []
  let free = seats - carried
  let left = free
  let trips = carried ? 1 : 0
  for (const entity of new Set(selection as readonly Entity[])) {
    const size = seatCost(sim, player, entity)
    if (!size || size > seats || world.has(entity, Boarding)) continue
    if (size > left) {
      left = seats
      trips++
    }
    if (!trips) trips = 1
    units.push(entity)
    left -= size
    if (trips === 1) free = left
  }
  return { trips, seats, free, cargo: free * share, units }
}

function enqueue(sim: Sim, player: number, plane: Entity, flight: Flight, units: Entity[]) {
  for (const unit of units) {
    stopUnit(sim, player, unit)
    sim.world.add(unit, Boarding({ plane }))
    flight.waiting.push(unit)
  }
}

/** Число целых единиц на складе, доступных для явной загрузки пустого борта. */
export function airCargoAt(sim: GameView, plane: Entity, from: Entity, resource: Good, flows = flowsOf(sim, plane)) {
  const { world } = sim
  const type = world.get(plane, Unit)?.type
  const cargo = world.get(plane, Inventory)
  if (!type || !unitSpec(type).seats || !cargo || loadOf(cargo) || world.has(plane, Airlift)) return 0
  if (!world.has(from, Building) || !isOwn(sim, ownerOf(sim, plane), from)) return 0
  return Math.floor(Math.min(cargo.capacity, availableIn(sim, flows, from, resource)))
}

export function startAirlift(sim: Sim, player: number, order: Ticket) {
  const { world } = sim
  const plane = order.plane as Entity
  const at = world.get(plane, Position)
  if (!at || !isOwn(sim, player, plane) || world.has(plane, Airlift) || world.has(plane, Doomed) || !Array.isArray(order.units)) return false
  const plan = airliftPlan(sim, plane, order.units)
  if (!plan.seats || (order.units.length && !plan.units.length)) return false
  const cargo = world.get(plane, Inventory)!
  const { x, y, repeat = false, resource = 'metal', amount = 0 } = order
  const from = (order.from ?? NONE) as Entity
  if (typeof repeat !== 'boolean' || !Number.isSafeInteger(amount) || amount < 0 || !GOODS.includes(resource)) return false
  if (from !== NONE || amount) {
    if (!amount || !order.resource || amount > plan.cargo || airCargoAt(sim, plane, from, resource) < amount) return false
  }
  if (!repeat && !plan.units.length && !amount && !loadOf(cargo)) return false
  stopUnit(sim, player, plane)
  world.add(plane, Airlift({ x, y, homeX: Math.floor(at.x), homeY: Math.floor(at.y), repeat, from, resource, amount }))
  enqueue(sim, player, plane, world.get(plane, Airlift)!, plan.units)
  return true
}

export function embark(sim: Sim, player: number, plane: Entity, units: number[]) {
  const flight = sim.world.get(plane, Airlift)
  if (!flight?.repeat || !isOwn(sim, player, plane) || !Array.isArray(units) || sim.world.has(plane, Doomed)) return false
  const plan = airliftPlan(sim, plane, units)
  if (!plan.units.length) return false
  enqueue(sim, player, plane, flight, plan.units)
  return true
}

/** Отмена снимает очередь. Уже севшие завершают рейс, с занятой площадки возвращаются к месту сбора. */
export function stopAirlift(sim: Sim, player: number, plane: Entity) {
  const { world } = sim
  const flight = world.get(plane, Airlift)
  if (!flight || !isOwn(sim, player, plane)) return false
  if (!flight.aboard.length && (!loadOf(world.get(plane, Inventory)!) || flight.phase !== 'fly')) {
    world.remove(plane, Path)
    world.remove(plane, Airlift)
    return true
  }
  for (const id of flight.waiting) {
    const entity = id as Entity
    if (world.get(entity, Boarding)?.plane === plane) stopUnit(sim, player, entity)
  }
  flight.waiting.length = 0
  flight.repeat = false
  flight.from = NONE
  if (flight.phase === 'blocked' || flight.phase === 'collect') {
    flight.x = flight.homeX
    flight.y = flight.homeY
  }
  flight.phase = 'fly'
  world.remove(plane, Path)
  return true
}

function approach(sim: Sim, plane: Entity, x: number, y: number) {
  const at = sim.world.get(plane, Position)!
  if (Math.hypot(x + 0.5 - at.x, y + 0.5 - at.y) < 1) {
    sim.world.remove(plane, Path)
    return true
  }
  if (!sim.world.has(plane, Path)) orderMove(sim, plane, x, y, undefined, 0, 0.5)
  return false
}

/** Забираем партию со склада лучом борта. Если источник пропал, довозим уже погруженное. */
function load(sim: Sim, player: number, plane: Entity, flight: Flight) {
  const { world } = sim
  const source = flight.from as Entity
  if (!isOwn(sim, player, source) || !world.has(source, Building)) return true
  const want = Math.min(flight.amount - amountOf(world.get(plane, Inventory)!, flight.resource), givenBy(sim, source, flight.resource))
  if (want <= EPSILON) return true
  if (!reaches(sim, source, plane)) {
    const at = centerOf(sim, source)
    approach(sim, plane, Math.floor(at.x), Math.floor(at.y))
    return false
  }
  world.remove(plane, Path)
  return transfer(sim, source, plane, flight.resource, want) >= want - EPSILON
}

function collect(sim: Sim, plane: Entity, player: number, flight: Flight) {
  const { world } = sim
  const seats = unitSpec(world.get(plane, Unit)!.type).seats!
  const cargo = world.get(plane, Inventory)!
  const reserved = Math.ceil(Math.max(flight.amount, loadOf(cargo)) * seats / cargo.capacity)
  let free = seats - reserved
  for (const id of flight.aboard) {
    const passenger = world.get(id as Entity, Passenger)
    if (passenger) free -= unitSpec(passenger.unit.type).boardingSize!
  }
  const at = world.get(plane, Position)!
  // К борту одновременно идут только пассажиры текущего рейса. В очереди сохраняем порядок групп.
  let coming = 0
  while (coming < flight.waiting.length && free > 0) {
    const entity = flight.waiting[coming] as Entity
    const ticket = world.get(entity, Boarding)
    const size = seatCost(sim, player, entity)
    if (!size || ticket?.plane !== plane) {
      if (ticket?.plane === plane) world.remove(entity, Boarding)
      flight.waiting.splice(coming, 1)
      continue
    }
    if (size > free) break
    const unit = world.get(entity, Position)!
    const distance = Math.hypot(unit.x - at.x, unit.y - at.y)
    if (distance > BOARD_RADIUS) {
      if (ticket.best < 0 || distance < ticket.best - 0.25) {
        ticket.best = distance
        ticket.progress = sim.time.tick
      } else if ((sim.time.tick - ticket.progress) * sim.time.step >= BOARD_TIMEOUT) {
        stopUnit(sim, player, entity)
        flight.waiting.splice(coming, 1)
        continue
      }
      if (!world.has(entity, Path) && (sim.time.tick + entity) % 10 === 0) {
        orderMove(sim, entity, flight.homeX, flight.homeY, undefined, 0, BOARD_RADIUS - 1)
      }
      coming++
    } else {
      stopUnit(sim, player, entity)
      board(world, plane, entity)
      flight.waiting.splice(coming, 1)
      flight.aboard.push(entity)
    }
    free -= size
  }
  if (coming) return
  if (flight.from !== NONE) flight.phase = 'load'
  else if (flight.aboard.length || loadOf(cargo)) flight.phase = 'fly'
  else if (!flight.repeat) world.remove(plane, Airlift)
}

/** После движения и сброса лучей. Обрабатываем борта последовательно, чтобы занятые места сразу видел следующий. */
export function airlifts(sim: Sim) {
  const { world } = sim
  if (!world.count(Airlift)) return
  const planes = Array.from(world.query(Airlift), ([plane]) => plane)
  for (const plane of planes) {
    if (world.has(plane, Doomed) || servicing(sim, plane) || world.has(plane, Landing)) continue
    const flight = world.get(plane, Airlift)!
    const player = ownerOf(sim, plane)
    if (flight.phase === 'return') {
      // Не летим пустыми за группой, которая успела отменить посадку.
      while (flight.waiting.length && world.get(flight.waiting[0] as Entity, Boarding)?.plane !== plane) flight.waiting.shift()
      if (!flight.waiting.length) {
        world.remove(plane, Path)
        if (!flight.repeat) world.remove(plane, Airlift)
        continue
      }
      if (!approach(sim, plane, flight.homeX, flight.homeY)) continue
      flight.phase = 'collect'
    }
    if (flight.phase === 'collect') {
      collect(sim, plane, player, flight)
      continue
    }
    if (flight.phase === 'load') {
      if (!load(sim, player, plane, flight)) continue
      flight.from = NONE
      flight.amount = 0
      world.remove(plane, Path)
      flight.phase = flight.aboard.length || loadOf(world.get(plane, Inventory)!) ? 'fly' : 'return'
      continue
    }
    if (flight.phase === 'blocked' && (sim.time.tick + plane) % 10 !== 0) continue
    if (!approach(sim, plane, flight.x, flight.y)) continue
    if (!land(sim, flight.aboard, flight.x, flight.y)) {
      flight.phase = 'blocked'
      continue
    }
    const cargo = world.get(plane, Inventory)!
    if (loadOf(cargo)) {
      dropItems(sim, flight.x, flight.y, cargo.items)
      cargo.items = {}
    }
    if (flight.waiting.length || flight.repeat) flight.phase = 'return'
    else world.remove(plane, Airlift)
  }
}
