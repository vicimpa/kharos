import type { Entity } from '@kharos/engine/ecs'
import { Flight, Landing } from '../components'
import { hasResearch } from '../economy/topics'
import type { GameView } from '../state'
import { TURRETS } from '../data/turrets'
import { UNITS, type UnitSpec, type UnitType } from '../data/units'

export { UNITS, type UnitType, type UnitSpec } from '../data/units'

export type FlightGood = NonNullable<UnitSpec['flight']>['good']

/** Доступные отсеки авиамастерской. После передачи машины действуют исследования нового владельца. */
export function fieldGoods(sim: GameView, player: number, type: UnitType) {
  const spec = unitSpec(type)
  return spec.fieldService && sim.rules.unitAmmo ? (spec.accepts ?? []).filter((good): good is FlightGood =>
    (good === 'kerosene' || good === 'batteries') && hasResearch(sim, player, good)) : []
}

export const UNIT_TYPES = Object.keys(UNITS) as UnitType[]
/** В ячейках пространственного поиска юнит хранится по центру, хотя его корпус выступает за границу. */
export const MAX_UNIT_RADIUS = Math.max(...UNIT_TYPES.map(type => UNITS[type].radius))

/** Описание вида юнита со всеми необязательными полями. */
export const unitSpec = (type: UnitType): UnitSpec => UNITS[type]

/** Летает ли юнит этого вида. */
export const flies = (type: UnitType) => unitSpec(type).kind === 'air'

/** Текущий слой борта. Способность летать сохраняется и на стоянке. */
export const airborne = (sim: GameView, entity: Entity, type: UnitType) =>
  flies(type) && sim.world.get(entity, Landing)?.height !== 0

// На обратном пути и у станции приказ хранится, но не конкурирует с обслуживанием за путь.
export function servicing(sim: GameView, entity: Entity) {
  const flight = sim.world.get(entity, Flight)
  return flight !== undefined && flight.phase !== 'flying'
}

/** Ходит ли юнит этого типа пешком: пехоте можно к подножию обрыва. */
export const onFoot = (type: UnitType) => UNITS[type].kind === 'infantry'

/** Боевой вид вооружён сам или несёт вооружённые турели. */
export function isFighter(type: UnitType) {
  const { weapon, mounts } = unitSpec(type)
  return !!weapon || !!mounts?.some(({ turret }) => TURRETS[turret].weapon)
}
