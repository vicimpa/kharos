import type { CommandInfo } from '@kharos/protocol/chatCommands'
import type { AlertKind, AlertText } from './alerts'
import type { Replica } from '../net/replica'
import { clockOf, exactOf, round, stacksOf, type Stack } from './hudFormat'
import { buildingsHud, gridState, type BuildingHud, type GridState } from './buildingHud'
export type { GridState } from './buildingHud'
import { techOf, type TechState } from './researchHud'
export type { TechState, TopicView } from './researchHud'
export type { Stack } from './hudFormat'
import { knownReserve } from './knownReserve'
import type { Entity } from '@kharos/ecs'
import { textOf } from '@kharos/i18n'
import {
  Building, Converting, Deploys, Fetch, Hauler, Health, Inventory, Owner, Player, Position, Producer, Repair, Site,
  Tactics, Unit,
  BUILDABLE, BUILDINGS, CORE, DEPOSIT_SIZE, DIG_RESEARCH, GOODS, PAVE_RESEARCH, QUEUE_LIMIT, RELIEF_BELOW, RESEARCH_FOR,
  UNITS, UNIT_TYPES,
  allyHeadIn, ammoOf, amountOf, armyOf, awaitsMaterials, buildTicks, buildingSpec, canFight, canHaul, canPack,
  canSendDeploy, canSupply, creditsOf, depositNear, economyOf, entriesOf, freeCredits, giftable, gridOf, gridsOf,
  hasResearch, idlePowerOf, isCarryTarget, isDefeated, isDeployBlocked, isEmpty, isOwn, isPacked, isPipe, isUnlocked,
  loadOf, magazineOf, materialsFor, missingRequirements, missingResearch, networkOf, overLimit, overloadOf, powerOf,
  producibleBy, protectionLeft, rewardsOf, spareOf, stanceOf, stockOf, stockOfZone, unitSpec, unreachable, zoneEconomies,
  type Amounts, type BuildingType, type Command, type DepositKind, type Economy, type Good, type Sim, type Stance,
  type Topic, type UnitType,
} from '@kharos/sim-ts'
import { currentStep, stepTarget, stepsDone, type StepTarget } from './firstSteps'
import { paveStrokeOf, placementOf } from './placing'
import type { PaveTool, Scene } from './scene'

/**
 * Режим наведения и что о нём сказать игроку: placing — какое здание закладывается; paving — что тянется мышью
 * и почём, как у construction.paving; routing — сколько остановок набрано; serving — сколько зданий отмечено.
 */
export type ModeState =
  | { kind: 'placing'; building: BuildingType; allowed: boolean }
  | { kind: 'paving'; tool: PaveTool; cost: number; tiles: number; short: number }
  | { kind: 'routing'; stops: number }
  | { kind: 'serving'; count: number }
  /** Ручной приказ грузовикам: откуда взять — или куда отвезти amount груза resource. */
  | { kind: 'carrySource' }
  | { kind: 'carryTarget'; resource: Good; amount: number }
  | { kind: 'deploying'; allowed: boolean }
  | { kind: 'patrolling' | 'aiming' }
  | null

/**
 * Чем заняты выбранные грузовики — одной строкой в панели: kind — режим работы (у всех один, иначе mixed); buildings —
 * о каких зданиях речь, по порядку (остановки маршрута, кого обслуживают, откуда и куда везут); resource и left — что
 * и сколько ещё везут по ручному приказу.
 */
export interface TruckJob {
  kind: 'auto' | 'carry' | 'route' | 'serve' | 'mine' | 'supply' | 'pickup' | 'mixed'
  buildings: BuildingType[]
  resource: Good | null
  left: number
}

/** Данные, которые показывает интерфейс игрока в текущем кадре. */
export interface HudState extends BuildingHud {
  credits: number
  /** Уведомления, от старых к новым: at — когда, по нему строка узнаётся между опросами. */
  alerts: { kind: AlertKind; text: AlertText; x: number; y: number; at: number }[]
  /**
   * Месторождение под указателем мыши на карте: что в нём, сколько осталось и где указатель на экране,
   * чтобы подсказка встала рядом. null — указатель не над месторождением.
   */
  hover: { kind: DepositKind; left: number | null; x: number; y: number } | null
  zoneHover?: { type: BuildingType; grid: GridState; stock: Stack[]; capacity: number; x: number; y: number }
  powerAlert?: GridState
  /** Своя труба или колодец под указателем: сколько зданий в его сети и что у неё в запасе. */
  pipeHover: { buildings: number; stock: Stack[]; capacity: number; x: number; y: number } | null
  /** Награды, которые игрок уже получил, по порядку. */
  rewards: string[]
  /** Время суток в мире, «чч:мм», и идёт ли непогода. */
  clock: string
  storm: boolean
  /** Кто ещё на сервере: ники, свой ли, подключён ли. Пусто в локальной игре. */
  /**
   * relation — что между игроком и нами: союз, он предложил союз или мы ему, см. allies.ts. credits — счёт союзника
   * (свой и союзнический хост шлёт целиком), base — где его главное здание: туда ведёт клик по панели союзников.
   * player — номер игрока: по нему команда ferry называет получателя подарка. head — глава его союза: он сам, если
   * он глава, иначе его глава, и -1, если игрок ни с кем. По head кнопки союза понимают, кто вправе исключать;
   * чужих, не союзников, клиент не видит и считает одиночками — отказ скажет хост, см. host.ts.
   */
  players: { player: number; name: string; own: boolean; online: boolean; safe: boolean; relation: 'ally' | 'allyAsked' | 'allyOffered' | null; credits: number; base: { x: number; y: number } | null; head: number }[]
  /** Сколько осталось своей защиты новичка, «м:сс» десятками секунд; пусто — её нет. */
  protection: string
  /** Чат сетевой игры: сообщения и когда пришли (мс, performance.now); null — игра локальная, чата нет. */
  chat: { name: string; own: boolean; text: string; at: number; system: boolean; whisper?: string }[] | null
  /** Команды чата для дополнения и администратор ли игрок; в локальной игре команд нет. */
  commands: readonly CommandInfo[]
  admin: boolean
  /** Игрок в редакторе живого мира, см. /editor: поверх игры — панель редактора. */
  editor: boolean
  /** Игрок набирает маршрут или список обслуживания: Enter сейчас завершает его, а не открывает чат. */
  picking: boolean
  /**
   * Окно приказа выбранным грузовикам по зданию (правый щелчок): building — по чему; take — что оттуда можно взять
   * и сколько; unload — что из кузовов туда поместится; mine — можно привязать к шахте; supply — зданию нужен груз,
   * его можно обеспечивать; capacity — сколько вмещают кузова вместе. null — окна нет.
   */
  truckMenu: {
    building: number
    type: BuildingType | null
    take: Stack[]
    unload: Stack[]
    mine: boolean
    supply: boolean
    capacity: number
  } | null
  /** Режим, в котором щелчок по карте значит не выбор, а действие: его показывает полоса над полем. null — обычный. */
  mode: ModeState
  /** Первые шаги новичка: пройден ли каждый, см. firstSteps.ts. null — в редакторе, там их нет. */
  steps: boolean[] | null
  /** Где делать текущий шаг: туда ведёт кнопка «Показать», см. stepTarget. null — показать нечего. */
  stepTarget: StepTarget | null
  /** Пришёл ли мир от хоста: до этого наград ноль не потому, что их нет, а потому, что мира ещё нет. */
  loaded: boolean
  /** Игрок проиграл: у него не осталось ни зданий, ни MCV. */
  defeated: boolean
  /** Доход в кредитах в секунду. */
  income: number
  /** К выбранному своему зданию не подъехать его грузовикам, см. Unreachable. */
  unreachable: boolean
  /** Сколько среди выбранных своих грузовиков запертых: им не выехать, см. Hauler.trapped. */
  trapped: number
  /** Выбрано своё главное здание, и идёт подмога: кредитов меньше порога, доход выше обычного, см. RELIEF_BELOW. */
  relief: boolean
  /** Выбранные юниты по видам. */
  units: { type: UnitType; count: number }[]
  /**
   * Непустые группы игрока по цифрам, по порядку клавиш 1–9 и 0: сколько в группе живых своих, кого больше всех (вид
   * юнита, а без юнитов — здания) и выбрана ли она сейчас целиком. Панель групп рисует ячейки и для пустых цифр.
   */
  groups: { digit: string; count: number; unit: UnitType | null; building: BuildingType | null; selected: boolean }[]
  /** Выбрано что-то своё: его можно положить в ячейку панели групп. */
  groupable: boolean
  /**
   * Свои юниты среди выбранных, которых можно отдать союзнику или уничтожить: их номера — для команд gift и scuttle,
   * см. gift.ts и defeat.ts. null — таких нет: выбран не свой юнит, турель на носителе или обречённый.
   */
  gift: number[] | null
  /** Бой: сколько среди выбранных юнитов вооружённых и средняя прочность выбранных юнитов от 0 до 1. */
  /**
   * Выбранные юниты: сколько вооружённых, средняя прочность. ammo — средняя доля магазина у своих с магазином (null —
   * таких нет), empty — сколько из них расстреляли его, см. supply.ts.
   */
  army: { armed: number; health: number; ammo: number | null; empty: number } | null
  /**
   * Тактика выбранных бойцов: кому слать стойку и патруль; stance — общая стойка или null, если у них разные;
   * patrolling — сколько из них в патруле; picking — игрок выбирает точку патруля.
   */
  tactics: { units: number[]; stance: Stance | null; patrolling: number; picking: boolean } | null
  /** Запас игрока во всех хранилищах; null — хранить негде. */
  stock: { items: Stack[]; capacity: number } | null
  /**
   * Отсеки выбранных своих машин снабжения, вместе: что в каждом и сколько помещается. Отсек — груз, который склад
   * машины принимает; пока это только патроны. radius — на сколько тайлов машина раздаёт.
   */
  supplies: { bays: { resource: Good; have: number; capacity: number }[]; radius: number } | null
  /**
   * Материалы, которых ждёт выбранная стройка или первый заказ выбранного производителя: сколько нужно и сколько
   * уже на месте. waiting — работа стоит, пока их не привезут.
   */
  materials: { items: { resource: Good; have: number; need: number }[]; waiting: boolean } | null
  /** Груз выбранных грузовиков вместе; bound — сколько из них привязано к шахте, busy — сколько заняты работой. */
  cargo: { items: Stack[]; capacity: number; bound: number; busy: number } | null
  /**
   * Груз выбранных строителей вместе, если хоть один что-то везёт или едет за материалом (см. fetching.ts): going —
   * сколько едут за ним, toSite — везут на стройку, toStore — везут остаток в хранилище.
   */
  carry: { items: Stack[]; capacity: number; going: number; toSite: number; toStore: number } | null
  /**
   * Выбранные грузовики (не харвестеры): кому слать маршрут и фильтр. routed — сколько из них ездят по маршруту,
   * filter — фильтр первого из них. Выбор остановок на карте показан в mode.
   */
  haul: { units: number[]; routed: number; served: number; filter: Good[]; carrying: boolean; job: TruckJob } | null
  /** Дерево технологий игрока для окна исследований, см. TechState. */
  tech: TechState
  /** Что можно построить, если среди выбранного есть строитель. */
  construction: {
    /** Здание, для которого сейчас выбирается место. */
    placing: BuildingType | null
    /** Покрытие, которое сейчас кладут или снимают, и во что обойдётся протянутое мышью. */
    paving: { tool: PaveTool; cost: number; tiles: number; short: number } | null
    /** power — как здание изменит баланс энергии: больше нуля — даст, меньше — попросит; materials — что привезти на стройку. */
    options: { building: BuildingType; cost: number; affordable: boolean; power: number; idle: number; materials: Stack[] }[]
    /** Какие инструменты покрытия, землеройных работ и логистики открыты исследованиями; мост — дорога по болоту, отдельно. */
    tools: ('foundation' | 'road' | 'bridge' | 'peak' | 'cliff' | 'pipe' | 'well')[]
  } | null
  /** Превращение выбранного: MCV разворачивается (deploy), главное здание сворачивается (pack). */
  conversion: {
    kind: 'deploy' | 'pack'
    command: Command
    /** Можно ли начать прямо сейчас. */
    possible: boolean
    /** Доля от 0 до 1, если превращение уже идёт; иначе null. */
    progress: number | null
    /** MCV готов развернуться, но под будущим зданием стоят юниты. */
    blocked: boolean
    /** Игрок выбирает место, где развернуть этот MCV. */
    choosing: boolean
    /** MCV едет к выбранному месту, чтобы там развернуться. */
    traveling: boolean
    /** Команда отмены, если идущее превращение можно отменить. */
    cancel: Command | null
  } | null
  /**
   * Производство, если среди выбранного один производитель — MCV или готовое здание, выпускающее юнитов, — или
   * несколько зданий одного вида. producer — кому идёт заказ: наименее занятому; busiest — самый занятый: его очередь
   * видна и отменяется; count — сколько их.
   */
  production: {
    producer: number
    busiest: number
    count: number
    queue: UnitType[]
    /** Готовность первого заказа, от 0 до 1. */
    progress: number
    /** Готовый заказ остаётся в очереди действующего здания, пока рядом нет места для выпуска. */
    exitBlocked: boolean
    full: boolean
    /** Здание, а не MCV: ему можно поставить точку сбора. rally — она, если поставлена. */
    building: boolean
    rally: boolean
    /** missing — каких зданий не хватает для заказа, research — какого исследования; capped — не влезает в лимит армии. */
    options: { unit: UnitType; cost: number; affordable: boolean; materials: Stack[]; missing: BuildingType[]; research: Topic | null; capped: boolean }[]
    /** Лимит армии: сколько занято юнитами и заказами и сколько всего; null — лимита нет. */
    army: { used: number; limit: number } | null
  } | null
}

/** Месторождение под указателем мыши, см. HudState.hover. */
function hoverOf(scene: Scene): HudState['hover'] {
  const { camera, sim } = scene
  const tile = camera.pointerTile
  if (!tile || !camera.pointer) return null
  // Месторождение занимает DEPOSIT_SIZE × DEPOSIT_SIZE тайлов: подходит то, что накрывает тайл под указателем.
  const spot = depositNear(sim, tile.x + 0.5, tile.y + 0.5, DEPOSIT_SIZE)
  const covers = spot && tile.x >= spot.x && tile.x < spot.x + DEPOSIT_SIZE && tile.y >= spot.y && tile.y < spot.y + DEPOSIT_SIZE
  if (!spot || !covers) return null
  // В тумане — остаток, каким его видели в последний раз: чужую добычу сквозь туман не видно.
  const left = knownReserve(sim, scene.player, spot)
  return { kind: spot.kind, left: left === null ? null : Math.floor(left), x: camera.pointer.x, y: camera.pointer.y }
}

/** У своего склада, станции или главного здания видны энергия и запас его зоны. */
function zoneHoverOf(scene: Scene, economies: readonly Economy[]): HudState['zoneHover'] {
  const { camera, sim, player } = scene
  const tile = camera.pointerTile
  if (!tile || !camera.pointer) return
  const entity = sim.occupancy.at(tile.x, tile.y)
  if (entity === undefined || !isOwn(sim, player, entity) || sim.world.has(entity, Site)) return
  const type = sim.world.get(entity, Building)?.type
  if (!type) return
  const spec = buildingSpec(type)
  if (!spec.stores && !(spec.power && spec.power > 0) && type !== CORE) return
  const zone = gridOf(sim, entity)
  if (!zone) return
  const economy = economies[gridsOf(sim, player).indexOf(zone)]
  if (!economy) return
  const { items, capacity } = stockOfZone(sim, zone)
  return { type, grid: gridState(economy), stock: stacksOf(items), capacity, ...camera.pointer }
}

/** Своя труба или колодец под указателем мыши, см. HudState.pipeHover. */
function pipeHoverOf(scene: Scene): HudState['pipeHover'] {
  const { camera, sim } = scene
  const tile = camera.pointerTile
  if (!tile || !camera.pointer) return null
  const entity = sim.occupancy.at(tile.x, tile.y)
  if (entity === undefined || sim.world.get(entity, Owner)?.player !== scene.player) return null
  const type = sim.world.get(entity, Building)?.type
  if (type === undefined || !isPipe(type)) return null
  const network = networkOf(sim, entity)
  if (!network) return null
  const buildings = network.buildings.filter((member) => !isPipe(sim.world.get(member, Building)!.type)).length
  const { items, capacity } = stockOfZone(sim, network)
  return { buildings, stock: stacksOf(items), capacity, x: camera.pointer.x, y: camera.pointer.y }
}

/** Остаток защиты новичка для интерфейса: вверх до десятка секунд, чтобы он не перерисовывался каждый тик. */
function protectionOf({ sim, player }: Scene) {
  const seconds = Math.ceil((protectionLeft(sim, player) * sim.time.step) / 10) * 10
  return seconds > 0 ? clockOf(seconds) : ''
}

/** Собирает состояние интерфейса из симуляции и выделения. */
/** Цифры групп в порядке клавиш. */
export const GROUP_DIGITS = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '0'] as const

/** Группы игрока для панели: живые свои в каждой и кого в ней больше всех. */
function groupsOf(scene: Scene): HudState['groups'] {
  const { sim, player, selection } = scene
  const { world } = sim
  const groups: HudState['groups'] = []
  for (const digit of GROUP_DIGITS) {
    const members = (scene.groups.get(digit) ?? []).filter((entity) => isOwn(sim, player, entity) && (world.has(entity, Unit) || world.has(entity, Building) || world.has(entity, Site)))
    if (!members.length) continue
    const units = new Map<UnitType, number>()
    const buildings = new Map<BuildingType, number>()
    for (const entity of members) {
      const unit = world.get(entity, Unit)?.type
      const building = world.get(entity, Building)?.type ?? world.get(entity, Site)?.type
      if (unit) units.set(unit, (units.get(unit) ?? 0) + 1)
      else if (building) buildings.set(building, (buildings.get(building) ?? 0) + 1)
    }
    const most = <T,>(counts: Map<T, number>) => [...counts].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null
    groups.push({
      digit,
      count: members.length,
      unit: most(units),
      building: units.size ? null : most(buildings),
      selected: members.length === selection.size && members.every((entity) => selection.has(entity)),
    })
  }
  return groups
}

export function readHud(scene: Scene): HudState {
  const { sim, player, selection } = scene
  const { world } = sim
  const credits = creditsOf(sim, player)
  const steps = 'editor' in sim && (sim as Replica).editor ? null : stepsDone(sim, player)
  const step = steps && currentStep(steps)

  const counts = new Map<UnitType, number>()
  let supplies: HudState['supplies'] = null
  let lastOrder: { entity: Entity; wanted: Amounts } | undefined
  let cargo: HudState['cargo'] = null
  let carry: HudState['carry'] = null
  const truckGoods: Amounts = {}
  const builderGoods: Amounts = {}
  let haul: HudState['haul'] = null
  let tactics: HudState['tactics'] = null
  let blocked = false
  let walled = 0
  const zones = zoneEconomies(sim, player)
  const producers: Entity[] = []
  let armed = 0
  let unitHealth = 0
  let unitCount = 0
  let magazines = 0
  let filled = 0
  let empty = 0
  let groupable = false
  let allOwned = true
  for (const entity of selection) {
    const own = isOwn(sim, player, entity)
    groupable ||= own
    allOwned &&= own
    const wanted = own && materialsFor(sim, entity)
    if (wanted) lastOrder = { entity, wanted }
    if (own && unreachable(sim, entity)) blocked = true
    // MCV — тоже: заказывать в нём нельзя, но разворот и очередь главного здания, что едет в нём, — его.
    if (producibleBy(sim, entity).length || isPacked(sim, entity)) producers.push(entity)
    const unit = world.get(entity, Unit)
    if (!unit) continue
    counts.set(unit.type, (counts.get(unit.type) ?? 0) + 1)
    unitHealth += world.get(entity, Health)?.value ?? 1
    unitCount++
    const capacity = magazineOf(unit.type)
    if (capacity && sim.rules.unitAmmo && own) {
      magazines++
      filled += Math.min(1, ammoOf(sim, entity) / capacity)
      if (isEmpty(sim, entity)) empty++
    }
    if (canFight(sim, entity)) {
      armed++
      const stance = stanceOf(sim, entity)
      tactics ??= { units: [], stance, patrolling: 0, picking: scene.targeting?.type === 'patrol' }
      tactics.units.push(entity)
      if (tactics.stance !== stance) tactics.stance = null
      if (world.get(entity, Tactics)?.patrol.length) tactics.patrolling++
    }
    const hauler = world.get(entity, Hauler)
    const inventory = world.get(entity, Inventory)
    const serves = unitSpec(unit.type).supplies
    if (serves && inventory && own) {
      supplies ??= { bays: inventory.accepts.map((resource) => ({ resource, have: 0, capacity: 0 })), radius: serves.radius }
      for (const bay of supplies.bays) {
        bay.have += amountOf(inventory, bay.resource)
        bay.capacity += inventory.capacity
      }
    }
    if (hauler && inventory) {
      cargo ??= { items: [], capacity: 0, bound: 0, busy: 0 }
      addGoods(truckGoods, inventory.items)
      cargo.capacity += inventory.capacity
      if (hauler.mine >= 0) cargo.bound++
      else if (hauler.from >= 0 || hauler.to >= 0 || hauler.route.length || hauler.serve.length) cargo.busy++
      const job = jobOf(sim, hauler)
      haul ??= { units: [], routed: 0, served: 0, filter: [...hauler.filter], carrying: scene.targeting?.type === 'carry', job }
      if (haul.job.kind !== job.kind) haul.job = { kind: 'mixed', buildings: [], resource: null, left: 0 }
      else if (job.kind === 'carry' && haul.units.length) haul.job.left += job.left
      haul.units.push(entity)
      if (hauler.route.length) haul.routed++
      if (hauler.trapped && own) walled++
      if (hauler.serve.length) haul.served++
    }
    if (!hauler && inventory && own && world.has(entity, Repair)) {
      const fetch = world.get(entity, Fetch)
      if (!fetch && loadOf(inventory) <= 1e-6) continue
      carry ??= { items: [], capacity: 0, going: 0, toSite: 0, toStore: 0 }
      addGoods(builderGoods, inventory.items)
      carry.capacity += inventory.capacity
      if (fetch && !fetch.full) carry.going++
      else if (fetch && world.has(fetch.to as Entity, Site)) carry.toSite++
      else if (fetch) carry.toStore++
    }
  }

  if (cargo) cargo.items = stacksOf(truckGoods)
  if (carry) carry.items = stacksOf(builderGoods)
  if (supplies) for (const bay of supplies.bays) bay.have = Math.floor(bay.have)
  const powerAlert = zones.find((zone) => zone.produced < zone.demand || overloadOf(zone) > 0)
  const stock = stockOf(sim, player)
  const {
    power, grid, battery, health, shield, repair, starved, coreless: idle, building, deposit, stored, reserve, request,
    refinery, assembly, switchable, buildings: buildingCount, mixed, ammo, rods, trade, site, demolish, level, research, silo, interceptor,
  } = buildingsHud({
    sim, player, selection, zones, stock: stock.items, credits, aimedSilo: scene.targeting?.type === 'aim' ? scene.targeting.silo : undefined,
  })
  // Главные здания всех игроков — одним обходом: по ним панель союзников ведёт камеру. В локальной игре игроков нет.
  const bases = 'players' in sim ? coreBasesOf(sim) : new Map<number, { x: number; y: number }>()
  // Кого из выбранных можно отдать союзнику: по ним меню юнитов и показывает кнопку подарка.
  const gift = giftable(sim, player, [...selection])
  // Протянутое мышью покрытие — и для полосы режима, и для кнопок строителя.
  const paving = pavingOf(scene)
  return {
    credits,
    hover: hoverOf(scene),
    zoneHover: zoneHoverOf(scene, zones),
    powerAlert: powerAlert && gridState(powerAlert),
    pipeHover: pipeHoverOf(scene),
    rewards: [...rewardsOf(sim, player)],
    loaded: sim.time.tick > 0,
    defeated: sim.time.tick > 0 && isDefeated(sim, player),
    // Минуты — десятками: интерфейс перерисовывается, только когда состояние изменилось.
    clock: `${String(Math.floor(scene.weather.hour)).padStart(2, '0')}:${Math.floor((scene.weather.hour % 1) * 6)}0`,
    storm: scene.weather.precipitation > 0.05,
    alerts: (scene.alerts?.current() ?? []).map(({ kind, text, x, y, at }) => ({ kind, text, x, y, at })),
    // Список игроков есть только у копии мира с сервера.
    chat: 'say' in sim ? (sim as Replica).chat.map(({ player, name, text, at, system, whisper }) => ({ name, own: player === scene.player, text: textOf(text), at, system: !!system, whisper })) : null,
    commands: 'commands' in sim ? (sim as Replica).commands : [],
    admin: 'admin' in sim && (sim as Replica).admin,
    editor: 'editor' in sim && (sim as Replica).editor,
    picking: scene.targeting?.type === 'route' || scene.targeting?.type === 'serve',
    truckMenu: truckMenuOf(scene),
    mode: modeOf(scene, paving),
    steps,
    stepTarget: (step && stepTarget(sim, player, step.key)) ?? null,
    players: 'players' in sim
      ? (sim as Replica).players.map(({ player, name, online, safe }) => ({
          player,
          name,
          own: player === scene.player,
          online,
          safe: !!safe,
          relation: relationWith(sim, scene.player, player),
          credits: creditsOf(sim, player),
          base: bases.get(player) ?? null,
          head: allyHeadIn(sim.world, player),
        }))
      : [],
    protection: protectionOf(scene),
    income: round(zones.reduce((sum, zone) => sum + zone.income, 0)),
    power,
    grid,
    battery,
    health,
    shield,
    repair,
    starved,
    coreless: idle,
    relief: building === CORE && buildingCount === 1 && site === null && credits < RELIEF_BELOW && allOwned,
    unreachable: blocked,
    trapped: walled,
    units: UNIT_TYPES.filter((type) => counts.has(type)).map((type) => ({ type, count: counts.get(type)! })),
    groups: groupsOf(scene),
    groupable,
    gift: gift.length ? gift : null,
    army: unitCount ? { armed, health: round(unitHealth / unitCount), ammo: magazines ? round(filled / magazines) : null, empty } : null,
    building,
    deposit,
    stock: stock.capacity ? { items: stacksOf(stock.items), capacity: stock.capacity } : null,
    stored,
    reserve,
    request,
    refinery,
    assembly,
    switchable,
    buildings: buildingCount,
    mixed,
    ammo,
    supplies,
    rods,
    materials: lastOrder ? orderMaterials(sim, lastOrder.entity, lastOrder.wanted) : null,
    trade,
    cargo,
    carry,
    haul,
    tactics,
    site,
    demolish,
    level,
    research,
    tech: techOf(sim, player),
    silo,
    interceptor,
    construction: counts.has('builder') ? constructionOf(scene, zones, paving) : null,
    ...productionOf(scene, producers, credits),
  }
}

function orderMaterials(sim: Sim, entity: Entity, wanted: Amounts): NonNullable<HudState['materials']> {
  let short = false
  const items = entriesOf(wanted).map(([resource, need]) => {
    const amount = spareOf(sim, entity, resource)
    short ||= amount < need - 1e-9
    return { resource, need, have: Math.floor(Math.min(need, amount)) }
  })
  return { items, waiting: sim.world.has(entity, Site) ? awaitsMaterials(sim, entity) : short }
}

function constructionOf(scene: Scene, zones: readonly Economy[], paving: ReturnType<typeof pavingOf>): HudState['construction'] {
  const { sim, player } = scene
  const free = freeCredits(sim, player)
  // До выбора места показываем энергию для первой зоны строительства.
  const economy = zones[0] ?? economyOf(sim, player)
  return {
    placing: scene.targeting?.type === 'place' ? scene.targeting.building : null,
    paving,
    tools: ([['foundation', PAVE_RESEARCH.foundation], ['road', PAVE_RESEARCH.road], ['bridge', PAVE_RESEARCH.bridge], ['peak', DIG_RESEARCH], ['cliff', DIG_RESEARCH], ['pipe', RESEARCH_FOR.pipe], ['well', RESEARCH_FOR.well]] as const)
      .filter(([, topic]) => hasResearch(sim, player, topic))
      .map(([tool]) => tool),
    options: BUILDABLE.filter((type) => isUnlocked(sim, player, type)).map((type) => ({
      building: type,
      cost: BUILDINGS[type].cost,
      affordable: free >= BUILDINGS[type].cost,
      power: powerOf(type, economy),
      idle: idlePowerOf(type, economy),
      materials: exactOf(buildingSpec(type).materials ?? {}),
    })),
  }
}

/** У однотипных производителей новый заказ идёт в кратчайшую очередь, а на панели видна самая длинная. */
function productionOf({ sim, player, targeting }: Scene, producers: Entity[], credits: number): Pick<HudState, 'conversion' | 'production'> {
  const { world } = sim
  let entity = producers[0]
  if (entity === undefined) return { conversion: null, production: null }
  const type = world.get(entity, Building)?.type
  let busiest = entity
  let shortest = world.get(entity, Producer)!
  let longest = shortest
  for (let i = 1; i < producers.length; i++) {
    const other = producers[i]
    if (!type || world.get(other, Building)?.type !== type) return { conversion: null, production: null }
    const producer = world.get(other, Producer)!
    if (producer.queue.length < shortest.queue.length) {
      shortest = producer
      entity = other
    }
    if (producer.queue.length > longest.queue.length) {
      longest = producer
      busiest = other
    }
  }
  const converting = world.get(entity, Converting)
  const isUnit = world.has(entity, Unit)
  const conversion: HudState['conversion'] = producers.length === 1 && (isUnit || type === CORE) ? {
    kind: isUnit ? 'deploy' : 'pack',
    command: isUnit ? { type: 'deploy', unit: entity } : { type: 'pack', building: entity },
    possible: isUnit ? canSendDeploy(sim, player, entity) : canPack(sim, player, entity),
    progress: converting ? round(1 - converting.left / converting.total) : null,
    blocked: isDeployBlocked(sim, entity),
    choosing: targeting?.type === 'deploy' && targeting.unit === entity,
    traveling: !converting && world.has(entity, Deploys),
    cancel: isUnit && (converting || world.has(entity, Deploys)) ? { type: 'cancelDeploy', unit: entity } : null,
  } : null
  const [first] = longest.queue
  const needed = first ? buildTicks(first, sim.time.step) : 0
  const production: HudState['production'] = {
    producer: entity,
    busiest,
    count: producers.length,
    queue: [...longest.queue],
    progress: first ? round(Math.min(1, longest.progress / needed)) : 0,
    exitBlocked: !!first && longest.progress >= needed && world.has(busiest, Building) && !world.has(busiest, Converting) && !world.has(busiest, Site),
    full: shortest.queue.length >= QUEUE_LIMIT,
    building: !isUnit,
    rally: longest.rally.length > 0,
    options: producibleBy(sim, entity).map((unit) => ({
      unit,
      cost: UNITS[unit].cost,
      affordable: credits >= UNITS[unit].cost,
      materials: exactOf(unitSpec(unit).materials ?? {}),
      missing: missingRequirements(sim, player, unit),
      research: missingResearch(sim, player, unit) ?? null,
      capped: overLimit(sim, player, unit),
    })),
    army: sim.rules.armyLimit > 0 ? { used: armyOf(sim, player), limit: sim.rules.armyLimit } : null,
  }
  return { conversion, production }
}

/** Доли груза складываются до перевода в целые единицы для панели. */
function addGoods(total: Amounts, items: Amounts) {
  for (const [good, amount] of entriesOf(items)) total[good] = (total[good] ?? 0) + amount
}

/** Чем занят грузовик, см. TruckJob. */
function jobOf(sim: Sim, hauler: ReturnType<typeof readHauler>): TruckJob {
  const typeOf = (entity: number) => sim.world.get(entity as Entity, Building)?.type ?? sim.world.get(entity as Entity, Site)?.type
  const named = (entities: readonly number[]) => entities.map(typeOf).filter((type): type is BuildingType => type !== undefined)
  const job = (kind: TruckJob['kind'], buildings: readonly number[] = [], resource: Good | null = null, left = 0): TruckJob => ({ kind, buildings: named(buildings), resource, left })
  if (hauler.order) return job('carry', hauler.order.from >= 0 ? [hauler.order.from, hauler.order.to] : [hauler.order.to], hauler.order.resource, Math.ceil(hauler.order.left - 1e-6))
  if (hauler.route.length) return job('route', hauler.route)
  if (hauler.serve.length) return job('serve', hauler.serve)
  if (hauler.mine >= 0) return job('mine', [hauler.mine])
  if (hauler.supply >= 0) return job('supply', [hauler.supply])
  if (hauler.pickup >= 0) return job('pickup')
  return job('auto')
}
const readHauler = (sim: Sim, entity: Entity) => sim.world.get(entity, Hauler)!

/** Окно приказа выбранным грузовикам, см. HudState.truckMenu. */
function truckMenuOf(scene: Scene): HudState['truckMenu'] {
  const { sim, player } = scene
  const building = scene.truckMenu
  if (building === null || !sim.world.alive(building)) return null
  const { world } = sim
  const trucks = [...scene.selection].filter((entity) => world.has(entity, Hauler) && isOwn(sim, player, entity))
  const inventory = world.get(building, Inventory)
  if (!trucks.length || !inventory) return null
  const take: Amounts = {}
  for (const good of GOODS) {
    const amount = Math.floor(spareOf(sim, building, good) + 1e-9)
    if (amount >= 1) take[good] = amount
  }
  const unload: Amounts = {}
  let capacity = 0
  for (const truck of trucks) {
    const cargo = world.get(truck, Inventory)
    if (!cargo) continue
    capacity += cargo.capacity
    for (const good of GOODS) {
      const amount = amountOf(cargo, good)
      if (amount > 1e-9 && isCarryTarget(sim, player, building, good)) unload[good] = (unload[good] ?? 0) + amount
    }
  }
  return {
    building,
    type: world.get(building, Building)?.type ?? world.get(building, Site)?.type ?? null,
    take: stacksOf(take),
    unload: stacksOf(unload),
    mine: canHaul(sim, player, building),
    supply: canSupply(sim, player, building),
    capacity,
  }
}

/** Подсказка к незавершённому приказу. */
function modeOf(scene: Scene, paving: NonNullable<HudState['construction']>['paving']): ModeState {
  const { targeting } = scene
  if (!targeting) return null
  switch (targeting.type) {
    case 'carry':
      return targeting.pick === 'source' ? { kind: 'carrySource' } : { kind: 'carryTarget', resource: targeting.pick.resource, amount: targeting.pick.amount }
    case 'aim': return { kind: 'aiming' }
    case 'deploy': return { kind: 'deploying', allowed: placementOf(scene)?.allowed ?? false }
    case 'patrol': return { kind: 'patrolling' }
    case 'route': return { kind: 'routing', stops: targeting.buildings.length }
    case 'serve': return { kind: 'serving', count: targeting.buildings.length }
    case 'pave': return paving && { kind: 'paving', ...paving }
    case 'place': return { kind: 'placing', building: targeting.building, allowed: placementOf(scene)?.allowed ?? false }
  }
}

/** Укладка покрытия, которую игрок тянет мышью: инструмент, цена и сколько тайлов ляжет. */
function pavingOf(scene: Scene): NonNullable<HudState['construction']>['paving'] {
  if (scene.targeting?.type !== 'pave') return null
  const stroke = paveStrokeOf(scene)
  return { tool: scene.targeting.tool, cost: stroke?.cost ?? 0, tiles: stroke ? stroke.allowed.filter(Boolean).length : 0, short: stroke ? stroke.short.filter(Boolean).length : 0 }
}

/** Главные здания всех игроков: центр здания, туда ведёт клик по панели союзников. Все одним обходом зданий. */
function coreBasesOf(sim: Sim) {
  const bases = new Map<number, { x: number; y: number }>()
  const { width, height } = BUILDINGS[CORE]
  for (const [, position, building, owner] of sim.world.query(Position, Building, Owner)) {
    if (building.type === CORE && !bases.has(owner.player)) bases.set(owner.player, { x: position.x + width / 2, y: position.y + height / 2 })
  }
  return bases
}

/** Что между игроком other и нами — для списка игроков. */
function relationWith(sim: Sim, player: number, other: number) {
  for (const [, info] of sim.world.query(Player)) {
    if (info.id !== player) continue
    return info.allies.includes(other) ? 'ally' as const : info.asked.includes(other) ? 'allyAsked' as const : info.offered.includes(other) ? 'allyOffered' as const : null
  }
  return null
}
