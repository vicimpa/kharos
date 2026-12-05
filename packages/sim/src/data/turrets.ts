import type { WeaponType } from './weapons'

/**
 * Что симуляция знает о виде турели. Турель — отдельная сущность, прикреплённая к носителю (Attached):
 * едет с юнитом или стоит на здании, но поворачивается сама. Урона не получает — бьют по носителю, и гибнет она вместе с ним.
 * Как она выглядит, знает клиент: см. render/units/art.ts.
 */
export interface TurretSpec {
  /** Как быстро поворачивает, в радианах в секунду. */
  turn: number
  /** Радиус в тайлах: снаряд вылетает с его края. */
  radius: number
  /** Чем стреляет; см. combat/fight.ts. */
  weapon?: WeaponType
  /** Строит и чинит всё своё в этом радиусе, в тайлах; см. construction.ts. */
  repair?: number
  /** Пояснение к записи для того, кто правит данные; игре не нужно. */
  about?: string
}

/** Где на носителе стоит турель: вперёд (along) и вправо (across) от его центра, в тайлах. */
export interface MountSpec {
  turret: TurretType
  along: number
  across: number
}

const definitions = {
  cannon: {
    about: 'Танковая башня: тяжёлая, поворачивается медленно, ядро вылетает с конца длинного ствола.',
    turn: 2,
    radius: 0.85,
    weapon: 'cannon',
  },
  arc: {
    about: 'Разрядная башня: катушка с двумя электродами, разряд срывается с их концов.',
    turn: 3,
    radius: 0.7,
    weapon: 'arc',
  },
  gunner: {
    about: 'Пассажир багги с миниганом: лёгкий, разворачивается быстро.',
    turn: 8,
    radius: 0.45,
    weapon: 'machinegun',
  },
  rocket: { turn: 4, radius: 0.2, weapon: 'launcher' },
  repair: { turn: 4, radius: 0.2, repair: 5 },
  laser: {
    about: 'Лазерная турель: купол с одним излучателем, поворачивается быстро.',
    turn: 4,
    radius: 0.6,
    weapon: 'laser',
  },
  core: {
    about: 'Пушка главного здания: тяжёлый купол со спаренным излучателем.',
    turn: 2.5,
    radius: 0.9,
    weapon: 'coreGun',
  },
  mcv: {
    about: 'Та же пушка на крыше MCV, ещё без оружия: заработает, когда MCV развернётся в главное здание.',
    turn: 2.5,
    radius: 0.9,
  },
} as const satisfies Record<string, TurretSpec>

export type TurretType = keyof typeof definitions

export const TURRETS: Record<TurretType, TurretSpec> = definitions
