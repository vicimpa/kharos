import weapons from '@kharos/base/weapons.json'

/** Класс юнита: от него зависит, каким оружием его бить. Летающие — air: по ним достаёт не всякое оружие. */
export type UnitClass = 'infantry' | 'vehicle' | 'heavy' | 'air'
/** По чему пришёлся урон: класс юнита или здание. */
export type Armor = UnitClass | 'building'

/**
 * Чем стреляет оружие. Пуля, ракета и ядро летят и бьют, долетев; лазер, разряд и огонь бьют мгновенно.
 * Как это выглядит, знает клиент: см. game/combatPass.ts.
 */
export type ShotKind = 'bullet' | 'shell' | 'rocket' | 'laser' | 'arc' | 'flame'

export interface WeaponSpec {
  shot: ShotKind
  /** Дальность в тайлах: до края цели. */
  range: number
  /** Урон одного попадания в единицах прочности. */
  damage: number
  /** Сколько секунд между выстрелами. */
  reload: number
  /** Скорость снаряда в тайлах в секунду. Нет — попадание мгновенное. */
  speed?: number
  /** Радиус взрыва в тайлах: достаётся всем врагам в нём, у края — вполовину. Нет — только цели. */
  splash?: number
  /** Разряд перескакивает на столько соседних врагов, слабея с каждым прыжком. */
  chain?: number
  /** Мёртвая зона: ближе стольких тайлов оружие не стреляет. Нет — стреляет в упор. */
  minRange?: number
  /** Навесной выстрел: снаряд перелетает стены. */
  lob?: boolean
  /** Достаёт ли до летающих. */
  air: boolean
  /** Бьёт только летающих: по земле и зданиям молчит. */
  onlyAir?: boolean
  /** Во сколько раз урон по такой цели отличается от обычного; чего нет — единица. */
  vs?: Partial<Record<Armor, number>>
  /**
   * Сколько боеприпасов тратит выстрел оборонительной турели (BuildingSpec.ammo). Юниты тратят из магазина по своей
   * мерке, см. UnitSpec.ammo и supply.ts.
   * Подобрано так, что непрерывно стреляющая турель любого вида тратит ~3 боеприпаса в секунду: одна линия
   * металла (10 боеприпасов в секунду через цех) держит 3 турели под огнём (§3.7 design.md).
   */
  ammo?: number
  /** Пояснение к записи для того, кто правит данные; игре не нужно. */
  about?: string
}

/**
 * Виды оружия — данные мода base (packages/base/data/weapons.json). Оружие делит цели по классу брони: у каждого вида
 * есть те, кого он бьёт хорошо, и те, против кого слаб. Так складывается боевой треугольник (см. docs/gameplay.md).
 * Настроить его помогает `bun run balance`.
 */
export const WEAPONS = weapons as Record<keyof typeof weapons, WeaponSpec>

export type WeaponType = keyof typeof WEAPONS

/** Какие цели поражает это оружие, включая ограничение зенитных ракет воздушным слоем. */
export const hitsLayer = (weapon: WeaponSpec, air: boolean) => air ? weapon.air : !weapon.onlyAir
