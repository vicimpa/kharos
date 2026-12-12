import type { Entity } from '@kharos/engine/ecs'
import { Landing } from '../components'
import type { GameView } from '../state'
import { TURRETS } from '../data/turrets'
import { UNITS, type UnitSpec, type UnitType } from '../data/units'

export { UNITS, type UnitType, type UnitSpec } from '../data/units'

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

/** Ходит ли юнит этого типа пешком: пехоте можно к подножию обрыва. */
export const onFoot = (type: UnitType) => UNITS[type].kind === 'infantry'

/** Боевой вид вооружён сам или несёт вооружённые турели. */
export function isFighter(type: UnitType) {
  const { weapon, mounts } = unitSpec(type)
  return !!weapon || !!mounts?.some(({ turret }) => TURRETS[turret].weapon)
}
