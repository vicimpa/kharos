import type { BuildingType } from './buildings'
import type { Amounts, BeamSpec, Materials, Good } from './cargo'
import type { MountSpec } from './turrets'
import type { UnitClass, WeaponType } from './weapons'
import type { Topic } from './research'

/** Что симуляция знает о виде юнита. Как он выглядит, знает клиент: см. render/units/art.ts. */
export interface UnitSpec<RequiredBuilding extends string = BuildingType> {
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
  /** Чем вооружён; без оружия юнит в бою не участвует. См. combat/fight.ts. */
  weapon?: WeaponType
  /** Строит и чинит всё своё в этом радиусе, в тайлах от своего центра до края цели. См. construction.ts. */
  repair?: number
  /** Турели на юните: каждая — своя сущность, см. turrets.ts. */
  mounts?: readonly MountSpec[]
  /**
   * Материалы на производство вдобавок к кредитам: их привозят производителю грузовики из хранилищ его зоны,
   * и пока их нет, заказ не начинается. Без них — только кредиты.
   */
  materials?: Materials
  /**
   * Виды зданий (BuildingType), которые должны у игрока стоять готовыми, чтобы юнит можно было заказать: так устроены тиры.
   */
  requires?: readonly RequiredBuilding[]
  /** Тема исследования (Topic), без которой юнит не заказать сверх темы его производителя. */
  research?: Topic
  /** Склад: сколько ресурсов юнит везёт. См. inventory.ts. */
  inventory?: number
  /** Какой груз принимает склад юнита: без поля — любой. */
  accepts?: readonly Good[]
  /** Вместимость отдельных отсеков. */
  limits?: Amounts
  /** Полевая служба расходует привезённые аккумуляторы и керосин только на стоянке. */
  fieldService?: { radius: number; rate: number; secondsPerCell: number }
  /** Грузовик: возит груз по заявкам зон, из шахты, по маршруту. См. hauling.ts. */
  hauls?: boolean
  /** Вместимость пассажирского отсека. Места в нём делят с грузом. */
  seats?: number
  /** Занимаемые места на борту. Без этого поля юнит перевезти нельзя. */
  boardingSize?: number
  /** Транспортный луч: им юнит отдаёт ресурсы со своего склада или забирает на него. */
  beam?: BeamSpec
  /** Сколько тайлов от центра юнит видит; без поля — по классу, и не меньше дальности оружия. См. vision/sources.ts. */
  sight?: number
  /**
   * Магазин: сколько боеприпасов в полном, около десятой доли цены юнита. Его хватает на MAGAZINE_SECONDS огня
   * всеми стволами (пехоте — дольше), см. supply.ts. Без поля юнит стреляет бесплатно: безоружные и пока энергетическое
   * оружие — лазер и разряд.
   */
  ammo?: number
  /** Запас в секундах полёта. Первый бак или комплект аккумуляторов входит в смету выпуска. */
  flight?: { good: 'batteries' | 'kerosene'; seconds: number }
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

const tenderBays = { batteries: 6, kerosene: 16 } as const

const definitions = {
  mcv: {
    about: 'Пушка будущего главного здания едет на крыше: поворачивается, но не стреляет.',
    speed: 2.5,
    turn: 2.2,
    radius: 0.8,
    cost: 2000,
    buildTime: 30,
    kind: 'heavy',
    hp: 800,
    sight: 9,
    materials: { blocks: 20, metal: 20 },
    mounts: [{ turret: 'mcv', along: -0.19, across: 0 }],
    supply: 0,
  },
  builder: {
    boardingSize: 1,
    about: 'Строитель сам подвозит материалы на свою стройку, если их никто не везёт: кузов на 10 и луч, как у грузовика.',
    speed: 4,
    turn: 5,
    radius: 0.45,
    cost: 120,
    buildTime: 5,
    kind: 'vehicle',
    hp: 100,
    repair: 5,
    sight: 6,
    inventory: 10,
    beam: { radius: 2, rate: 10, give: true, take: true },
    supply: 1,
  },
  infantry: {
    boardingSize: 1,
    speed: 3,
    turn: 10,
    radius: 0.3,
    cost: 60,
    buildTime: 3,
    kind: 'infantry',
    hp: 50,
    weapon: 'rifle',
    ammo: 10,
    supply: 1,
  },
  truck: {
    boardingSize: 3,
    about: 'Грузовик возит добытое из шахты в хранилище и заказанное по зонам: см. hauling.ts. Своим лучом он и забирает груз, и сгружает его: зданиям лучи не нужны. Харвестер — шахта на колёсах: копает медленнее шахты, зато сам и где угодно, и сам возит руду на переработку. Тяжелее грузовика: его ловят в поле, и он должен пережить первый налёт.',
    speed: 3.5,
    turn: 4,
    radius: 0.45,
    cost: 150,
    buildTime: 8,
    kind: 'vehicle',
    hp: 150,
    sight: 6,
    inventory: 25,
    hauls: true,
    beam: { radius: 2, rate: 10, give: true, take: true },
    supply: 1,
  },
  flamer: {
    boardingSize: 1,
    about: 'Пехота. Огнемётчик: штурмовик ближнего боя — выжигает пехоту в окопах и здания, к броне ему не подойти.',
    speed: 3.4,
    turn: 10,
    radius: 0.3,
    cost: 140,
    buildTime: 5,
    kind: 'infantry',
    hp: 90,
    weapon: 'flame',
    research: 'flamer',
    ammo: 20,
    supply: 1,
  },
  rocketeer: {
    boardingSize: 1,
    speed: 2.6,
    turn: 10,
    radius: 0.3,
    cost: 120,
    buildTime: 5,
    kind: 'infantry',
    hp: 40,
    weapon: 'launcher',
    research: 'rockets',
    ammo: 20,
    supply: 1,
  },
  buggy: {
    about: 'Машинки: быстрые и хрупкие. Багги: за водителем сидит пассажир с миниганом и стреляет во все стороны. Она же разведчик: видит дальше всех на земле.',
    speed: 6,
    turn: 5,
    radius: 0.45,
    cost: 250,
    buildTime: 7,
    kind: 'vehicle',
    hp: 150,
    materials: { metal: 6 },
    sight: 11,
    ammo: 30,
    mounts: [{ turret: 'gunner', along: -0.16, across: 0 }],
    supply: 2,
  },
  flak: {
    boardingSize: 3,
    about: 'Зенитка: быстрая машина со спаренной автопушкой, бьёт только по воздуху — далеко и сильно.',
    speed: 5,
    turn: 4.5,
    radius: 0.5,
    cost: 350,
    buildTime: 8,
    kind: 'vehicle',
    hp: 170,
    weapon: 'flak',
    materials: { metal: 8 },
    sight: 10,
    ammo: 40,
    supply: 2,
  },
  lancer: {
    boardingSize: 3,
    about: 'Лазеру нужен кремний.',
    speed: 4.5,
    turn: 4.5,
    radius: 0.45,
    cost: 350,
    buildTime: 9,
    kind: 'vehicle',
    hp: 180,
    weapon: 'laser',
    materials: { metal: 8, silicon: 4 },
    research: 'lasers',
    supply: 2,
  },
  tank: {
    about: 'Тяжёлые: медленные, крепкие и дорогие. Весь второй тир собирают с компонентами: в них харит, и без его месторождения и цеха верхней техники нет. Танк бьёт ядрами из башни: она поворачивается сама, и стрелять можно на ходу. Кремний его прицела — в компонентах.',
    speed: 2.2,
    turn: 2.5,
    radius: 0.7,
    cost: 600,
    buildTime: 14,
    kind: 'heavy',
    hp: 450,
    materials: { metal: 20, parts: 2 },
    research: 'armor',
    ammo: 60,
    mounts: [{ turret: 'cannon', along: -0.06, across: 0 }],
    supply: 3,
  },
  artillery: {
    boardingSize: 6,
    about: 'Артиллерия: гаубица на колёсном лафете. Бьёт дальше турелей, но видит меньше, чем стреляет, — ей нужен разведчик; хрупкая и с мёртвой зоной вблизи, без прикрытия её съедают машинки. Второй тир.',
    speed: 2.4,
    turn: 2.2,
    radius: 0.6,
    cost: 800,
    buildTime: 16,
    kind: 'vehicle',
    hp: 200,
    weapon: 'artillery',
    sight: 8,
    ammo: 80,
    materials: { metal: 16, blocks: 4, parts: 2 },
    research: 'siege',
    supply: 3,
  },
  tesla: {
    about: 'Разрядник: тяжёлое шасси с разрядной башней. Катушку собирают из компонентов: в них харит, и без цеха её не сделать.',
    speed: 2,
    turn: 2.5,
    radius: 0.7,
    cost: 700,
    buildTime: 16,
    kind: 'heavy',
    hp: 500,
    materials: { metal: 15, silicon: 6, parts: 3 },
    research: 'arcs',
    mounts: [{ turret: 'arc', along: 0, across: 0 }],
    supply: 3,
  },
  carrier: {
    about: 'Носитель: колёсное шасси танка без своего оружия — на нём три ракетные турели и ремонтная. Ремонтной нужен компонент.',
    speed: 3,
    turn: 2.5,
    radius: 0.8,
    cost: 1200,
    buildTime: 20,
    kind: 'vehicle',
    hp: 700,
    materials: { metal: 25, silicon: 8, parts: 1 },
    research: 'siege',
    ammo: 120,
    mounts: [
      { turret: 'rocket', along: 0.36, across: -0.27 },
      { turret: 'rocket', along: 0.36, across: 0.27 },
      { turret: 'rocket', along: -0.28, across: -0.27 },
      { turret: 'repair', along: -0.28, across: 0.27 },
    ],
    supply: 4,
  },
  supplier: {
    about: 'Машина снабжения: хвост армии. Медленная и крупная, с пулемётчиком против разведки; раздаёт патроны своим вокруг, а сама берёт их у грузовиков в поле, из хранилищ сети и быстрее всего — на станции поставки.',
    speed: 2,
    turn: 2.2,
    radius: 0.75,
    cost: 450,
    buildTime: 12,
    kind: 'vehicle',
    hp: 400,
    materials: { metal: 12, blocks: 4 },
    sight: 7,
    ammo: 30,
    inventory: 150,
    accepts: ['ammo'],
    supplies: { radius: 6, rate: 10 },
    requires: ['supplyDepot'],
    mounts: [{ turret: 'gunner', along: 0.3, across: 0 }],
    supply: 2,
  },
  airTruck: {
    about: 'Летающий грузовик: везёт меньше обычного, зато вдвое быстрее и напрямик — над болотами и горами. Его сбивает ПВО.',
    speed: 7,
    turn: 5,
    radius: 0.45,
    cost: 300,
    buildTime: 10,
    kind: 'air',
    hp: 100,
    sight: 8,
    inventory: 10,
    hauls: true,
    beam: { radius: 2, rate: 10, give: true, take: true },
    materials: { metal: 3, batteries: 1 },
    flight: { good: 'batteries', seconds: 135 },
    supply: 2,
  },
  drone: {
    speed: 7.5,
    turn: 6,
    radius: 0.35,
    cost: 220,
    buildTime: 6,
    kind: 'air',
    hp: 70,
    weapon: 'machinegun',
    materials: { silicon: 3, batteries: 2 },
    flight: { good: 'batteries', seconds: 90 },
    ammo: 20,
    supply: 2,
  },
  gunship: {
    speed: 5,
    turn: 3,
    radius: 0.55,
    cost: 500,
    buildTime: 12,
    kind: 'air',
    hp: 200,
    weapon: 'launcher',
    materials: { metal: 12, silicon: 4, kerosene: 5 },
    flight: { good: 'kerosene', seconds: 150 },
    research: 'gunship',
    ammo: 50,
    supply: 3,
  },
  bomber: {
    about: 'Бомбардировщик: сносит здания и колонны с воздуха, но сам по воздуху не бьёт и хрупок — его встречают ракеты, турели и зенитки. Второй тир.',
    speed: 5.5,
    turn: 2.5,
    radius: 0.7,
    cost: 700,
    buildTime: 14,
    kind: 'air',
    hp: 180,
    weapon: 'bomb',
    sight: 7,
    ammo: 70,
    materials: { metal: 10, kerosene: 8, parts: 2 },
    flight: { good: 'kerosene', seconds: 144 },
    research: 'bombing',
    supply: 3,
  },
  heavyTruck: {
    about: 'Большой грузовик возит крупные партии между станциями. На широких дорогах получает обычный бонус колёсной техники.',
    speed: 2.5,
    turn: 2.4,
    radius: 0.6,
    cost: 300,
    buildTime: 14,
    kind: 'vehicle',
    hp: 300,
    sight: 6,
    inventory: 75,
    hauls: true,
    boardingSize: 6,
    beam: { radius: 2, rate: 15, give: true, take: true },
    materials: { metal: 12, blocks: 4 },
    research: 'vehicles',
    supply: 2,
  },
  airTransport: {
    about: 'Транспортный самолёт перевозит пассажиров и груз. Чем больше мест занимают пассажиры, тем меньше свободного места для груза.',
    speed: 4.5,
    turn: 3,
    radius: 0.75,
    cost: 750,
    buildTime: 20,
    kind: 'air',
    hp: 300,
    sight: 8,
    inventory: 60,
    seats: 6,
    hauls: true,
    beam: { radius: 2, rate: 15, give: true, take: true },
    materials: { metal: 15, parts: 4, kerosene: 6 },
    flight: { good: 'kerosene', seconds: 216 },
    research: 'airTransport',
    supply: 4,
  },
  airTender: {
    about: 'Мобильная авиамастерская. На стоянке обслуживает борта из двух отсеков, без подключения к сети.',
    speed: 3.5,
    turn: 3,
    radius: 0.65,
    cost: 480,
    buildTime: 14,
    kind: 'vehicle',
    hp: 240,
    sight: 6,
    materials: { metal: 12, blocks: 4, batteries: 2 },
    research: 'aviation',
    requires: ['airfield'],
    inventory: tenderBays.batteries + tenderBays.kerosene,
    accepts: Object.keys(tenderBays) as (keyof typeof tenderBays)[],
    limits: tenderBays,
    fieldService: { radius: 3.5, rate: 1 / 12, secondsPerCell: 60 },
    supply: 2,
  },
} as const satisfies Record<string, UnitSpec<string>>

export type UnitType = keyof typeof definitions

export const UNITS: Record<UnitType, UnitSpec> = definitions
