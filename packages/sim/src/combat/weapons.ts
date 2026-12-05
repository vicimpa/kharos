import type { WeaponSpec } from '../data/weapons'
export { WEAPONS, type ShotKind, type Armor, type UnitClass, type WeaponSpec, type WeaponType } from '../data/weapons'
/** Какие цели поражает это оружие, включая ограничение зенитных ракет воздушным слоем. */
export const hitsLayer = (weapon: WeaponSpec, air: boolean) => air ? weapon.air : !weapon.onlyAir
