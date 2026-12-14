import type { Entity } from '@kharos/engine/ecs'
import { isReady } from '../base/buildings'
import { NONE, isOwn, ownerOf } from '../common'
import { Airlift, Boarding, Building, Collection, Hauler, Inventory, Path, Position, SupplyLine, Wanted } from '../components'
import { GOODS, ORES, ORE_OF, isOre, isProduct, resourceOf, totalOf, type Good, type Ore } from '../economy/resources'
import { amountOf, roomFor } from '../economy/storage'
import { hasResearch } from '../economy/topics'
import { networkOf } from '../economy/zones'
import type { PlayerCommand } from '../orders/command'
import type { GameView, Sim } from '../state'
import { depositAt, reserveLeft } from '../terrain/deposits'
import { takeOff } from '../units/landing'
import { flowsOf } from './flows'
import { carriedBy, dropJob, releaseHauler, unreachable } from './haulers'

export function mineOre(sim: GameView, mine: Entity): Ore | undefined {
  const position = sim.world.get(mine, Position)
  const kind = position ? depositAt(sim, position.x, position.y)?.kind : undefined
  return kind === undefined ? undefined : ORE_OF[kind]
}

const stationOf = (sim: GameView, player: number, entity: Entity) =>
  isReady(sim, player, entity) && sim.world.has(entity, Wanted) && sim.world.has(entity, Inventory)

export function knownGood(sim: GameView, player: number, good: Good) {
  if (isOre(good)) return hasResearch(sim, player, good) || hasResearch(sim, player, `${resourceOf(good)}Found`)
  return hasResearch(sim, player, isProduct(good) ? good : ORE_OF[good])
}

export function stationGoods(sim: GameView, player: number, entity: Entity) {
  if (!stationOf(sim, player, entity)) return []
  const inventory = sim.world.get(entity, Inventory)!
  const wanted = sim.world.get(entity, Wanted)!.items
  const filter = sim.world.get(entity, SupplyLine)?.resource
  return GOODS.filter(good => {
    if (good === filter || amountOf(inventory, good) > 0 || wanted[good]) return true
    return knownGood(sim, player, good)
  })
}

/** Отзываем только пустые машины. Уже погруженное доезжает до прежнего получателя. */
function recall(sim: Sim, sources: Set<Entity>) {
  const { world } = sim
  for (const [truck, job, cargo] of world.query(Hauler, Inventory)) {
    if (job.full || job.order || job.route.length || !sources.has(job.from as Entity)) continue
    if (amountOf(cargo, job.resource) > 0) job.full = true
    else dropJob(sim, truck)
    world.remove(truck, Path)
  }
}

export function collectAt(sim: Sim, player: number, mines: Entity[], station: Entity) {
  if (!Array.isArray(mines) || !mines.length || (station !== NONE && !stationOf(sim, player, station))) return false
  const { world } = sim
  const sources = new Set(mines)
  for (const mine of sources) {
    if (!isReady(sim, player, mine) || world.get(mine, Building)?.type !== 'mine') return false
  }
  for (const mine of sources) {
    if (station === NONE) world.remove(mine, Collection)
    else world.set(mine, Collection, { station, lastTrip: -1 })
  }
  recall(sim, sources)
  return true
}

export function ships(filter: Good | null, good: Good) {
  return filter === null ? isOre(good) : filter === good
}

function overlaps(a: Good | null, b: Good | null) {
  return a === b || (a === null && b !== null && isOre(b)) || (b === null && a !== null && isOre(a))
}

/** Для одного груза допустим один переход между станциями. Обратная поставка другого груза допустима. */
export function canLinkSupply(sim: GameView, player: number, from: Entity, to: Entity, resource: Good | null = null) {
  if (from === to || !stationOf(sim, player, from) || !stationOf(sim, player, to)) return false
  if (resource !== null && !GOODS.includes(resource)) return false
  for (const [station, line] of sim.world.query(SupplyLine)) {
    if (station === from || !stationOf(sim, player, station) || !stationOf(sim, player, line.to as Entity)) continue
    if ((station === to || line.to === from) && overlaps(resource, line.resource)) return false
  }
  return true
}

export function linkSupply(sim: Sim, player: number, command: Extract<PlayerCommand, { type: 'linkSupply' }>) {
  const { world } = sim
  const from = command.from as Entity
  const to = command.to as Entity
  if (!stationOf(sim, player, from)) return false
  if (to === NONE) {
    world.remove(from, SupplyLine)
    recall(sim, new Set([from]))
    return true
  }
  const { resource = null, keep = 0, trucks = [] } = command
  if (!canLinkSupply(sim, player, from, to, resource)) return false
  const capacity = world.get(to, Inventory)!.capacity
  const target = command.target ?? capacity
  if (!Number.isSafeInteger(keep) || keep < 0 || keep > world.get(from, Inventory)!.capacity ||
    !Number.isSafeInteger(target) || target <= 0 || target > capacity || !Array.isArray(trucks)) return false
  const assigned = new Set(trucks as Entity[])
  for (const truck of assigned) if (!isOwn(sim, player, truck) || !world.has(truck, Hauler)) return false
  for (const [other, line] of world.query(SupplyLine)) {
    if (other !== from && isOwn(sim, player, other) && line.trucks.some(id => assigned.has(id as Entity))) {
      world.set(other, SupplyLine, { trucks: line.trucks.filter(id => !assigned.has(id as Entity)) })
    }
  }
  const previous = world.get(from, SupplyLine)?.trucks
  for (const truck of assigned) {
    const job = world.get(truck, Hauler)!
    if (previous?.includes(truck) || job.order || world.has(truck, Airlift) || world.has(truck, Boarding)) continue
    takeOff(sim, truck)
    // Новое закрепление заменяет постоянный маршрут. Начатую доставку завершаем с грузом.
    if (!job.route.length && job.to !== NONE && carriedBy(sim, truck)) {
      job.mine = job.pickup = job.supply = NONE
      job.salvage = undefined
      job.serve = []
      job.full = true
    } else releaseHauler(sim, truck)
    world.remove(truck, Path)
  }
  world.set(from, SupplyLine, { to, resource, keep, target, trucks: [...assigned], waiting: {}, lastTrip: {} })
  recall(sim, new Set([from]))
  return true
}

/** Общая для труб, маршрутов и грузовиков проверка адреса. Только разовый ручной рейс её обходит. */
export function permitsRoute(sim: GameView, from: Entity, to: Entity, good: Good) {
  const collection = sim.world.get(from, Collection)
  if (collection) return collection.station === to
  const line = sim.world.get(from, SupplyLine)
  if (!line || !ships(line.resource, good)) return true
  if (line.to === to) return true
  if (sim.world.has(to, Wanted)) return false
  if (!isOre(good)) return true
  const local = networkOf(sim, from)
  return local !== undefined && local === networkOf(sim, to)
}

export function lineBetween(sim: GameView, from: Entity, to: Entity, good: Good) {
  const line = sim.world.get(from, SupplyLine)
  return line?.to === to && ships(line.resource, good) ? line : undefined
}

type Status = 'lost' | 'blocked' | 'full' | 'waiting' | 'active'
function status(sim: GameView, from: Entity, to: Entity, goods: readonly Good[]): Status {
  if (!stationOf(sim, ownerOf(sim, from), to)) return 'lost'
  const { incoming } = flowsOf(sim)
  const pending = incoming.get(to)
  if (goods.some(good => pending?.[good])) return 'active'
  if (unreachable(sim, from) || unreachable(sim, to)) return 'blocked'
  const inventory = sim.world.get(to, Inventory)!
  const quotas = stationIntakes(sim).get(to)
  const active = goods.filter(good => quotas?.has(good))
  if (active.length && active.every(good => roomFor(inventory, good, pending) <= 0 ||
    amountOf(inventory, good) >= quotas!.get(good)!.target - 1e-6)) return 'full'
  return 'waiting'
}

export function collectionStatus(sim: GameView, mine: Entity) {
  const collection = sim.world.get(mine, Collection)
  const ore = collection && mineOre(sim, mine)
  return collection && status(sim, mine, collection.station as Entity, ore ? [ore] : [])
}

export function lineStatus(sim: GameView, from: Entity) {
  const line = sim.world.get(from, SupplyLine)
  return line && status(sim, from, line.to as Entity, line.resource ? [line.resource] : ORES)
}

export interface Intake {
  target: number
  sources: Entity[]
}

/** Доли отсека считаем по активным видам, а не по числу шахт. Уже принятый груз остаётся на месте. */
export function stationIntakes(sim: GameView) {
  const { world } = sim
  const intakes = new Map<Entity, Map<Good, Intake>>()
  function add(from: Entity, to: Entity, good: Good, target: number) {
    let byGood = intakes.get(to)
    if (!byGood) intakes.set(to, byGood = new Map())
    const intake = byGood.get(good)
    if (intake) {
      intake.sources.push(from)
      intake.target = Math.max(intake.target, target)
    } else byGood.set(good, { sources: [from], target })
  }
  for (const [mine, collection, pos, cargo] of world.query(Collection, Position, Inventory)) {
    const to = collection.station as Entity
    const player = ownerOf(sim, mine)
    if (!isReady(sim, player, mine) || !stationOf(sim, player, to)) continue
    const ore = mineOre(sim, mine)
    if (ore && (amountOf(cargo, ore) > 0 || reserveLeft(sim, pos.x, pos.y) > 0)) add(mine, to, ore, Infinity)
  }
  for (const [from, line, cargo] of world.query(SupplyLine, Inventory)) {
    const to = line.to as Entity
    const player = ownerOf(sim, from)
    if (!stationOf(sim, player, from) || !stationOf(sim, player, to)) continue
    if (line.resource) add(from, to, line.resource, line.target)
    else for (const ore of ORES) {
      if (amountOf(cargo, ore) > 0 || intakes.get(from)?.has(ore)) add(from, to, ore, line.target)
    }
  }
  for (const [to, byGood] of intakes) {
    const inventory = world.get(to, Inventory)!
    const wanted = world.get(to, Wanted)!.items
    let room = Math.max(0, inventory.capacity - totalOf(wanted))
    // Короткие заказы освобождают место остальным видам. Не считаем обычный заказ дважды.
    const extra = (good: Good, intake: Intake) => Math.max(0, intake.target - (wanted[good] ?? 0))
    let count = byGood.size
    for (const [good, intake] of [...byGood].sort(([a, x], [b, y]) => extra(a, x) - extra(b, y))) {
      const part = Math.min(extra(good, intake), room / count)
      intake.target = (wanted[good] ?? 0) + part
      room -= part
      count--
    }
  }
  return intakes
}
