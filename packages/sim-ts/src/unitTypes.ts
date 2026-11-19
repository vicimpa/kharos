import units from '@kharos/base/units.json'
import type { Amounts, Good } from './resources'
import type { BeamSpec } from './storage'
import type { MountSpec } from './turrets'
import type { UnitClass, WeaponType } from './weapons'

/** Что симуляция знает о виде юнита. Как он выглядит, знает клиент: см. game/units/unitArt.ts. */
export interface UnitSpec {
  /** Скорость в тайлах в секунду. */
  speed: number
  /** Как быстро поворачивает, в радианах в секунду. */
  turn: number
  /** Радиус в тайлах: по нему юнит выбирается мышью и не пускает в себя других юнитов. */
  radius: number
  /** Цена в кредитах и время производства в секундах. */
  cost: number
  buildTime: number
  /** Класс: пехота, машина, тяжёлая техника или летающий. Летающим не мешают ни местность, ни здания, ни наземные юниты. */
  kind: UnitClass
  /** Прочность: сколько урона юнит выдерживает. */
  hp: number
  /** Чем вооружён; без оружия юнит в бою не участвует. См. combat.ts. */
  weapon?: WeaponType
  /** Строит и чинит всё своё в этом радиусе, в тайлах от своего центра до края цели. См. construction.ts. */
  repair?: number
  /** Турели на юните: каждая — своя сущность, см. turrets.ts. */
  mounts?: MountSpec[]
  /**
   * Материалы на производство вдобавок к кредитам: их привозят производителю грузовики из хранилищ его зоны,
   * и пока их нет, заказ не начинается. Без них — только кредиты.
   */
  materials?: Amounts
  /**
   * Виды зданий (BuildingType), которые должны у игрока стоять готовыми, чтобы юнит можно было заказать: так устроены
   * тиры. Строки, а не BuildingType: виды зданий сами ссылаются на виды юнитов. Имена сверяет тест.
   */
  requires?: readonly string[]
  /** Тема исследования (Topic), без которой юнит не заказать сверх темы его производителя. Строка по той же причине; имена сверяет тест. */
  research?: string
  /** Склад: сколько ресурсов юнит везёт. См. inventory.ts. */
  inventory?: number
  /** Какой груз принимает склад юнита: без поля — любой. */
  accepts?: readonly Good[]
  /** Грузовик: возит груз по заявкам зон, из шахты, по маршруту. См. hauling.ts. */
  hauls?: boolean
  /** Транспортный луч: им юнит отдаёт ресурсы со своего склада или забирает на него. */
  beam?: BeamSpec
  /** Сколько тайлов от центра юнит видит; без поля — по классу, и не меньше дальности оружия. См. vision.ts. */
  sight?: number
  /**
   * Магазин: сколько боеприпасов в полном, около десятой доли цены юнита. Его хватает на MAGAZINE_SECONDS огня
   * всеми стволами (пехоте — дольше), см. supply.ts. Без поля юнит стреляет бесплатно: безоружные и пока энергетическое
   * оружие — лазер и разряд.
   */
  ammo?: number
  /**
   * Машина снабжения: своим в радиусе radius тайлов от её центра пополняет магазины со своего склада, каждому до rate
   * в секунду. Склад ей наполняют грузовики по заявке, хранилища её сети и станция поставки. См. supply.ts.
   */
  supplies?: { radius: number; rate: number }
  /**
   * Сколько места юнит занимает в лимите армии (Rules.armyLimit): пехота и рабочие — по одному, лёгкая техника — два,
   * тяжёлая и ударная авиация — три, носитель — четыре, машина снабжения — два, как лёгкая техника: она обслуживает
   * армию. MCV не в счёт: базу поднять заново можно всегда.
   */
  supply: number
  /** Пояснение к записи для того, кто правит данные; игре не нужно. */
  about?: string
}

/**
 * Исходные данные юнитов лежат в packages/base/data/units.json. Боевые числа подобраны под боевой треугольник: у
 * каждого юнита есть контр-юниты, ни один не бьёт всех. Как это выглядит на деле — видно прогоном `bun run balance`.
 */
export const UNITS = units as Record<keyof typeof units, UnitSpec>

export type UnitType = keyof typeof UNITS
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
