import type { Entity } from '@kharos/engine/ecs'
import { buildingSpec, levelFactor } from '../base/buildings'
import { NONE, isOwn } from '../common'
import { Building, Doomed, Flight, Hauler, Inventory, Landing, Owner, Path, Position, Site, Unit } from '../components'
import { powerSupply } from '../economy/income'
import { amountOf, take } from '../economy/storage'
import { dropJob } from '../logistics/haulers'
import type { GameView, Sim } from '../state'
import { orderMove } from './destination'
import { fieldGoods, type FlightGood, unitSpec } from './unitTypes'

const REACH = 3
const MARGIN = 4
type Tank = ReturnType<typeof Flight.create>

interface Pad {
  id: Entity
  x: number
  y: number
  good: FlightGood
  radius: number
  secondsPerCell?: number
  rate: number
  stock?: ReturnType<typeof Inventory.create>
  crew: { clients: number }
}

/** У каждой станции один общий предел мощности. Неисправная остаётся местом ожидания. */
function stations(sim: GameView) {
  const { world } = sim
  const pads = new Map<number, Pad[]>()
  const supply = powerSupply(sim)
  function add(player: number, pad: Pad) {
    let list = pads.get(player)
    if (!list) pads.set(player, list = [])
    list.push(pad)
  }
  world.batch([Building, Owner, Position], (id, building, owner, at) => {
    const { service, width, height } = buildingSpec(building.type)
    if (!service || world.has(id, Site)) return
    const stock = service.good === 'kerosene' ? world.get(id, Inventory) : undefined
    const ready = service.good !== 'kerosene' || stock && amountOf(stock, 'kerosene') > 1e-8
    add(owner.player, {
      id, x: at.x + width / 2, y: at.y + height / 2, good: service.good, stock, radius: REACH, crew: { clients: 0 },
      rate: ready ? service.rate * (supply.get(id) ?? 0) * levelFactor(building.level) : 0,
    })
  })
  // У машины два раздельных отсека, но одна бригада. На ходу её нельзя выбрать местом обслуживания.
  world.batch([Unit, Inventory, Owner, Position], (id, unit, stock, owner, at) => {
    const field = unitSpec(unit.type).fieldService
    if (!field || world.has(id, Path) || world.has(id, Doomed)) return
    const crew = { clients: 0 }
    for (const good of fieldGoods(sim, owner.player, unit.type)) {
      add(owner.player, {
        id, x: at.x, y: at.y, good, stock, crew, radius: field.radius, secondsPerCell: field.secondsPerCell,
        rate: amountOf(stock, good) > 1e-8 ? field.rate : 0,
      })
    }
  })
  return pads
}

function nearest(list: Pad[] | undefined, good: FlightGood, x: number, y: number, spare: number, parked: boolean) {
  let best: Pad | undefined
  let distance = Infinity
  let score = Infinity
  for (const pad of list ?? []) {
    if (pad.good !== good) continue
    const range = Math.sqrt((pad.x - x) ** 2 + (pad.y - y) ** 2)
    if (best?.rate && !pad.rate) continue
    // В тылу выгоднее зарядиться от сети. Машина с расходным запасом нужна у переднего края.
    const inPlace = parked && range <= pad.radius
    const detour = pad.secondsPerCell && pad.rate ? Math.min(good === 'batteries' ? 12 : 5, Math.max(0, spare - range)) : 0
    const cost = inPlace ? (pad.secondsPerCell ? 0 : -1) : range + detour
    if (!!best?.rate === !!pad.rate && cost >= score) continue
    score = cost
    best = pad
    distance = range
  }
  return { pad: best, distance }
}

function refuel(flight: Tank, pad: Pad, capacity: number, tank: number, step: number) {
  let fraction = Math.min(1 - flight.seconds / capacity, pad.rate * step / pad.crew.clients)
  if (pad.stock) fraction = take(pad.stock, pad.good, fraction * tank) / tank
  flight.seconds += fraction * capacity
  if (flight.seconds >= capacity - 1e-8) flight.seconds = capacity
}

function resume(sim: Sim, id: Entity, flight: Tank) {
  flight.phase = 'flying'
  flight.station = NONE
  if (flight.destination) {
    // Разовый перелёт повторяем один раз. Слишком далёкая цель не запускает бесконечные рейсы.
    const { x, y } = flight.destination
    flight.destination = undefined
    orderMove(sim, id, x, y)
  }
}

/** Приказ до срабатывания резерва сохраняет маршрут, очередь и пассажиров. */
export function recallable(sim: GameView, player: number, units: Iterable<Entity>) {
  const { world } = sim
  const ready: Entity[] = []
  if (!sim.rules.flightConsumption) return ready
  let pads: Pad[] | undefined
  for (const id of units) {
    const flight = world.get(id, Flight)
    if (!flight || flight.phase !== 'flying' || !isOwn(sim, player, id) || world.has(id, Landing) || world.has(id, Doomed)) continue
    const unit = world.get(id, Unit)
    const drive = unit && unitSpec(unit.type).flight
    if (!drive || drive.seconds - flight.seconds < 1) continue
    pads ??= stations(sim).get(player) ?? []
    if (pads.some(pad => pad.good === drive.good && pad.rate > 0)) ready.push(id)
  }
  return ready
}

export function recallFlights(sim: Sim, player: number, units: number[]) {
  if (!Array.isArray(units)) return false
  const accepted = recallable(sim, player, units as Entity[])
  for (const id of accepted) sim.world.get(id, Flight)!.phase = 'returning'
  return accepted.length > 0
}

/**
 * Перед движением резервируем обратный путь с учётом разворота. Патруль, рейс и ручной груз остаются
 * у своих систем. На нуле без станции борт теряет обзор и ждёт восстановления инфраструктуры.
 */
export function serviceFlights(sim: Sim) {
  const { world, time } = sim
  if (!world.count(Flight)) return
  if (!sim.rules.flightConsumption) {
    for (const [id, flight, unit] of world.query(Flight, Unit)) {
      if (flight.phase !== 'flying') {
        world.remove(id, Path)
        resume(sim, id, flight)
      }
      flight.station = NONE
      flight.seconds = unitSpec(unit.type).flight!.seconds
    }
    return
  }
  const pads = stations(sim)
  const clients: { id: Entity; flight: Tank; pad: Pad; capacity: number; tank: number }[] = []
  for (const [id, flight, unit, owner, at] of world.query(Flight, Unit, Owner, Position)) {
    const spec = unitSpec(unit.type)
    const drive = spec.flight!
    const landing = world.get(id, Landing)
    const path = world.get(id, Path)
    const inbound = flight.phase !== 'flying'
    const spare = Math.max(0, flight.seconds - MARGIN) * spec.speed
    const { pad, distance } = nearest(pads.get(owner.player), drive.good, at.x, at.y, spare, !path && !inbound)
    const reserve = Math.max(0.15 * drive.seconds, pad ? distance / spec.speed + MARGIN : 0)
    // При срыве раннего пополнения запас ещё позволяет самостоятельно закончить задание.
    if (inbound && !pad?.rate && flight.seconds > reserve) {
      // Замена пути выполняется сразу, удаление при обходе ECS отложено до конца цикла.
      if (path && !flight.destination) world.remove(id, Path)
      resume(sim, id, flight)
      continue
    }
    if (!inbound) {
      flight.station = NONE
      if (!path) flight.destination = undefined
    }
    // Над площадкой стоянка бесплатна. Пролёт через неё с заданным курсом заряд не даёт.
    if (pad && distance <= pad.radius && (inbound || !path && !landing?.rising)) {
      if (path) world.remove(id, Path)
      if (flight.seconds >= drive.seconds) continue
      flight.station = pad.id
      if (inbound || flight.seconds === 0) flight.phase = pad.rate ? 'servicing' : 'waiting'
      if (pad.rate) {
        pad.crew.clients++
        const tank = drive.good === 'batteries' && pad.secondsPerCell
          ? drive.seconds / pad.secondsPerCell : spec.materials![drive.good]!
        clients.push({ id, flight, pad, capacity: drive.seconds, tank })
      }
      continue
    }
    if (landing?.height === 0) continue
    flight.seconds = Math.max(0, flight.seconds - time.step)
    if (landing) continue
    if (!pad) {
      if (!inbound && flight.seconds > 0) continue
      if (path) world.remove(id, Path)
      flight.station = NONE
      flight.phase = 'waiting'
      const job = world.get(id, Hauler)
      if (job && !job.order && !job.route.length) dropJob(sim, id)
      continue
    }
    if (!inbound && flight.seconds > reserve) continue
    flight.phase = 'returning'
    flight.station = pad.id
    if (path?.points[0] !== pad.x || path.points[1] !== pad.y) {
      world.set(id, Path, Path.create({ points: [pad.x, pad.y], goalX: Math.floor(pad.x), goalY: Math.floor(pad.y), near: pad.radius }))
    }
  }
  for (const { id, flight, pad, capacity, tank } of clients) {
    refuel(flight, pad, capacity, tank, time.step)
    if (flight.seconds === capacity) resume(sim, id, flight)
  }
}
