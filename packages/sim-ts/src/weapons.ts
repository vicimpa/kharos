import type { WeaponSpec } from '@kharos/base/weapons'
export { WEAPONS, type ShotKind, type Armor, type UnitClass, type WeaponSpec, type WeaponType } from '@kharos/base/weapons'
/** Какие цели поражает это оружие, включая ограничение зенитных ракет воздушным слоем. */
export const hitsLayer = (weapon: WeaponSpec, air: boolean) => air ? weapon.air : !weapon.onlyAir
