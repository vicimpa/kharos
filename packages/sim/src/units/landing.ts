import type { Entity } from '@kharos/engine/ecs'
import { isOwn, ownUnits } from '../common'
import { Airlift, Doomed, Landing, Path, Position, Unit } from '../components'
import { stopUnit } from '../orders/assignments'
import type { GameView, Sim } from '../state'
import { UnitGrid } from './grid'
import { isWalkable } from './passability'
import { unitSpace } from './space'
import { servicing, flies, MAX_UNIT_RADIUS, unitSpec } from './unitTypes'

const SEARCH_RADIUS = 5
const LAND_SECONDS = 1

// Крупному борту порой хватает места ровно между четырьмя тайлами.
// Сначала пробуем ближайшие точки, шаг сетки — половина тайла.
const approaches: { dx: number; dy: number }[] = []
for (let dy = -SEARCH_RADIUS; dy <= SEARCH_RADIUS; dy += 0.5) {
  for (let dx = -SEARCH_RADIUS; dx <= SEARCH_RADIUS; dx += 0.5) {
    if ((dx || dy) && dx * dx + dy * dy <= SEARCH_RADIUS ** 2) approaches.push({ dx, dy })
  }
}
approaches.sort((a, b) => a.dx ** 2 + a.dy ** 2 - b.dx ** 2 - b.dy ** 2)

export function landingMode(sim: GameView, player: number, entity: Entity) {
  const { world } = sim
  const unit = world.get(entity, Unit)
  if (!unit || !flies(unit.type) || !isOwn(sim, player, entity) || world.has(entity, Airlift) || world.has(entity, Doomed)) return
  const state = world.get(entity, Landing)
  if (!state) return servicing(sim, entity) ? undefined : 'air'
  if (state.rising) return 'rising'
  return state.height === 1 ? 'approach' : state.height === 0 ? 'landed' : 'descending'
}

/** При движении приказ остаётся в Path, но горизонтальный ход начнётся только после взлёта. */
export function takeOff(sim: Sim, entity: Entity) {
  const state = sim.world.get(entity, Landing)
  if (state) state.rising = true
}

type Spot = { x: number; y: number; radius: number }

function clearSurface(sim: Sim, { x, y, radius }: Spot) {
  for (let ty = Math.floor(y - radius); ty <= Math.floor(y + radius); ty++) {
    for (let tx = Math.floor(x - radius); tx <= Math.floor(x + radius); tx++) {
      const dx = Math.max(0, tx - x, x - tx - 1)
      const dy = Math.max(0, ty - y, y - ty - 1)
      if (dx * dx + dy * dy >= radius * radius) continue
      if (!isWalkable(sim, tx, ty) || sim.occupancy.at(tx, ty) !== undefined) return false
    }
  }
  return true
}

const overlaps = (a: Spot, b: Spot) => (a.x - b.x) ** 2 + (a.y - b.y) ** 2 < (a.radius + b.radius) ** 2

/** Общая проверка для выбора точки и касания земли. За время снижения место могут занять. */
function landingSites(sim: Sim) {
  const space = unitSpace(sim)
  type Reservation = Spot & { id: Entity }
  const reserved = new UnitGrid<Reservation>(4)
  const cells: (readonly Reservation[])[] = []
  function reserve(id: Entity, spot: Spot) {
    reserved.add(spot.x, spot.y, { id, ...spot })
  }
  for (const [id, state, unit] of sim.world.query(Landing, Unit)) {
    if (!state.rising && state.height > 0) reserve(id, { x: state.x, y: state.y, radius: unitSpec(unit.type).radius })
  }
  function fits(plane: Entity, spot: Spot, approach: boolean) {
    if (!clearSurface(sim, spot)) return false
    const { x, y, radius } = spot
    const span = radius + MAX_UNIT_RADIUS
    const count = reserved.cells(x - span, y - span, x + span, y + span, cells)
    for (let i = 0; i < count; i++) {
      for (const place of cells[i]) if (place.id !== plane && overlaps(place, spot)) return false
    }
    let blocked = false
    const check = (air: boolean) => space.inRange(x - span, y - span, x + span, y + span, air, body => {
      if (body.entity !== plane && overlaps(spot, body)) blocked = true
    })
    check(false)
    if (approach) check(true)
    return !blocked
  }
  function choose(plane: Entity, origin: Spot) {
    if (fits(plane, origin, true)) return origin
    for (const { dx, dy } of approaches) {
      const spot = { x: origin.x + dx, y: origin.y + dy, radius: origin.radius }
      if (fits(plane, spot, true)) return spot
    }
  }
  return { reserve, fits, choose }
}

export function orderLanding(sim: Sim, player: number, units: number[], landed: boolean) {
  if (!Array.isArray(units) || typeof landed !== 'boolean') return []
  const { world } = sim
  let sites: ReturnType<typeof landingSites> | undefined
  const accepted: Entity[] = []
  for (const plane of ownUnits(sim, player, units)) {
    const mode = landingMode(sim, player, plane)
    if (!mode || mode === 'rising' || (landed ? mode !== 'air' : mode === 'air')) continue
    if (landed) {
      const at = world.get(plane, Position)!
      const radius = unitSpec(world.get(plane, Unit)!.type).radius
      sites ??= landingSites(sim)
      const spot = sites.choose(plane, { x: at.x, y: at.y, radius })
      if (!spot) continue
      const { x, y } = spot
      sites.reserve(plane, spot)
      stopUnit(sim, player, plane)
      world.set(plane, Landing, { x, y, height: 1, rising: false })
      if (x !== at.x || y !== at.y) {
        world.set(plane, Path, { points: [x, y], goalX: Math.floor(x), goalY: Math.floor(y) })
      }
    } else {
      world.remove(plane, Path)
      takeOff(sim, plane)
    }
    accepted.push(plane)
  }
  return accepted
}

export function updateLandings(sim: Sim) {
  const { world } = sim
  if (!world.count(Landing)) return
  const step = sim.time.step / LAND_SECONDS
  let sites: ReturnType<typeof landingSites> | undefined
  const flying: Entity[] = []
  for (const [id, state, at, unit] of world.query(Landing, Position, Unit)) {
    if (state.rising) {
      state.height = Math.min(1, state.height + step)
      if (state.height >= 1 - 1e-9) flying.push(id)
      continue
    }
    if (state.height === 0) {
      // Стройка вытесняет собственные машины с площадки.
      if (world.has(id, Path) || sim.occupancy.at(Math.floor(at.x), Math.floor(at.y)) !== undefined) state.rising = true
      continue
    }
    if (world.has(id, Path)) continue
    if (state.height === 1 && Math.hypot(at.x - state.x, at.y - state.y) > 0.5) {
      flying.push(id)
      continue
    }
    if (state.height > step + 1e-9) {
      state.height -= step
      continue
    }
    sites ??= landingSites(sim)
    const spot = { x: at.x, y: at.y, radius: unitSpec(unit.type).radius }
    if (sites.fits(id, spot, false)) {
      sites.reserve(id, spot)
      state.height = 0
    } else state.rising = true
  }
  for (const id of flying) world.remove(id, Landing)
}
