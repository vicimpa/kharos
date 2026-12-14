import type { Amounts, BeamSpec, Good, Materials, Ware } from './cargo'
import { ORE_SPECS, type Ore } from './ores'
import { stockedFor, type Product } from './products'
import type { MountSpec, TurretType } from './turrets'
import type { UnitType } from './units'
import type { Topic } from './research'

/** Что симуляция знает о виде здания. Как оно выглядит, знает клиент: см. render/buildings/art.ts. */
export interface BuildingSpec<RequiredBuilding extends string = BuildingType> {
  /** Сколько тайлов здание занимает на земле. */
  width: number
  height: number
  /** Цена в кредитах. Из неё же считается время стройки: см. BUILD_RATE. */
  cost: number
  /**
   * Радиус собственной зоны строительства в тайлах от центра здания. Такое здание начинает зону само,
   * и ставить его можно вне своих зон; остальные здания только расширяют зону, в которой стоят.
   */
  zone?: number
  /** На сколько тайлов расширяет зону готовое здание; без поля — общий EXPAND_RADIUS, 0 — не расширяет. */
  expand?: number
  /** Оборонительную постройку можно ставить на песок, где она получает только SAND_DURABILITY прочности. */
  defense?: boolean
  /** Абсолютная прочность; без поля считается из цены здания, см. buildingHp. */
  hp?: number
  /** Турели на здании: каждая — отдельная прикреплённая сущность, см. turrets.ts. */
  mounts?: readonly MountSpec[]
  /** Сколько тайлов от центра видит готовое здание; без поля — на BUILDING_SIGHT от края. См. vision/sources.ts. */
  sight?: number
  /** Ворота: открыты, пока рядом нет чужих, см. gates.ts. */
  gate?: boolean
  /** На сколько тайлов от центра здание разведывает вспышками, см. radar.ts; с уровнем радиус растёт. */
  scan?: number
  /** Энергия: больше нуля — вырабатывает, меньше — потребляет. */
  power?: number
  /**
   * Добывает из месторождения под собой в свой склад, пока там есть место. Что и как быстро — решает
   * месторождение, см. DEPOSIT_KINDS. Ставится только на месторождение.
   */
  extract?: boolean
  /** Материалы на стройку вдобавок к кредитам: их привозят на площадку грузовики из хранилищ зоны. */
  materials?: Materials
  /** Склад: сколько груза помещается в здании. См. inventory.ts. */
  inventory?: number
  /** Какой груз принимает склад здания: без поля — любой. Хранилищам кладут готовое, переработке — руду. */
  accepts?: readonly Good[]
  /** Предел по каждому виду груза вдобавок к общему объёму склада: см. roomFor. */
  limits?: Amounts
  /** Склад здания — хранилище: в него свозят готовое, из него берут на нужды зоны и на продажу. */
  stores?: boolean
  /**
   * Перерабатывает эту руду из своего склада в её ресурс со скоростью REFINE_RATE. Принимает руду от шахт,
   * а готовое отдаёт по общим заявкам. На каждую руду — своё здание. См. refining.ts.
   */
  refines?: Ore
  /**
   * Завод изделия: собирает его из ресурсов своего склада по рецепту. Новый завод стоит выключенным, пока игрок
   * его не включит. Сырьё заказывает у своей зоны, готовое отдаёт по заявкам и вывозит в хранилища. См. assembly.ts.
   */
  assembles?: Product
  /**
   * Турели здания стреляют боеприпасами с его склада: каждый выстрел тратит WeaponSpec.ammo, пустой склад —
   * турель молчит. Склад здание заказывает у зоны само; достроенное стоит пустым, пока не подвезут.
   */
  ammo?: boolean
  /** Транспортный луч: им здание отдаёт ресурсы со своего склада или забирает на него. См. inventory.ts. */
  beam?: BeamSpec
  /**
   * Станция поставки: держит на складе груз машин снабжения и своим лучом грузит их, когда они рядом. Склад заказывает
   * у зоны сама, как турель патроны; по общим заявкам не отдаёт — это запас армии. См. supply.ts.
   */
  depot?: boolean
  /**
   * Аэродром: над ним авиация пополняет магазины из хранилищ его сети. В кругах сети, но не над аэродромом, ей
   * не пополниться — пустая летит сюда или к машине снабжения. См. supply.ts.
   */
  rearms?: boolean
  /** Полных зарядов или баков в секунду на всех клиентов при полном питании. */
  service?: { good: 'batteries' | 'kerosene'; rate: number }
  /**
   * Станция запроса держит запас для потребителей. Другим станциям и складам отдаёт только излишек
   * сверх заказа игрока (Wanted). См. logistics/requests.ts.
   */
  requester?: boolean
  /** Через это здание продают ресурсы: грузовики свозят их сюда из хранилищ его зоны, см. trade.ts. */
  trades?: boolean
  /** Открывает автопродажу космопортам своей энергосети. */
  exchange?: boolean
  /** Каких юнитов здание производит, когда достроено. Потребитель энергии при её нехватке производит медленнее. */
  produces?: readonly UnitType[]
  /** Доход в кредитах в секунду. У потребителя энергии он падает вместе с её нехваткой. */
  income?: number
  /**
   * Таким зданиям тесно в одной зоне: каждое следующее просит на одну норму энергии больше предыдущего.
   * Поэтому отдача от них падает, и ставить их без счёта невыгодно.
   */
  crowding?: boolean
  /**
   * Готовое здание чинит повреждённые свои здания и юниты в этом радиусе, в тайлах от своего центра до края цели,
   * а пехоте там помогает поправляться быстрее (STATION_REGEN). Не строит. Работает с долей энергии своей зоны.
   */
  repair?: number
  /**
   * Труба сети: наземная (surface) связывает соседние по стороне трубы и здания; колодец (well) — ещё и с ближайшим
   * своим колодцем по прямой не дальше UNDERGROUND_REACH, подземным отрезком. См. zones.ts и pipes.ts.
   */
  pipe?: 'surface' | 'well'
  /** Здание не подключается к сети труб: стене нечего брать и отдавать. */
  isolated?: boolean
  /** Здание ведёт исследования, см. research.ts. */
  researches?: boolean
  /** Генератор щита: радиус купола от центра, ёмкость в единицах прочности и рост в секунду при полной энергии (shields.ts). */
  shield?: { radius: number; capacity: number; regen: number }
  /**
   * Накопитель энергии: копит излишек выработки своей зоны и отдаёт его, когда энергии не хватает. capacity — сколько
   * держит, в единицах энергии на секунду; rate — сколько энергии в секунду берёт или отдаёт. См. storeEnergy в income.ts.
   */
  battery?: { capacity: number; rate: number }
  /**
   * Реактор: вырабатывает power, только пока горит стержень, — один на seconds секунд, пока включён, выключенный
   * не жжёт. Стержни держит на своём складе и заказывает у зоны сам, как турель патроны. См. reactors.ts.
   */
  burns?: { good: Product; seconds: number }
  /**
   * Разрушенное с топливом внутри взрывается: урон damage в центре до нуля на краю radius, по всем без разбора.
   * Разбор строителями не взрывает. См. meltdown в reactors.ts.
   */
  meltdown?: { radius: number; damage: number }
  /**
   * Ракетная шахта: собирает боеголовку — cost кредитов и materials из сети, seconds секунд при полной энергии — и пускает
   * её в любую точку карты через launch секунд после приказа. Ракета летит speed тайлов в секунду; взрыв blast — урон
   * damage до core тайлов от точки удара, к radius спадает до нуля. См. silos.ts.
   */
  warhead?: {
    cost: number
    materials: Materials
    seconds: number
    launch: number
    speed: number
    blast: { radius: number; core: number; damage: number }
  }
  /**
   * Перехватчик: собирает ракеты-перехватчики по одной — cost кредитов и materials из сети, seconds секунд при полной
   * энергии — сам, пока их меньше capacity. Каждая сбивает одну чужую ядерную ракету, чья точка удара не дальше radius
   * тайлов от его центра, когда та входит в этот круг; ракета-перехватчик летит speed тайлов в секунду. См. silos.ts.
   */
  intercept?: { radius: number; cost: number; materials: Materials; seconds: number; speed: number; capacity: number }
  /**
   * Дерево технологий: здание появляется в списке строителя, когда у игрока стоят готовыми все здания из этого списка.
   * Снесли нужное — новое такое не заложить, пока его не восстановят; построенное остаётся. Главное здание строители
   * не ставят: его привозит MCV. Покрытия доступны всегда.
   */
  requires?: readonly RequiredBuilding[]
  /**
   * Исследование (Topic), которое открывает здание вдобавок к requires. Исследование переработки открывает
   * и завод, и хранилище ресурса. Хранилище изделия требует готового цеха.
   * Трубы и колодцы строители в меню не берут, их тянут: темы проверяет протяжка, см. pipeStroke.
   */
  research?: Topic
  /** Место в меню строителя: без поля строители это здание не возводят. См. BUILDABLE. */
  menu?: number
  /** Пояснение к записи для того, кто правит данные; игре не нужно. */
  about?: string
}

/** В переработке по одному отсеку на кузов руды и на столько же готового ресурса. */
function refinery<O extends Ore>(refines: O) {
  const capacity = 30
  const resource = ORE_SPECS[refines].resource
  return { inventory: 2 * capacity, refines, accepts: [refines, resource], limits: { [refines]: capacity, [resource]: capacity } }
}

/** Цех принимает сырьё своего рецепта и оставляет отдельное место под готовое изделие. */
function assemblyPlant<P extends Product>(assembles: P) {
  const limits = { ...stockedFor(assembles), [assembles]: 30 }
  const accepts = Object.keys(limits) as Good[]
  const inventory = Object.values(limits).reduce((sum, amount) => sum + amount, 0)
  return { inventory, assembles, accepts, limits }
}

/** Хранилище принимает один готовый груз; объём задаёт конкретный вид здания. */
function warehouse<W extends Ware>(good: W, inventory: number) {
  return { inventory, accepts: [good], stores: true } as const
}

/** Один боевой модуль по центру башни и запас на подвоз из своей зоны. */
function ammoTurret<T extends TurretType>(turret: T) {
  return { inventory: 120, accepts: ['ammo'], ammo: true, mounts: [{ turret, along: 0, across: 0 }] } as const
}

/** На сколько тайлов от своего центра расширяет зону готовая труба или колодец. */
export const PIPE_REACH = 3

const definitions = {
  command: {
    about: 'Доход главного здания не даёт остаться без кредитов совсем: на генератор он копит долго, но копит. Своего склада у главного здания нет: всё готовое лежит в хранилищах своего вида. Пушка на крыше держит всю зону главного здания: одиночкам и разведке к нему не подойти. Строители возводят его только в своей зоне и из тех же материалов, что MCV: новое место занимают MCV, а отстроенная база восстанавливает ядро.',
    width: 3,
    height: 3,
    cost: 2000,
    materials: { blocks: 20, metal: 20 },
    income: 0.2,
    zone: 12,
    sight: 12,
    produces: ['builder', 'truck'],
    mounts: [{ turret: 'core', along: 0, across: -1.125 }],
  },
  smelter: {
    about: 'Переработка — по зданию на руду: каждое принимает только свою руду и выдаёт её ресурс, один передел (§4.3 шаг 5). Приём 1,5 руды/с — примерно полторы шахты металла: где поставить завод между шахтами и хранилищем, решает игрок. Руду держит про запас на кузов, готовое отдаёт по общим заявкам. Переработку открывает электростанция, а не шахта: так решили, когда руду возили и харвестеры (2026-10-07).',
    width: 3,
    height: 3,
    cost: 300,
    power: -3,
    ...refinery('metalOre'),
    requires: ['generator'],
    research: 'metalOre',
    menu: 4,
  },
  siliconWorks: {
    width: 3,
    height: 2,
    cost: 400,
    power: -4,
    ...refinery('siliconOre'),
    requires: ['generator'],
    research: 'siliconOre',
    menu: 5,
  },
  distillery: {
    width: 2,
    height: 3,
    cost: 400,
    power: -5,
    ...refinery('fuelOre'),
    requires: ['generator'],
    research: 'fuelOre',
    menu: 6,
  },
  enricher: {
    width: 2,
    height: 2,
    cost: 650,
    power: -7,
    ...refinery('khariteOre'),
    requires: ['generator'],
    research: 'khariteOre',
    menu: 7,
  },
  evaporator: {
    about: 'Выпарка лития из рассола солончаков и урановая фабрика: второй слой, база работает и без них.',
    width: 3,
    height: 2,
    cost: 500,
    power: -5,
    ...refinery('lithiumOre'),
    requires: ['generator'],
    research: 'lithiumOre',
    menu: 8,
  },
  uraniumMill: {
    width: 2,
    height: 2,
    cost: 800,
    power: -8,
    ...refinery('uraniumOre'),
    requires: ['generator'],
    research: 'uraniumOre',
    menu: 9,
  },
  blockPlant: {
    about: 'Заводы изделий: каждый собирает своё изделие из ресурсов (§3.7 design.md). Склад общий на сырьё и готовое.',
    width: 2,
    height: 2,
    cost: 300,
    power: -3,
    ...assemblyPlant('blocks'),
    requires: ['smelter'],
    research: 'blocks',
    menu: 10,
  },
  ammoPlant: {
    width: 2,
    height: 2,
    cost: 300,
    power: -3,
    ...assemblyPlant('ammo'),
    requires: ['smelter'],
    research: 'ammo',
    menu: 11,
  },
  partsPlant: {
    width: 2,
    height: 2,
    cost: 300,
    power: -3,
    ...assemblyPlant('parts'),
    requires: ['siliconWorks'],
    research: 'parts',
    menu: 12,
  },
  rodPlant: {
    width: 2,
    height: 2,
    cost: 300,
    power: -3,
    ...assemblyPlant('rods'),
    requires: ['uraniumMill'],
    research: 'rods',
    menu: 13,
  },
  batteryPlant: {
    width: 2, height: 2, cost: 280, power: -3,
    ...assemblyPlant('batteries'),
    requires: ['siliconWorks'], research: 'batteries', menu: 46,
  },
  kerosenePlant: {
    width: 2, height: 2, cost: 320, power: -4,
    ...assemblyPlant('kerosene'),
    requires: ['distillery'], research: 'kerosene', menu: 47,
  },
  keroseneTank: {
    width: 2, height: 2, cost: 160,
    ...warehouse('kerosene', 120),
    requires: ['kerosenePlant'], research: 'kerosene', menu: 48,
  },
  charger: {
    width: 2, height: 2, cost: 220, power: -5,
    ...warehouse('batteries', 60),
    service: { good: 'batteries', rate: 1 / 6 },
    materials: { metal: 4, batteries: 2 },
    requires: ['generator'], research: 'batteries', menu: 49,
  },
  fuelPad: {
    width: 2, height: 2, cost: 250, power: -2,
    inventory: 24, accepts: ['kerosene'],
    service: { good: 'kerosene', rate: 1 / 8 },
    materials: { metal: 6 },
    requires: ['generator'], research: 'kerosene', menu: 50,
  },
  factory: {
    about: 'Машинный завод: машинки и тяжёлая техника. Строится из стройблоков: военная промышленность требует цеха.',
    width: 3,
    height: 3,
    cost: 450,
    power: -5,
    materials: { blocks: 10 },
    produces: ['buggy', 'flak', 'lancer', 'supplier', 'tank', 'artillery', 'tesla', 'carrier', 'mcv', 'heavyTruck', 'airTender'],
    requires: ['radar'],
    research: 'vehicles',
    menu: 30,
  },
  lab: {
    about: 'Лаборатория ведёт исследования: они открывают переработку, цеха, армию и уровни зданий. Нужна с самого начала — до плавильни, — поэтому дешёвая и без материалов; несколько лабораторий исследуют одну тему вместе, быстрее. Склад — под сырьё нынешней темы: его подвозят грузовики и трубы, см. requestsOf в logistics/requests.ts.',
    width: 2,
    height: 2,
    cost: 300,
    power: -3,
    researches: true,
    inventory: 40,
    requires: ['generator'],
    menu: 32,
  },
  repairStation: {
    about: 'Ремонтная станция чинит технику и здания вокруг себя — так же и за ту же цену, что строитель, и тоже не под огнём: это пункт обслуживания в тылу. Пехота рядом поправляется быстрее. Без энергии не работает.',
    width: 3,
    height: 3,
    cost: 500,
    power: -3,
    materials: { blocks: 8 },
    repair: 5.5,
    requires: ['factory'],
    research: 'repair',
    menu: 33,
  },
  supplyDepot: {
    about: 'Станция поставки: здесь машины снабжения грузятся вчетверо быстрее, чем у хранилищ сети. Без неё машину снабжения не заказать.',
    width: 3,
    height: 2,
    cost: 350,
    materials: { blocks: 6 },
    inventory: 300,
    accepts: ['ammo'],
    depot: true,
    beam: { radius: 3, rate: 40, give: true },
    requires: ['factory'],
    research: 'vehicles',
    menu: 34,
  },
  airfield: {
    about: 'Аэродром пополняет боезапас авиации и медленно заряжает лёгкие борта.',
    width: 4,
    height: 3,
    cost: 500,
    power: -4,
    materials: { metal: 15, blocks: 5 },
    produces: ['airTruck', 'drone', 'gunship', 'bomber', 'airTransport'],
    rearms: true,
    service: { good: 'batteries', rate: 1 / 18 },
    requires: ['radar'],
    research: 'aviation',
    menu: 31,
  },
  generator: {
    about: 'Электростанция.',
    width: 2,
    height: 2,
    cost: 300,
    power: 10,
    requires: ['command'],
    menu: 1,
  },
  accumulator: {
    about: 'Накопитель держит минуту работы электростанции: база переживает снесённую станцию или перегруз, пока его хватает. Строится из лития: это его работа.',
    width: 2,
    height: 2,
    cost: 400,
    materials: { lithium: 12, batteries: 4 },
    battery: { capacity: 600, rate: 10 },
    requires: ['generator'],
    research: 'accumulators',
    menu: 25,
  },
  reactor: {
    about: 'Реактор даёт шесть электростанций на 9 тайлах вместо 24 и жжёт стержень в минуту — около 90 кредитов сырья. Разрушенный с топливом взрывается: его ставят за стеной и в стороне.',
    width: 3,
    height: 3,
    cost: 2500,
    power: 60,
    materials: { blocks: 10, parts: 10 },
    inventory: 4,
    accepts: ['rods'],
    burns: { good: 'rods', seconds: 60 },
    meltdown: { radius: 4, damage: 600 },
    requires: ['uraniumMill'],
    research: 'atom',
    menu: 26,
  },
  silo: {
    about: 'Ракетная шахта: ядерный удар в любую точку карты (§9 п. 4 design.md). Боеголовка — 20 стержней: удар стоит урана на двадцать минут реактора. Ракета чуть быстрее дрона: от пуска до удара через всю карту около двух минут. Разрушенная с боеголовкой рвётся, как реактор, — без ядерного взрыва.',
    width: 3,
    height: 3,
    cost: 3000,
    power: -10,
    materials: { blocks: 20, parts: 10 },
    meltdown: { radius: 4, damage: 600 },
    warhead: {
      cost: 2000,
      materials: { rods: 20, parts: 10 },
      seconds: 180,
      launch: 30,
      speed: 8,
      blast: { radius: 12, core: 6, damage: 3000 },
    },
    requires: ['rodPlant'],
    research: 'warheads',
    menu: 27,
  },
  interceptor: {
    about: 'Перехватчик: защита от ядерного удара. Без урана — его с орбиты не купить, и защита из урана оставила бы беззащитным каждого, кто сел не в рыжих пустошах. Дешевле удара (2100 против 5000 с лишним), но строится заранее. Держит четыре ракеты: залп из нескольких шахт один перехватчик тоже встречает. Перехватчик своей темы не просит: защита не должна ждать дерева. Радар нужен — им он видит ракету.',
    width: 2,
    height: 2,
    cost: 1500,
    power: -4,
    materials: { parts: 8 },
    intercept: {
      radius: 80,
      cost: 600,
      materials: { parts: 4, fuel: 10 },
      seconds: 60,
      speed: 30,
      capacity: 4,
    },
    requires: ['radar'],
    menu: 44,
  },
  matter: {
    about: 'Генератор материи — базовый доход: превращает энергию в кредиты. Первая электростанция окупает его быстро, дальше теснота делает каждый следующий всё дороже. Он страховка на случай, когда линий добычи нет (§4.3 шаг 3): одной электростанции хватает на два генератора.',
    width: 2,
    height: 2,
    cost: 250,
    power: -3,
    income: 1.5,
    crowding: true,
    requires: ['generator'],
    menu: 2,
  },
  radar: {
    about: 'Радар открывает туман далеко вокруг: так видно, кто идёт к базе, и куда бить артиллерией.',
    width: 2,
    height: 2,
    cost: 400,
    power: -3,
    sight: 14,
    scan: 60,
    requires: ['generator'],
    research: 'radar',
    menu: 35,
  },
  windtrap: { width: 2, height: 2, cost: 300 },
  barracks: {
    width: 3,
    height: 2,
    cost: 250,
    power: -2,
    produces: ['infantry', 'rocketeer', 'flamer'],
    requires: ['radar'],
    research: 'infantry',
    menu: 29,
  },
  mine: {
    about: 'Шахта энергии не просит и начинает свою зону: тянуть к месторождению цепочку зданий не нужно. Добытое копится в шахте, пока его не выкачают грузовики.',
    width: 2,
    height: 2,
    cost: 300,
    zone: 7,
    extract: true,
    inventory: 60,
    requires: ['generator'],
    research: 'prospecting',
    menu: 3,
  },
  metalYard: {
    about: 'Хранилища: по одному на каждый ресурс и каждое изделие. Стройблоки громоздкие; боеприпасов делают много, и бункер под них вместительный; компоненты дорогие и мелкие.',
    width: 3,
    height: 2,
    cost: 150,
    ...warehouse('metal', 400),
    research: 'metalOre',
    menu: 14,
  },
  siliconStore: {
    width: 2,
    height: 2,
    cost: 150,
    ...warehouse('silicon', 300),
    research: 'siliconOre',
    menu: 15,
  },
  fuelTank: {
    width: 2,
    height: 2,
    cost: 200,
    ...warehouse('fuel', 300),
    research: 'fuelOre',
    menu: 16,
  },
  khariteVault: {
    width: 1,
    height: 1,
    cost: 250,
    ...warehouse('kharite', 60),
    research: 'khariteOre',
    menu: 17,
  },
  lithiumStore: {
    width: 2,
    height: 1,
    cost: 200,
    ...warehouse('lithium', 120),
    research: 'lithiumOre',
    menu: 18,
  },
  uraniumCask: {
    width: 1,
    height: 1,
    cost: 300,
    ...warehouse('uranium', 60),
    research: 'uraniumOre',
    menu: 19,
  },
  blockYard: {
    width: 2,
    height: 2,
    cost: 150,
    ...warehouse('blocks', 200),
    requires: ['blockPlant'],
    menu: 20,
  },
  ammoBunker: {
    width: 2,
    height: 1,
    cost: 200,
    ...warehouse('ammo', 300),
    requires: ['ammoPlant'],
    menu: 21,
  },
  partsLocker: {
    width: 1,
    height: 1,
    cost: 200,
    ...warehouse('parts', 60),
    requires: ['partsPlant'],
    menu: 22,
  },
  rodRack: {
    width: 1,
    height: 1,
    cost: 300,
    ...warehouse('rods', 40),
    requires: ['rodPlant'],
    menu: 23,
  },
  requestStation: {
    about: 'Станция запроса: держит заказанный игроком груз там, где он нужен, — у дальней стройки, у турелей, у армии.',
    width: 2,
    height: 2,
    cost: 250,
    materials: { metal: 10 },
    inventory: 100,
    requester: true,
    requires: ['smelter'],
    research: 'metalOre',
    menu: 24,
  },
  spaceport: {
    about: 'Космопорт торгует: энергию просит всегда. Товар на продажу грузовики сгружают в трюм корабля. Строится из металла, а не из стройблоков: с него начинаются деньги, и первой продаже хватает одной линии металла — без цеха и кремния.',
    width: 3,
    height: 3,
    cost: 450,
    power: -5,
    materials: { metal: 20 },
    trades: true,
    inventory: 400,
    accepts: [
      'metal',
      'silicon',
      'fuel',
      'kharite',
      'lithium',
      'uranium',
      'blocks',
      'ammo',
      'parts',
      'rods',
      'batteries',
      'kerosene',
    ],
    requires: ['generator'],
    research: 'trade',
    menu: 28,
  },
  exchange: {
    about: 'Одна биржа ведёт автопродажу во всех космопортах своей энергосети. Каждый порт хранит свой порог.',
    width: 2,
    height: 2,
    cost: 150,
    materials: { metal: 10, parts: 4 },
    power: -2,
    exchange: true,
    requires: ['spaceport'],
    research: 'exchange',
    menu: 45,
  },
  wall: {
    about: 'Дешёвая стена не расширяет зону: иначе цепочкой стен можно было бы бесплатно протянуть контроль через карту.',
    width: 1,
    height: 1,
    cost: 30,
    hp: 400,
    defense: true,
    expand: 0,
    isolated: true,
    requires: ['command'],
    research: 'walls',
    menu: 36,
  },
  gate: {
    width: 1,
    height: 1,
    cost: 90,
    hp: 400,
    defense: true,
    expand: 0,
    isolated: true,
    gate: true,
    requires: ['command'],
    research: 'gates',
    menu: 37,
  },
  pipe: {
    about: 'Трубы связывают здания в сеть: по ним идут груз и энергия. Наземная дешёвая и хрупкая и перекрывает проезд, как стена; колодцы ведут подземный отрезок, под которым ездят и строят, а уязвимы только сами колодцы.',
    width: 1,
    height: 1,
    cost: 5,
    hp: 60,
    expand: PIPE_REACH,
    sight: 1,
    pipe: 'surface',
    research: 'pipes',
  },
  well: { width: 1, height: 1, cost: 40, hp: 250, expand: PIPE_REACH, sight: 1, pipe: 'well', research: 'wells' },
  turret: {
    about: 'Узел связи подключает здания вокруг без труб: дороже трубы, просит энергию и уязвим — снесли узел, распалась сеть. Оборонительные турели используют то же оружие, что техника, и стреляют боеприпасами со своего склада. На песке все оборонительные постройки слабее.',
    width: 1,
    height: 1,
    cost: 250,
    hp: 450,
    defense: true,
    ...ammoTurret('gunner'),
    requires: ['radar'],
    research: 'ammo',
    menu: 38,
  },
  rocketTurret: {
    width: 1,
    height: 1,
    cost: 300,
    hp: 400,
    defense: true,
    ...ammoTurret('rocket'),
    requires: ['radar'],
    research: 'rockets',
    menu: 39,
  },
  laserTurret: {
    about: 'Лазерная турель — противотанковая: бьёт мгновенно и лучше всего по тяжёлой броне. Патронов не просит, а питается от энергии зоны: грузовики ей не нужны, но электростанция — нужна.',
    width: 1,
    height: 1,
    cost: 400,
    hp: 450,
    defense: true,
    power: -2,
    mounts: [{ turret: 'laser', along: 0, across: 0 }],
    requires: ['radar'],
    research: 'lasers',
    menu: 41,
  },
  arcTurret: {
    about: 'Разрядная турель — против толпы: разряд бьёт цель и перескакивает на соседей, достаёт и до летающих, но недалеко. Как и лазерная, патронов не просит и стреляет энергией зоны, только берёт её больше.',
    width: 1,
    height: 1,
    cost: 500,
    hp: 450,
    defense: true,
    power: -3,
    mounts: [{ turret: 'arc', along: 0, across: 0 }],
    requires: ['radar'],
    research: 'arcs',
    menu: 42,
  },
  shieldGenerator: {
    about: 'Генератор щита гасит урон по своим под куполом от стрелков снаружи: против артиллерии и бомбардировщиков, а не против штурма вплотную. Энергию берёт всегда; строится из компонентов.',
    width: 2,
    height: 2,
    cost: 1200,
    power: -6,
    materials: { parts: 5 },
    shield: { radius: 7, capacity: 4000, regen: 100 },
    research: 'shields',
    menu: 43,
  },
  cannonTurret: {
    width: 1,
    height: 1,
    cost: 450,
    hp: 500,
    defense: true,
    ...ammoTurret('cannon'),
    requires: ['radar'],
    research: 'armor',
    menu: 40,
  },
} as const satisfies Record<string, BuildingSpec<string>>

export type BuildingType = keyof typeof definitions

/** Числа баланса — параметры расчётов. Конкретный вид сохраняет точную форму вложенных записей и ссылки на другие виды. */
type BuildingValues<T> = T extends number ? number : { [P in keyof T]: BuildingValues<T[P]> }

export const BUILDINGS: BuildingValues<typeof definitions> & Record<BuildingType, BuildingSpec> = definitions
