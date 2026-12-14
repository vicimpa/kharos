import type { Entity } from '@kharos/engine/ecs'
import { NONE, isOwn, ownerOf } from '../common'
import { Airlift, Boarding, Drop, Hauler, Inventory, Path, Position } from '../components'
import { amountOf, roomFor } from '../economy/storage'
import { GOODS, type Good } from '../economy/resources'
import type { GameView, Sim } from '../state'
import { deliveryFor } from './dispatch'
import { availableIn, flowsOf, spaceFor } from './flows'
import { releaseHauler, unreachable } from './haulers'

export const SALVAGE_RADIUS = 8

/** В районе сбора можно указывать любую точку, но выбирать груз только в прямой видимости. */
function salvagePiles(sim: GameView, player: number, x: number, y: number) {
  const piles: Entity[] = []
  for (const [id, , at] of sim.world.query(Drop, Position)) {
    if ((at.x - x) ** 2 + (at.y - y) ** 2 > SALVAGE_RADIUS ** 2) continue
    if (sim.vision.seesEntity(player, id)) piles.push(id)
  }
  return piles
}

/** Одинаковый отбор для подсветки, подсказки и хоста. Машины с неподходящим фильтром сохраняют прежнюю задачу. */
export function salvagePlan(sim: GameView, player: number, units: readonly number[], x: number, y: number) {
  const { world } = sim
  const visible = salvagePiles(sim, player, x, y)
  const trucks: Entity[] = []
  if (!visible.length) return { trucks, piles: visible }
  const offered = new Set<Good>()
  for (const id of visible) {
    const cargo = world.get(id, Inventory)!
    for (const good of GOODS) if (amountOf(cargo, good) > 0) offered.add(good)
  }
  const allowed = new Set<Good>()
  let all = false
  for (const id of new Set(units as readonly Entity[])) {
    const job = world.get(id, Hauler)
    if (!job || !isOwn(sim, player, id) || world.has(id, Airlift) || world.has(id, Boarding)) continue
    if (job.filter.length && !job.filter.some(good => offered.has(good))) continue
    trucks.push(id)
    if (!job.filter.length) all = true
    for (const good of job.filter) allowed.add(good)
  }
  const piles = all ? visible : visible.filter(id => {
    const cargo = world.get(id, Inventory)!
    for (const good of allowed) if (amountOf(cargo, good) > 0) return true
    return false
  })
  return { trucks, piles }
}

export function assignSalvage(sim: Sim, player: number, units: number[], x: number, y: number) {
  const { trucks } = salvagePlan(sim, player, units, x, y)
  for (const truck of trucks) {
    releaseHauler(sim, truck)
    sim.world.get(truck, Hauler)!.salvage = { x, y }
    sim.world.remove(truck, Path)
  }
  return trucks
}

/**
 * Один рейс собирает один вид груза в нескольких точках. Hauler.amount учитывает уже взятое,
 * поэтому обычные брони flowsOf закроют только остаток у источника и весь груз у получателя.
 */
export function nextPile(sim: Sim, truck: Entity, carried?: Good) {
  const { world } = sim
  const job = world.get(truck, Hauler)!
  const area = job.salvage
  if (!area) return false
  const cargo = world.get(truck, Inventory)!
  const at = world.get(truck, Position)!
  const player = ownerOf(sim, truck)
  const piles = salvagePiles(sim, player, area.x, area.y)
  if (!piles.length) return false
  const flows = flowsOf(sim, truck, player)
  const destinations = new Map<Good, Entity>()
  const goods = carried ? [carried] : job.filter.length ? job.filter : GOODS
  let distance = Infinity
  let next: { from: Entity; to: Entity; resource: Good; amount: number } | undefined
  for (const from of piles) {
    if (unreachable(sim, from)) continue
    const position = world.get(from, Position)!
    const far = (position.x + 0.5 - at.x) ** 2 + (position.y + 0.5 - at.y) ** 2
    if (far >= distance) continue
    for (const resource of goods) {
      const available = availableIn(sim, flows, from, resource)
      if (available < 1e-9) continue
      let to = destinations.get(resource)
      if (to === undefined) {
        to = deliveryFor(sim, truck, resource, from, flows)
        destinations.set(resource, to)
      }
      if (to === NONE) continue
      const have = amountOf(cargo, resource)
      const take = Math.min(available, roomFor(cargo, resource), spaceFor(sim, truck, to, resource, flows) - have)
      if (take < 1e-9) continue
      next = { from, to, resource, amount: have + take }
      distance = far
      break
    }
  }
  if (!next) return false
  Object.assign(job, next, { waiting: false, full: false, misses: 0 })
  return true
}
