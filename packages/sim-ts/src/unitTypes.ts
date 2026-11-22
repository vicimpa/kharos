import { UNITS, type UnitSpec, type UnitType } from '@kharos/base/units'

export { UNITS, type UnitType, type UnitSpec } from '@kharos/base/units'

export const UNIT_TYPES = Object.keys(UNITS) as UnitType[]
/** В ячейках пространственного поиска юнит хранится по центру, хотя его корпус выступает за границу. */
export const MAX_UNIT_RADIUS = Math.max(...UNIT_TYPES.map(type => UNITS[type].radius))

/** Сколько места юнит занимает в лимите армии (Rules.armyLimit), см. UnitSpec.supply. */
export const SUPPLY = Object.fromEntries(UNIT_TYPES.map((type) => [type, UNITS[type].supply])) as Record<UnitType, number>
/** Описание вида юнита со всеми необязательными полями. */
export const unitSpec = (type: UnitType): UnitSpec => UNITS[type]

/** Летает ли юнит этого вида. */
export const flies = (type: UnitType) => unitSpec(type).kind === 'air'

/** Ходит ли юнит этого типа пешком: пехоте можно к подножию обрыва. */
export const onFoot = (type: UnitType) => UNITS[type].kind === 'infantry'
