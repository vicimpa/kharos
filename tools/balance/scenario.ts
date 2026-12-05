import { type Sim, TICKS_PER_SECOND, createSim } from '@kharos/sim'
import { BUILDINGS, type BuildingType, canPlace, placeBuilding } from '@kharos/sim/base'
import { Building, Owner, Position, Site, Unit } from '@kharos/sim/components'
import { DEFAULT_WORLD_SIZE } from '@kharos/sim/settings'
import { type DepositSpot, tilesAround } from '@kharos/sim/terrain'
import { UNITS, isWalkable } from '@kharos/sim/units'
import { DEFAULT_CONFIG } from '@kharos/engine/terrain'
import type { Entity } from '@kharos/engine/ecs'

export const TICK = 1 / TICKS_PER_SECOND

/** Мир харнесса: карта по умолчанию — та же, на которой играют. */
export const options = { generator: DEFAULT_CONFIG, size: DEFAULT_WORLD_SIZE }
export const newSim = (): Sim => createSim(options)

/** Участники боя в порядке обхода мира, в том числе в отрядах смешанного состава. */
export function unitsOf(sim: Sim, player: number) {
  const units: Entity[] = []
  for (const [entity, , owner] of sim.world.query(Unit, Owner)) if (owner.player === player) units.push(entity)
  return units
}

export function squadCost(sim: Sim, units: readonly Entity[]) {
  return units.reduce((sum, entity) => sum + UNITS[sim.world.get(entity, Unit)!.type].cost, 0)
}

/** Прокручивает симуляцию на time секунд. */
export function seconds(sim: Sim, time: number) {
  for (let i = 0; i < Math.round(time / TICK); i++) sim.advance(TICK)
}

/** Крутит симуляцию, пока условие не выполнится. false — не дождались за limit секунд. */
export function until(sim: Sim, done: () => boolean, limit = 300) {
  for (let i = 0; i < Math.round(limit / TICK); i++) {
    if (done()) return true
    sim.advance(TICK)
  }
  return false
}

/** Левый верхний тайл ровной проходимой площадки width×height — место под сцену боя или осады. */
export function arena(sim: Sim, width: number, height: number) {
  for (let y = -200; y < 200; y++) {
    search: for (let x = -200; x < 200; x++) {
      for (let dy = 0; dy < height; dy++) {
        for (let dx = 0; dx < width; dx++) if (!isWalkable(sim, x + dx, y + dy)) continue search
      }
      return { x, y }
    }
  }
  throw new Error(`Не нашлось площадки ${width}×${height}`)
}

/** Ближайшее к (x, y) место, где подходит ok; undefined — не нашлось. */
export function spotNear(x: number, y: number, ok: (x: number, y: number) => boolean, radius = 16) {
  for (const tile of tilesAround(Math.round(x), Math.round(y), radius)) if (ok(tile.x, tile.y)) return tile
  return undefined
}

/** Ставит готовое здание ближайшим подходящим местом к (x, y). undefined — места нет. */
export function placeNear(sim: Sim, type: BuildingType, x: number, y: number, player: number, gap = 1): Entity | undefined {
  const spot = spotNear(x, y, (tx, ty) => canPlace(sim, type, tx, ty, gap))
  return spot && placeBuilding(sim.world, type, spot.x, spot.y, player)
}

/**
 * Живое здание этого вида на этом месте: undefined — места пусто или там уже другое. Ищем по месту, а не по
 * запомненному Entity, чтобы увидеть и здание, которое заново поставили на том же месте.
 */
export function buildingAt(sim: Sim, type: BuildingType, x: number, y: number) {
  for (const [entity, building, position] of sim.world.query(Building, Position)) {
    if (building.type === type && position.x === x && position.y === y) return entity
  }
  return undefined
}

/** Прямоугольник в тайлах: левый верхний тайл и размеры. */
export interface Rect {
  x: number
  y: number
  width: number
  height: number
}

/** Разошлись ли прямоугольники на gap тайлов: false — они пересекаются или стоят вплотную. */
export function rectsApart(a: Rect, b: Rect, gap = 0) {
  return a.x >= b.x + b.width + gap || b.x >= a.x + a.width + gap || a.y >= b.y + b.height + gap || b.y >= a.y + a.height + gap
}

/** Прямоугольник здания этого вида с левым верхним тайлом в (x, y). */
export function rectOf(type: BuildingType, x: number, y: number): Rect {
  const { width, height } = BUILDINGS[type]
  return { x, y, width, height }
}

/** Ставит готовое здание у месторождения, оставляя вокруг шахты место под трубы. */
export function placeNearMine(sim: Sim, spot: DepositSpot, type: BuildingType, x: number, y: number, player: number) {
  const mine = rectOf('mine', spot.x, spot.y)
  const ok = (tx: number, ty: number) =>
    canPlace(sim, type, tx, ty, 1) && rectsApart(rectOf(type, tx, ty), mine, 2)
  const tile = spotNear(x, y, ok, 14)
  return tile ? placeBuilding(sim.world, type, tile.x, tile.y, player) : undefined
}

/** Сколько готовых зданий этого вида у игрока; sites — считать и заложенные. */
export function countBuildings(sim: Sim, player: number, type: BuildingType, sites = false) {
  let count = 0
  for (const [entity, building, owner] of sim.world.query(Building, Owner)) {
    if (owner.player === player && building.type === type && (sites || !sim.world.has(entity, Site))) count++
  }
  return count
}
