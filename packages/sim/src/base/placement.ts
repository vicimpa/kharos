import type { Entity } from '@kharos/engine/ecs'
import { BUILDINGS, buildingSpec, canPlace, isUnlocked, type BuildingSpec, type BuildingType } from './buildings'
import { Building, Position, Site } from '../components'
import { reserveLeft } from '../terrain/deposits'
import type { GameView } from '../state'
import { inCircles, inForeignZone, zoneOf } from '../economy/zones'
import { unitsIn } from '../units/destination'

export function outOfControl(sim: GameView, player: number, type: BuildingType, x: number, y: number) {
  const { zone, defense, pipe, width, height } = buildingSpec(type)
  if (zone !== undefined || defense || pipe) return false
  return !inCircles(zoneOf(sim, player), x + width / 2, y + height / 2)
}

export function canBuild(sim: GameView, player: number, type: BuildingType, x: number, y: number) {
  if (!isUnlocked(sim, player, type) || !canPlace(sim, type, x, y)) return false
  const { width, height }: BuildingSpec = BUILDINGS[type]
  if (inForeignZone(sim, player, x, y, width, height)) return false
  if (buildingSpec(type).extract && reserveLeft(sim, x, y) <= 0) return false
  return !outOfControl(sim, player, type, x, y)
}

/** Стоят ли на основании ещё не начатой площадки юниты: пока они там, стройка не начнётся. */
export function isSiteBlocked(sim: GameView, site: Entity) {
  const { world } = sim
  const position = world.get(site, Position)
  const work = world.get(site, Site)
  if (!position || !work || world.has(site, Building)) return false
  return unitsIn(sim, position.x, position.y, BUILDINGS[work.type].width, BUILDINGS[work.type].height).length > 0
}
