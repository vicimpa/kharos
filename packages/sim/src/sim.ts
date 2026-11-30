import { Loop, World, type System, type Time, type WorldSnapshot } from '@kharos/engine/ecs'
import type { WeatherOptions } from './weather'
import { areaOf, createLand, loadLand, saveLand, type GeneratorConfig, type Land } from '@kharos/engine/terrain'
import { createLandMemory, saveLandMemory, updateLandMemory, type LandMemory, type LandMemorySave } from './landMemory'
import { applyLevel, buildingSpec, createOccupancy, type BuildingType, type Occupancy } from './buildings'
import { equipStorage } from './inventory'
import { fight, recover } from './combat'
import { assemble } from './assembly'
import { research, triggers } from './research'
import { scan } from './radar'
import { gates } from './gates'
import { materializeAlliances } from './allies'
import { apply, type Command } from './commands'
import { Building, Carrier, Inventory, Pave, Position, SAVED, Site, Unit } from './components'
import { mountTurrets } from './turrets'
import { adoptLegacyDeposits, createDeposits, saveDeposits, type DepositLayer, type DepositsSave } from './deposits'
import { renewDeposits } from './renewal'
import { unitSpec } from './units'
import type { Entity } from '@kharos/engine/ecs'
import { construct } from './construction'
import { DEFAULT_RULES, type Rules } from './rules'
import { chargeShields } from './shields'
import { convert, deployOrders } from './conversion'
import { haul } from './hauling'
import { fetchMaterials } from './fetching'
import { pipeFlow } from './pipes'
import { markBusy } from './busy'
import { closeBooks, earn, openBooks, storeEnergy } from './income'
import { burnFuel } from './reactors'
import { launchMissiles } from './silos'
import { ferry } from './ferry'
import { trade } from './trade'
import { moveUnits, planPaths } from './movement'
import { produceUnits } from './production'
import { refine } from './refining'
import { followCarriers, restTurrets } from './turrets'
import { createPaving, loadPaving, savePaving, settlePave, type Paving } from './paved'
import { createBuildMemory, saveBuildMemory, updateBuildMemory, type BuildMemory, type BuildMemorySave } from './buildMemory'
import { createPaveMemory, savePaveMemory, updatePaveMemory, type PaveMemory, type PaveMemorySave } from './paveMemory'
import { createTraces, type Traces } from './traces'
import { createVision, type Vision } from './vision'
import { followOrders } from './orders'
import { patrol } from './tactics'
import { supply } from './supply'
import { withUnitSpace } from './unitSpace'

export { DEFAULT_RULES, type Rules }

/** Частота мира определяет длительность тика в сохранениях KHRS. */
export const TICKS_PER_SECOND = 20

/** Границы карты в тайлах. Правая и нижняя — не включая. */
export interface Bounds {
  left: number
  top: number
  right: number
  bottom: number
}

export interface SimOptions {
  generator: GeneratorConfig
  /** Ширина карты в тайлах; height — высота, нет — карта квадратная. Середина карты — в начале координат. */
  size: number
  height?: number
  /** Правила; чего нет — по умолчанию. */
  rules?: Partial<Rules>
  /** Туман войны; false — каждый видит всю карту и всё на ней. По умолчанию включён. */
  fog?: boolean
  /** Смена дня и ночи и непогода; чего нет — по умолчанию. См. weather.ts. */
  weather?: Partial<WeatherOptions>
}

/** Сохранение симуляции. Обычные данные: их можно положить в JSON, на диск или отправить по сети. */
/**
 * Версия формата сохранения. Меняется, когда старые сохранения перестают подходить: тогда они отбрасываются.
 * 16 — руда: шахты кладут в свой склад руду, а не готовый ресурс, и в старых сохранениях она осталась бы там навсегда.
 * 17 — изделия: склады хранилищ помнят, что принимают, и в старых сохранениях не взяли бы стройблоки и боеприпасы;
 * у старых турелей нет склада патронов.
 * 19 — хранилища под каждый ресурс: общего хранилища больше нет.
 * 21 — сети труб: здания связаны только трубами, и старые базы без труб развалились бы на отдельные здания (вайп).
 * 20 — двоичный файл, см. packages/session/src/save.ts, и в нём карта мира. С неё старые сохранения поднимаются миграциями, а не
 * отбрасываются.
 * 22 — харвестера больше нет: сохранения с ним не переносятся, а отбрасываются (OLDEST_VERSION в packages/session/src/save.ts).
 * 23 — лаборатории вместо техцентра и дерево исследований с переработкой и армией: миграция adoptLabs в research.ts.
 */
export const SAVE_VERSION = 23

export interface SimSave extends SimOptions {
  version: typeof SAVE_VERSION
  tick: number
  world: WorldSnapshot
  /** Разведанное каждым игроком, см. Vision.map. В старых сохранениях его нет: там карта начинается закрытой. */
  explored?: Record<string, number[]>
  /** Карта мира, см. saveLand: с ней мир не зависит от того, каким стал генератор. */
  land: Uint8Array
  /** Что игроки знают о правках карты, см. landMemory.ts. */
  landMemory?: LandMemorySave
  /** Месторождения, см. DepositLayer. В прежних сохранениях их нет: клетки досчитает генератор. */
  deposits?: DepositsSave
  /** Готовое покрытие, см. savePaving. В прежних сохранениях его нет: там оно — сущности, и при загрузке уходит в слой. */
  paving?: number[]
  /** Что игроки знают о покрытии, см. paveMemory.ts. */
  paveMemory?: PaveMemorySave
  /** Какими игроки помнят чужие здания, см. buildMemory.ts. В прежних сохранениях этого нет: там их не помнят. */
  buildMemory?: BuildMemorySave
}

/** Результаты исполненных действий с начала последнего advance. */
export type SimEvent =
  | { type: 'built'; entity: Entity; player: number; building: BuildingType; x: number; y: number }
  | { type: 'gift'; player: number; to: number; units: number }
  | { type: 'ferryDeparted' | 'ferryArrived'; player: number; to: number }

/**
 * Симуляция — вся игра без картинки и ввода: мир, местность, правила. Не знает про браузер,
 * поэтому одинаково работает в клиенте, в Web Worker и на сервере. Снаружи на неё влияют только
 * команды (send) и ход времени (advance); всё остальное клиент лишь читает.
 */
export interface Sim {
  readonly options: SimOptions
  readonly bounds: Bounds
  readonly world: World
  readonly land: Land
  /** Что игроки знают о правках карты: правки в тумане игрок узнаёт, только увидев. */
  readonly landMemory: LandMemory
  /** Месторождения: слой карты, см. deposits.ts. */
  readonly deposits: DepositLayer
  readonly occupancy: Occupancy
  /** Какое покрытие — фундамент, дорога, мост — лежит на каком тайле. См. paving.ts. */
  readonly paving: Paving
  /** Что игроки знают о покрытии: чужое игрок узнаёт, только увидев. */
  readonly paveMemory: PaveMemory
  /** Какими игроки помнят чужие здания, ушедшие в туман: хост отдаёт это при входе. */
  readonly buildMemory: BuildMemory
  /** Что видит каждый игрок: по ней хост решает, что слать клиенту, а клиент рисует туман. */
  readonly vision: Vision
  /** Следы на земле: колеи, гарь, остовы. См. traces.ts. */
  readonly traces: Traces
  /** Правила. Поля можно менять на ходу: со следующего тика симуляция считает по новым. */
  readonly rules: Rules
  /** Кто из игроков сейчас в сети; null — все: локальная игра. Задаёт сервер, см. host.ts. */
  online: ReadonlySet<number> | null
  /** Время симуляции. alpha — доля тика, прошедшая после последнего: ею клиент сглаживает движение. */
  readonly time: Time
  /** Ставит команду игрока player в очередь. Она выполнится в начале следующего тика. */
  send(player: number, command: Command): void
  /** Продвигает симуляцию на seconds реального времени. Возвращает число сделанных тиков. */
  advance(seconds: number): number
  /** События последнего advance, по порядку. Следующий advance начинает список заново. */
  readonly events: SimEvent[]
  save(): SimSave
  destroy(): void
}

/** Границы карты шириной size и высотой height (нет — квадрат) с серединой в начале координат. */
export function boundsOf(size: number, height = size): Bounds {
  const halfX = Math.floor(size / 2)
  const halfY = Math.floor(height / 2)
  return { left: -halfX, top: -halfY, right: size - halfX, bottom: height - halfY }
}

/** Система тика под своим именем: по имени её находят и подменяют, см. SimHooks. */
export type SimSystem = [name: string, system: System]

/** Как встроиться в симуляцию снаружи, не меняя её: можно подставить другой список систем тика. */
export interface SimHooks {
  /** Получает системы тика по порядку и возвращает те, что пойдут в тик: часть можно заменить своими. */
  systems?: (systems: readonly SimSystem[]) => readonly SimSystem[]
}

/** Создаёт симуляцию: новую или, если передано сохранение, продолжает его. */
export function createSim(source: SimOptions | SimSave, hooks: SimHooks = {}): Sim {
  const rules: Rules = { ...DEFAULT_RULES, ...source.rules }
  // Правила в сохранение попадают такими, какие они на момент сохранения.
  const options: SimOptions = { generator: source.generator, size: source.size, ...(source.height && source.height !== source.size && { height: source.height }), rules, ...(source.fog === false && { fog: false }), ...(source.weather && { weather: source.weather }) }
  const bounds = boundsOf(options.size, options.height)

  const world = new World()
  const queue: { player: number; command: Command }[] = []

  /** Первая система тика: выполняет команды, накопившиеся с прошлого тика. */
  const commands: System = () => {
    // Команда, посланная во время выполнения другой, дождётся следующего тика.
    const pending = queue.splice(0)
    let at = 0
    while (at < pending.length) {
      const { player, command } = pending[at]
      if (command.type !== 'move') {
        at++
        apply(sim, player, command)
        continue
      }
      // Приказы идти меняют пути, но не места юнитов. Прочие команды могут менять и то и другое.
      withUnitSpace(sim, () => {
        do {
          const { player, command } = pending[at++]
          apply(sim, player, command)
        } while (pending[at]?.command.type === 'move')
      })
    }
  }

  // Порядок систем — порядок событий внутри тика. Новые системы симуляции добавляются сюда.
  const systems: SimSystem[] = [
    ['commands', commands],
    // До превращений: доехавший MCV начинает разворачиваться в этот же тик.
    ['deployOrders', () => deployOrders(sim)],
    ['convert', () => convert(sim)],
    // До энергии зон: реакторы берут стержни, и горящий уже даёт энергию в этот тик.
    ['burnFuel', () => burnFuel(sim)],
    // До энергии зон: кто из потребителей занят делом, тот просит её всю, см. busy.ts.
    ['markBusy', () => markBusy(sim)],
    // До всех потребителей энергии: накопители решают, сколько отдают зоне в этот тик.
    ['storeEnergy', () => storeEnergy(sim)],
    // Хозяйства зон дальше в тике считаются раз, см. openBooks.
    ['openBooks', () => openBooks(sim)],
    ['produceUnits', (_, time) => produceUnits(sim, time)],
    // После производства и до движения: переработка превращает привезённую руду в готовое, грузовики развезут его.
    ['refine', (_, time) => refine(sim, time)],
    // Цеха собирают изделия из привезённого сырья.
    ['assemble', (_, time) => assemble(sim, time)],
    ['research', (_, time) => research(sim, time)],
    ['triggers', (_, time) => triggers(sim, time)],
    ['scan', (_, time) => scan(sim, time)],
    // До движения: закрывшиеся ворота уже не пропустят.
    ['gates', (_, time) => gates(sim, time)],
    // До движения: едущие к цели напрямую получают пути, сколько успеет поиск за тик.
    ['planPaths', () => withUnitSpace(sim, () => planPaths(sim))],
    ['moveUnits', (_, time) => moveUnits(sim, time)],
    // Турели встают на носители, уже сдвинувшиеся за этот тик.
    ['followCarriers', () => followCarriers(sim)],
    // После движения: работающий строитель поворачивается к стройке, и поворот сглаживается, как у идущих.
    ['construct', () => construct(sim)],
    // До грузовиков: что идёт по трубам, грузовики уже не везут.
    ['pipeFlow', () => pipeFlow(sim)],
    ['haul', () => withUnitSpace(sim, () => haul(sim))],
    // После грузовиков: лучи уже забыли прошлый тик, и что везут грузовики, строители не повезут.
    ['fetchMaterials', () => fetchMaterials(sim)],
    ['trade', () => trade(sim)],
    // Тут же: корабли с подарками союзникам летят по тем же правилам, что рейсы космопорта.
    ['ferry', () => ferry(sim)],
    // До боя: взрыв долетевшей ракеты бьёт в этот же бой.
    ['launchMissiles', () => launchMissiles(sim)],
    // После движения и работ: стреляющий юнит поворачивается к цели, и погибшие в этот тик уже ничего не делают.
    ['fight', () => fight(sim)],
    // После боя: вставшие без цели продолжают патруль или возвращаются на место.
    ['patrol', () => patrol(sim)],
    // После боя: потратившие магазин пополняют его в своей сети, пустые идут за боеприпасами.
    ['supply', () => supply(sim)],
    // После всех дел тика: освободившиеся берут следующий приказ из очереди.
    ['followOrders', () => followOrders(sim)],
    // После работ и боя: кому не досталось ни того, ни другого, — те турели разворачиваются по корпусу.
    ['restTurrets', () => restTurrets(sim)],
    ['recover', () => recover(sim)],
    ['chargeShields', () => chargeShields(sim)],
    ['earn', () => earn(sim)],
    ['traces', () => sim.traces.update()],
    ['vision', () => sim.vision.update()],
    // После обзора: игроки узнают правки карты, которые теперь видят.
    ['updateLandMemory', () => updateLandMemory(sim)],
    // Тоже после обзора: новые месторождения находят, ушедшие забывают те, кто видит их место.
    ['renewDeposits', () => renewDeposits(sim)],
    ['updatePaveMemory', () => updatePaveMemory(sim)],
    ['updateBuildMemory', () => updateBuildMemory(sim)],
    ['closeBooks', () => closeBooks(sim)],
  ]
  const loop = new Loop({
    world,
    tickRate: TICKS_PER_SECOND,
    tick: 'tick' in source ? source.tick : 0,
    update: (hooks.systems?.(systems) ?? systems).map(([, system]) => system),
  })
  /**
   * Карта для сохранения: пока её не правили, отдаётся та же, что в прошлый раз. Она в мегабайтах, а сохранение идёт
   * каждые полминуты — собирать её заново каждый раз значит копить мусор быстрее, чем его убирают.
   */
  let landSaved: { revision: number; bytes: Uint8Array } | null = null
  const savedLand = () => {
    if (landSaved?.revision !== sim.land.revision) landSaved = { revision: sim.land.revision, bytes: saveLand(sim.land) }
    return landSaved.bytes
  }
  const paveMemory = createPaveMemory('paveMemory' in source ? source.paveMemory : undefined)
  const sim: Sim = {
    options,
    bounds,
    world,
    land: 'land' in source ? loadLand(options.generator, source.land) : createLand(options.generator, areaOf(bounds)),
    landMemory: createLandMemory('landMemory' in source ? source.landMemory : undefined),
    deposits: createDeposits('deposits' in source ? source.deposits : undefined),
    occupancy: createOccupancy(world),
    paving: createPaving(world, paveMemory.forVision),
    paveMemory,
    buildMemory: createBuildMemory('buildMemory' in source ? source.buildMemory : undefined),
    vision: createVision(world, bounds, () => loop.time.tick, options.fog !== false),
    traces: createTraces(world, () => loop.time.tick, loop.time.step),
    rules,
    online: null,
    time: loop.time,
    send(player, command) {
      queue.push({ player, command })
    },
    advance(seconds) {
      sim.events.length = 0
      return loop.advance(seconds)
    },
    events: [],
    save: () => ({
      version: SAVE_VERSION,
      ...options,
      tick: loop.time.tick,
      world: world.snapshot(SAVED),
      explored: Object.fromEntries(sim.vision.players().map((player) => [player, sim.vision.map(player)])),
      land: savedLand(),
      ...(sim.landMemory.original.size && { landMemory: saveLandMemory(sim.landMemory) }),
      deposits: saveDeposits(sim.deposits),
      paving: savePaving(sim.paving),
      paveMemory: savePaveMemory(sim.paveMemory),
      buildMemory: saveBuildMemory(sim.buildMemory),
    }),
    destroy() {
      sim.occupancy.destroy()
      sim.paving.destroy()
      world.clear()
    },
  }

  if ('paving' in source && source.paving) loadPaving(sim.paving, source.paving)
  if ('world' in source) {
    world.restore(source.world, SAVED)
    settlePaving(sim)
    materializeAlliances(sim)
    refreshStorage(sim)
    remount(sim)
    adoptLegacyDeposits(sim)
    for (const [player, map] of Object.entries(source.explored ?? {})) sim.vision.explore(Number(player), map)
  }
  return sim
}

/**
 * Готовое покрытие, сохранённое сущностями, — так его хранили до слоя, — уходит в слой, как достроенное, см. settlePave.
 */
function settlePaving(sim: Sim) {
  const done: Entity[] = []
  for (const [entity, pave] of sim.world.query(Pave)) if (pave.done && !pave.remove) done.push(entity)
  for (const entity of done) settlePave(sim, entity)
}

/**
 * Турели, положенные виду, но которых нет: их дали виду позже, чем записано сохранение (так MCV получил пушку
 * на крыше). Юниты и здания с турелями сохраняются вместе с ними, поэтому ставятся только недостающие.
 */
function remount(sim: Sim) {
  const { world } = sim
  const bare: Entity[] = []
  for (const [entity] of world.query(Position)) {
    if (world.has(entity, Carrier) || world.has(entity, Site)) continue
    const unit = world.get(entity, Unit)
    const building = unit ? undefined : world.get(entity, Building)
    const mounts = unit ? unitSpec(unit.type).mounts : building ? buildingSpec(building.type).mounts : undefined
    if (mounts?.length) bare.push(entity)
  }
  for (const entity of bare) mountTurrets(world, entity)
}

/**
 * Склад здания сохраняется целиком, вместе с объёмом и пределами, и старое сохранение принесло бы прежние числа.
 * Зданию, у которого склада в сохранении нет, а виду он положен, склад ставится пустым.
 * После загрузки они берутся из нынешнего описания здания; лишнее сверх нового предела не пропадает, а уходит
 * само, когда его развезут. Стройки не трогаются: их склад — под материалы.
 */
function refreshStorage(sim: Sim) {
  // Склад, который виду дали позже, чем записано сохранение (так он появился у лаборатории): ставится пустым.
  const bare: Entity[] = []
  for (const [entity, building] of sim.world.query(Building)) {
    if (buildingSpec(building.type).inventory && !sim.world.has(entity, Inventory) && !sim.world.has(entity, Site)) bare.push(entity)
  }
  for (const entity of bare) equipStorage(sim.world, entity, buildingSpec(sim.world.get(entity, Building)!.type))
  // Юниту, которому кузов дали позже, чем записано сохранение (так он появился у строителя), — пустой кузов и луч.
  const unequipped: Entity[] = []
  for (const [entity, unit] of sim.world.query(Unit)) if (unitSpec(unit.type).inventory && !sim.world.has(entity, Inventory)) unequipped.push(entity)
  for (const entity of unequipped) equipStorage(sim.world, entity, unitSpec(sim.world.get(entity, Unit)!.type))
  for (const [entity, building, inventory] of sim.world.query(Building, Inventory)) {
    if (sim.world.has(entity, Site)) continue
    const spec = buildingSpec(building.type)
    if (!spec.inventory) continue
    inventory.capacity = spec.inventory
    inventory.accepts = spec.accepts ?? []
    inventory.limits = { ...spec.limits }
    applyLevel(sim.world, entity)
  }
}
