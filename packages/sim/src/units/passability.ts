import type { Entity } from '@kharos/engine/ecs'
import { UNITS, type UnitType } from './unitTypes'
import { Biome, Terrain, biomeAt, isCliffFoot, isPassableAt, terrainAt, tileKey } from '@kharos/engine/terrain'
import { FOUNDATION_SPEED, ROAD_SPEED, isPaved, pavingAt } from '../terrain/paved'
import { isOpenGate, type Occupancy } from '../base/buildings'
import { Position, Unit } from '../components'
import { unitSight } from '../vision/sources'
import type { GameView, Sim } from '../state'

/** Лежит ли тайл внутри карты. */
export function inBounds(sim: GameView, x: number, y: number) {
  const { bounds } = sim
  return x >= bounds.left && y >= bounds.top && x < bounds.right && y < bounds.bottom
}

/**
 * Может ли юнит находиться в тайле: наземному нужен проходимый тайл без здания, летающему — любой внутри карты.
 * foot — пехота: ей можно и к подножию обрыва, см. isWalkable.
 */
export const canStand = (sim: GameView, air: boolean, x: number, y: number, foot = false, occupancy: Pick<Occupancy, 'at'> = sim.occupancy) =>
  air ? inBounds(sim, x, y) : isWalkable(sim, x, y, foot, occupancy)

/**
 * Может ли наземный юнит находиться в тайле: внутри карты, на песке или скале, не в здании (открытые ворота не в счёт) и не у подножия обрыва —
 * туда можно только пехоте (foot), и то медленно, см. terrainSpeed. Без foot — правила техники: так ищут место
 * для всех, кто может оказаться там, а не только для пехоты.
 */
export function isWalkable(sim: GameView, x: number, y: number, foot = false, occupancy: Pick<Occupancy, 'at'> = sim.occupancy) {
  if (!inBounds(sim, x, y)) return false
  if (!isPassableAt(sim.land, x, y, foot)) return false
  const building = occupancy.at(x, y)
  return building === undefined || isOpenGate(sim, building)
}

const SIDES = [[1, 0], [-1, 0], [0, 1], [0, -1]] as const

/**
 * Куда техника доедет из тайла (x, y): тайлы заливкой по isWalkable, не больше limit штук; ключи — tileKey.
 * Сам тайл (x, y) в наборе, даже если стоять в нём нельзя (например, под ним здание). foot — куда дойдёт пехота.
 */
export function vehicleReach(sim: Sim, x: number, y: number, limit: number, foot = false): Set<number> {
  const reached = new Set([tileKey(x, y)])
  const queue = [x, y]
  for (let at = 0; at < queue.length && reached.size < limit; at += 2) {
    const fromX = queue[at]
    const fromY = queue[at + 1]
    for (const [dx, dy] of SIDES) {
      const tileX = fromX + dx
      const tileY = fromY + dy
      const key = tileKey(tileX, tileY)
      if (reached.has(key) || !isWalkable(sim, tileX, tileY, foot)) continue
      reached.add(key)
      queue.push(tileX, tileY)
    }
  }
  return reached
}

/** Медленнее этой доли скорости местность не замедляет: иначе юнит застрял бы навсегда. */
const SLOWEST = 0.05

/**
 * Сколько тайлов в поперечнике покрытия нужно юниту, чтобы ехать по нему быстрее: юниту шире тайла — полоса в два.
 */
const paveWidthOf = (type: UnitType) => (UNITS[type].radius > 0.5 ? 2 : 1)

/** Хватает ли юниту ширины покрытия в тайле (x, y): тайл лежит в квадрате готового покрытия его ширины. */
function pavedFor(sim: Sim, type: UnitType, x: number, y: number) {
  const width = paveWidthOf(type)
  for (let top = y - width + 1; top <= y; top++) {
    search: for (let left = x - width + 1; left <= x; left++) {
      for (let tileY = top; tileY < top + width; tileY++) {
        for (let tileX = left; tileX < left + width; tileX++) {
          if (!pavingAt(sim, tileX, tileY)) continue search
        }
      }
      return true
    }
  }
  return false
}

/**
 * Видит ли юнит готовую дорогу: в радиусе его обзора. Дорогу, которой юнит не видит, поиск пути не ищет: оценка с запасом
 * на дорогу дороже, и в поле она только тратила бы поиск. Увидит дорогу по пути — перестроит путь, см. movement.ts.
 */
export function roadInSight(sim: Sim, entity: Entity) {
  // Покрытия нет вовсе — и смотреть нечего.
  if (!sim.paving.size) return false
  const position = sim.world.get(entity, Position)
  const unit = sim.world.get(entity, Unit)
  if (!position || !unit) return false
  const sight = unitSight(unit.type)
  const centerX = Math.floor(position.x)
  const centerY = Math.floor(position.y)
  const reach = Math.ceil(sight)
  for (let dy = -reach; dy <= reach; dy++) {
    for (let dx = -reach; dx <= reach; dx++) {
      if (dx * dx + dy * dy > sight * sight) continue
      if (isPaved(sim, 'road', centerX + dx, centerY + dy)) return true
    }
  }
  return false
}

/** Самая высокая доля скорости, какая бывает у юнита: по нему поиск пути оценивает, сколько ещё ехать. */
export const fastestOf = (type: UnitType) => (UNITS[type].kind === 'heavy' || UNITS[type].kind === 'air' ? 1 : ROAD_SPEED)

/** Доля полной скорости юнита type на тайле (x, y): по скале и в воздухе — 1, песок и болото замедляют, см. Rules; дорога ускоряет. */
export function terrainSpeed(sim: Sim, type: UnitType, x: number, y: number) {
  const { kind } = UNITS[type]
  if (kind === 'air') return 1
  // Покрытие убирает замедление местности: болото под мостом не вязнет. Быстрее скалы по нему едут колёсные и пехота,
  // и то, если покрытие не уже их самих; гусеничным всё равно, по чему ехать.
  const paving = pavingAt(sim, x, y)
  if (paving) {
    if (kind === 'heavy' || (paveWidthOf(type) > 1 && !pavedFor(sim, type, x, y))) return 1
    return paving === 'road' ? ROAD_SPEED : FOUNDATION_SPEED
  }
  // Пехота лезет через обрыв; технике туда нельзя вовсе, см. isWalkable.
  if (kind === 'infantry' && isCliffFoot(sim.land, x, y)) return Math.max(SLOWEST, 1 - sim.rules.infantryCliff)
  const terrain = terrainAt(sim.land, x, y)
  if (terrain === Terrain.Sand) return Math.max(SLOWEST, 1 - sim.rules[`${kind}Sand`])
  if (terrain === Terrain.Swamp) {
    // На солончаках болото промёрзло: вязнут в нём меньше.
    const frozen = biomeAt(sim.land, x, y) === Biome.SaltFlats ? sim.rules.frozenSwamp : 1
    return Math.max(SLOWEST, 1 - sim.rules[`${kind}Swamp`] * frozen)
  }
  return 1
}

/** Набор тайлов, про который можно только спросить, входит ли в него тайл; ключ — tileKey. */
export interface TileSet {
  has(key: number): boolean
}

/** Дальше скольких колец от цели места группе не ищутся: армия в тысячи юнитов встаёт плотнее, а не расползается. */
const MAX_GROUP_RADIUS = 40

/** Шаг между местами юнитов в группе, в тайлах: крупные машины не помещаются в один тайл. */
const GROUP_SPACING = 2

/**
 * Проходимые тайлы вокруг точки, от ближних к дальним: места для группы юнитов, через GROUP_SPACING тайлов.
 * Возвращает не больше count тайлов (x, y подряд); если рядом их меньше — сколько нашлось.
 * fromRadius — с какого кольца начинать: 1 пропускает саму точку. blocked — тайлы, которые тоже не годятся.
 * air — места для летающих: им годится любой тайл карты.
 */
export function freeTilesNear(sim: Sim, x: number, y: number, count: number, fromRadius = 0, blocked?: TileSet, air = false, foot = false) {
  // Кольца до восьмого — всегда; большой армии — столько, чтобы места хватило каждому, с запасом на непроходимое.
  const searchRadius = Math.min(MAX_GROUP_RADIUS, Math.max(8, Math.ceil(Math.sqrt(count))))
  const tiles: number[] = []
  for (let radius = fromRadius; radius <= searchRadius && tiles.length < count * 2; radius++) {
    for (let dy = -radius; dy <= radius; dy++) {
      // Первая и последняя строки целиком, в остальных только левый и правый края.
      const step = Math.abs(dy) === radius ? 1 : radius * 2
      for (let dx = -radius; dx <= radius; dx += step) {
        const tileX = x + dx * GROUP_SPACING
        const tileY = y + dy * GROUP_SPACING
        if (blocked?.has(tileKey(tileX, tileY)) || !canStand(sim, air, tileX, tileY, foot)) continue
        tiles.push(tileX, tileY)
        if (tiles.length >= count * 2) return tiles
      }
    }
  }
  return tiles
}
