import type { Entity } from '@kharos/engine/ecs'
import { type GameView, isOwn } from '@kharos/sim'
import {
  BUILDINGS, type BuildingSpec, type BuildingType, type LevelGain, MAX_LEVEL, type UpgradeLack, buildingSpec,
  canDemolish, isSiteBlocked, isSwitchable, isUpgradable, levelFactor, levelGain, levelTopic, prepaidOf,
  refundOf, repairCostOf, siteTicks, sitesShortOfCredits, upgradePlan, upgradeTicks,
} from '@kharos/sim/base'
import { type InterceptorLack, type WarheadLack, interceptorLack, launchLeft, warheadLack } from '@kharos/sim/combat'
import {
  Accumulator, Assembly, AutoSale, Building, Health, Interceptor, Inventory, Off, Position, Research, Shield, Silo, Site,
  Trade, Transfer, Upgrade, Wanted,
} from '@kharos/sim/components'
import {
  type Amounts, type Economy, type ExchangeLack, type Good, type LabLack, type Ore, PRODUCT_SPECS, type Product, REFINE_RATE,
  RESOURCES, RESOURCE_SPECS, type Resource, SELL_SECONDS, type Topic, amountOf, buyPrice, buyResearch, coreless, currentTopic,
  cycleSeconds, deliveredTo, entriesOf, exchangeLack, flightTicks, gridOf, gridsOf, hasResearch, hasRoom, isBurning, isOrbital, loadOf, networkOf,
  overloadOf, powerStates, productStock, progressOf, roomFor, saleLimit, saleStockOf, stockOfZone,
} from '@kharos/sim/economy'
import { flowsOf, stationGoods } from '@kharos/sim/logistics'
import { type DepositKind, depositAt, reserveLeft } from '@kharos/sim/terrain'
import { clockOf, exactOf, resourceStacksOf, round, stacksOf, type Stack } from './format'

/**
 * Энергия сети: сколько вырабатывается (вместе с отданным накопителями, stored), сколько просят сейчас (demand) и
 * сколько попросили бы все потребители в работе (peak); overload — станции перегружены и изнашиваются.
 */
export interface GridState {
  produced: number
  demand: number
  peak: number
  stored: number
  overload: boolean
}

/** Выработка повреждённых станций дробная: до десятых и вниз, а спрос — вверх, чтобы нехватка не выглядела как «20 из 20». */
export const gridState = (economy: Economy): GridState => ({
  produced: Math.floor(economy.produced * 10) / 10,
  demand: Math.ceil(economy.demand * 10) / 10,
  peak: Math.ceil(economy.peak * 10) / 10,
  stored: Math.round(economy.stored * 100) / 100,
  overload: overloadOf(economy) > 0,
})

/** Панели выбранных зданий и площадок. Порядок выделения определяет первое и последнее здание каждого вида. */
export interface BuildingHud {
  /**
   * Энергия зоны строительства, в которой стоит выбранная электростанция: сколько вырабатывается и сколько
   * просят потребители. У каждой зоны она своя, поэтому общего счётчика нет.
   */
  power: GridState | null
  /** Сколько космопортов в энергосети выделенной биржи и на скольких задано правило. */
  exchange: { ports: number; configured: number } | null
  /**
   * Энергия на верхней полосе: энергосеть первого выбранного своего здания, а без такого — сеть главного здания.
   * null — сетей у игрока нет: ни одного готового здания.
   */
  grid: GridState | null
  /** Выбранный накопитель: заряд, ёмкость и сколько энергии он сейчас отдаёт (больше нуля) или копит (меньше). */
  battery: { charge: number; capacity: number; flow: number } | null
  /** Прочность выбранного здания от 0 до 1, если оно повреждено, и сколько кредитов стоит его дочинить. */
  health: number | null
  repair: number
  /**
   * Щит выбранного генератора: запас и ёмкость в единицах прочности; down — через сколько секунд поднимется
   * пробитый купол, ноль — купол держится или растёт.
   */
  shield: { charge: number; capacity: number; down: number } | null
  /** Выбранному зданию не хватает энергии, и оно работает медленнее. */
  starved: boolean
  /** Выбранное доходное здание стоит в зоне без главного здания и денег не приносит. */
  coreless: boolean
  /** Выбранное здание, если выбрано оно. */
  building: BuildingType | null
  /** Месторождение под выбранной шахтой: что в нём и сколько осталось. */
  deposit: { kind: DepositKind; left: number } | null
  /** Склад выбранного здания: что в нём, сколько помещается всего; store — это хранилище. */
  stored: { items: Stack[]; capacity: number; store: boolean; buffer: boolean; slots: { resource: Good; amount: number; of: number }[] | null } | null
  /** Переработка: какую руду она принимает и сколько в секунду. */
  refinery: { ore: Ore; intake: number } | null
  /**
   * Выбранные свои готовые здания — потребители энергии, кроме заводов изделий: их можно выключить. on — включено хоть одно. */
  switchable: { buildings: number[]; on: boolean } | null
  /** Сколько выбрано зданий и площадок; mixed — они разных видов. */
  buildings: number
  mixed: boolean
  /** Завод изделий: сырьё, выпуск, время, готовность сборки и запас изделия в зоне. */
  assembly: {
    plant: number
    recipe: Product
    on: boolean
    progress: number
    have: number
    /** Готовому некуда лечь: хранилища полны, цех стоит. */
    full: boolean
    inputs: Stack[]
    yield: number
    seconds: number
  } | null
  /** Боеприпасы выбранной турели: сколько есть и сколько помещается. */
  ammo: { have: number; capacity: number } | null
  /** Стержни выбранного своего реактора: сколько на складе, сколько помещается и горит ли стержень сейчас. */
  rods: { have: number; capacity: number; burning: boolean } | null
  /**
   * Продажа, если выбран свой готовый космопорт. offers — что лежит во всех хранилищах игрока и почём; here — сколько
   * из этого в сети самого космопорта: остальное к нему везут грузовики.
   * order — открытая заявка: что и сколько продаётся, сколько уже привезли; flight — готовность полёта от 0 до 1,
   * null — груз ещё собирают.
   */
  trade: {
    port: number
    flightSeconds: number
    /** До открытия биржи в меню космопорта есть только ручные сделки. */
    autoSale: {
      lack: Exclude<ExchangeLack, 'exchangeResearch'> | null
      rule: { resource: Resource; keep: number } | null
    } | null
    off?: boolean
    offers: { resource: Resource; available: number; here: number; price: number }[]
    /** Закупка с орбиты: почём каждый ресурс и сколько единиц влезет в склад космопорта. */
    purchases: { resource: Resource; price: number; room: number }[]
    /** buy — это закупка: деньги уже отданы, корабль летит с грузом. */
    order: { resource: Resource; wanted: number; delivered: number; price: number; flight: number | null; buy: boolean } | null
    /**
     * Корабль с подарком союзнику в пути: кому (to — номер игрока), что везёт и как далеко улетел (flight — от 0
     * до 1). Груз и деньги выгружаются при посадке: с этого мига их тут уже нет.
     */
    transfer: { to: number; credits: number; goods: Stack[]; flight: number } | null
  } | null
  /**
   * Резерв выбранных своих хранилищ: кому слать, сколько не выдаётся у первого из них и сколько они вмещают
   * (наименьшее из всех).
   */
  reserve: { buildings: number[]; amount: number; capacity: number } | null
  /**
   * Заказ выбранных своих станций запроса: кому слать, заказ первой из них и сколько заказанного у неё есть, сколько
   * они вмещают (наименьшее из всех).
   */
  request: { buildings: number[]; wanted: Amounts; have: Amounts; incoming: Stack[]; goods: Good[]; capacity: number } | null
  /** Стройка, если выбранное здание ещё не достроено. */
  site: {
    entity: number
    /** Строитель уже начал работу: до этого площадка только размечена. */
    started: boolean
    /** На ещё не начатой площадке стоят юниты: пока не уйдут, стройка не начнётся. */
    blocked: boolean
    /** Готовность от 0 до 1. */
    progress: number
    /** Здание разбирают: готовность идёт к нулю. */
    demolish: boolean
    /** Разбирают отменённую стройку: этот разбор не отменить. */
    undo: boolean
    /** Стройка платится по ходу, а у игрока нет кредитов: она стоит. */
    broke: boolean
  } | null
  /** Разбор выбранных своих готовых зданий, которые можно разобрать. refund — сколько кредитов вернётся за все, с оплаченными заказами. */
  demolish: { buildings: number[]; refund: number } | null
  /**
   * Уровень выбранных своих зданий, которые улучшают: level, gain и factor — уровень первого из них, что он поднимает
   * и во сколько раз. next — заказ следующего уровня: кому слать, сколько это стоит за всех и чего не хватает;
   * raising — улучшения в работе: чьи и готовность первого от 0 до 1.
   */
  level: {
    level: number
    max: number
    gain: LevelGain
    factor: number
    next: { buildings: Entity[]; level: number; factor: number; cost: number; materials: Stack[]; lack: UpgradeLack | null } | null
    raising: { buildings: number[]; progress: number } | null
  } | null
  /**
   * Выбранные свои готовые лаборатории: сколько их, их суммарная скорость (доля полной скорости одной лаборатории),
   * почему первая из стоящих стоит (lack), и тема плана с готовностью от 0 до 1.
   */
  research: { labs: number; speed: number; lack: LabLack | null; topic: Topic | null; progress: number } | null
  /**
   * Ракетная шахта: выбранная своя готовая. stage — что с боеголовкой: нет, собирается (progress от 0 до 1), готова,
   * в пуске (launch — секунд до старта). cost, materials и time — цена и срок сборки, lack — что мешает её начать.
   * aiming — игрок наводит её на цель.
   */
  silo: {
    entity: number
    stage: 'empty' | 'assembling' | 'ready' | 'launching'
    progress: number
    launch: number
    cost: number
    materials: Stack[]
    time: string
    lack: WarheadLack | null
    aiming: boolean
  } | null
  /**
   * Перехватчик: выбранный свой готовый. missiles из capacity — сколько ракет готово; assembling — следующая собирается
   * (progress от 0 до 1). cost, materials и time — цена и срок сборки, radius — круг защиты; lack — почему он, неполный,
   * не собирает следующую.
   */
  interceptor: {
    missiles: number
    capacity: number
    assembling: boolean
    progress: number
    cost: number
    materials: Stack[]
    time: string
    radius: number
    lack: InterceptorLack | null
  } | null
}

interface BuildingSelection {
  sim: GameView
  player: number
  selection: ReadonlySet<Entity>
  zones: readonly Economy[]
  stock: Amounts
  aimedSilo?: Entity
}

/** Читает выделение в порядке игрока. Сводки всех сетей и строек нужны лишь однажды за опрос. */
export function buildingsHud({ sim, player, selection, zones, stock, aimedSilo }: BuildingSelection): BuildingHud {
  const { world } = sim
  const panels: BuildingHud = {
    building: null, buildings: 0, mixed: false, grid: null, power: null, battery: null, health: null, repair: 0,
    shield: null, starved: false, coreless: false, deposit: null, stored: null, reserve: null, request: null,
    refinery: null, assembly: null, switchable: null, ammo: null, rods: null, trade: null, exchange: null, site: null,
    demolish: null, level: null, research: null, silo: null, interceptor: null,
  }
  let gridIndex = -1
  let port: Entity | undefined
  let plant: Entity | undefined
  let store: { inventory: ReturnType<typeof Inventory.create>; spec: BuildingSpec } | undefined
  const grids = gridsOf(sim, player)
  let states: ReturnType<typeof powerStates> | undefined
  let detached: ReturnType<typeof coreless> | undefined
  let lastSite: Entity | undefined
  for (const entity of selection) {
    const built = world.get(entity, Building)
    const work = world.get(entity, Site)
    const kind = built?.type ?? work?.type
    if (!kind) continue
    const spec = buildingSpec(kind)
    const own = isOwn(sim, player, entity)
    panels.mixed ||= panels.building !== null && panels.building !== kind
    panels.building = kind
    panels.buildings++
    const showsPower = (spec.power ?? 0) > 0 || !!spec.battery || !!spec.exchange
    if (own && (gridIndex < 0 || showsPower)) {
      const network = gridOf(sim, entity)
      if (network) {
        const index = grids.indexOf(network)
        if (gridIndex < 0) gridIndex = index
        if (showsPower && index >= 0) panels.power = gridState(zones[index])
        if (spec.exchange && selection.size === 1 && !work && hasResearch(sim, player, spec.research)) {
          const ports = network.buildings.filter(id => buildingSpec(world.get(id, Building)!.type).trades)
          panels.exchange = { ports: ports.length, configured: ports.filter(id => world.has(id, AutoSale)).length }
        }
      }
    }
    if (spec.extract) {
      const position = world.get(entity, Position)!
      const spot = depositAt(sim, position.x, position.y)
      if (spot) panels.deposit = { kind: spot.kind, left: Math.floor(reserveLeft(sim, position.x, position.y)) }
    }
    if (spec.battery) {
      const cell = world.get(entity, Accumulator)
      if (cell) panels.battery = { charge: Math.floor(cell.charge), capacity: spec.battery.capacity, flow: round(cell.flow) }
    }
    const hp = built && world.get(entity, Health)
    // У строящегося прочность — та же доля построенного, что и полоса стройки: вторая полоса её только повторяла бы.
    if (hp && hp.value < hp.max && (!work || (work.demolish && !work.undo))) {
      panels.health = round(hp.value / hp.max)
      panels.repair = repairCostOf(BUILDINGS[kind].cost, hp.value, sim.rules.repairCost, hp.max)
    }
    const domeSpec = spec.shield
    const dome = built && domeSpec && world.get(entity, Shield)
    if (dome && domeSpec) {
      panels.shield = { charge: Math.floor(dome.charge), capacity: domeSpec.capacity, down: Math.max(0, Math.ceil((dome.down - sim.time.tick) * sim.time.step)) }
    }
    if (built) {
      states ??= powerStates(sim)
      detached ??= coreless(sim)
      panels.starved ||= states.get(entity) === 'starved'
      panels.coreless ||= detached.has(entity)
    }
    if (work) lastSite = entity
    if (built && canDemolish(sim, player, entity)) {
      panels.demolish ??= { buildings: [], refund: 0 }
      panels.demolish.buildings.push(entity)
      panels.demolish.refund += refundOf(built.type, built.level) + prepaidOf(sim, entity)
    }
    if (!built || work) continue
    const inventory = world.get(entity, Inventory)
    // У турели на складе только патроны: их показывает своя строка.
    // Буфер производителя — не склад: показываем его, только пока там лежат материалы заказа.
    if (inventory && !spec.ammo && (spec.inventory || loadOf(inventory) > 0)) store = { inventory, spec }
    if (spec.refines) panels.refinery = { ore: spec.refines, intake: REFINE_RATE * levelFactor(built.level) }
    if (spec.ammo && inventory) panels.ammo = { have: Math.floor(amountOf(inventory, 'ammo')), capacity: inventory.capacity }
    if (!own) continue
    if (inventory && spec.stores) {
      panels.reserve ??= { buildings: [], amount: inventory.reserve, capacity: inventory.capacity }
      panels.reserve.buildings.push(entity)
      panels.reserve.capacity = Math.min(panels.reserve.capacity, inventory.capacity)
    }
    const order = world.get(entity, Wanted)
    if (inventory && order) {
      if (!panels.request) {
        const have: Amounts = {}
        for (const [good] of entriesOf(order.items)) have[good] = Math.floor(amountOf(inventory, good))
        const incoming = stacksOf(flowsOf(sim).incoming.get(entity) ?? {})
        panels.request = { buildings: [], wanted: { ...order.items }, have, incoming, goods: stationGoods(sim, player, entity), capacity: inventory.capacity }
      }
      panels.request.buildings.push(entity)
      panels.request.capacity = Math.min(panels.request.capacity, inventory.capacity)
    }
    addUpgrade(sim, player, entity, built, panels)
    if (spec.researches) {
      const running = world.get(entity, Research)
      if (!panels.research) {
        const topic = currentTopic(sim, player) ?? null
        panels.research = { labs: 0, speed: 0, lack: null, topic, progress: topic ? round(progressOf(sim, player, topic)) : 0 }
      }
      panels.research.labs++
      panels.research.speed = round(panels.research.speed + (running?.speed ?? 0))
      if (running?.lack && !panels.research.lack) panels.research.lack = running.lack as LabLack
    }
    if (spec.warhead) panels.silo ??= siloAt(sim, player, entity, spec.warhead, aimedSilo)
    if (spec.intercept) panels.interceptor ??= interceptorAt(sim, entity, spec.intercept)
    if (spec.burns && inventory) {
      panels.rods = { have: Math.floor(amountOf(inventory, spec.burns.good)), capacity: inventory.capacity, burning: isBurning(sim, entity) }
    }
    if (world.has(entity, Assembly)) plant = entity
    else if (isSwitchable(built.type)) {
      panels.switchable ??= { buildings: [], on: false }
      panels.switchable.buildings.push(entity)
      panels.switchable.on ||= !world.has(entity, Off)
    }
    if (spec.trades) port = entity
  }
  if (lastSite !== undefined) {
    const work = world.get(lastSite, Site)!
    const progress = round(Math.min(1, work.progress / siteTicks(work.type, sim.time.step)))
    panels.site = { entity: lastSite, started: world.has(lastSite, Building), blocked: isSiteBlocked(sim, lastSite), progress, demolish: work.demolish, undo: work.undo, broke: sitesShortOfCredits(sim, player).has(lastSite) }
  }
  if (panels.level?.next) {
    const { cost, materials, lack } = upgradePlan(sim, player, panels.level.next.buildings)
    panels.level.next.cost = cost
    panels.level.next.materials = exactOf(materials)
    panels.level.next.lack = lack ?? null
  }
  // Сети идут с главным зданием первыми, см. allGrids: без выбора на полосе — она.
  const shown = zones[Math.max(0, gridIndex)]
  panels.grid = shown ? gridState(shown) : null
  if (port !== undefined) panels.trade = tradeAt(sim, player, port, stock)
  if (plant !== undefined) panels.assembly = assemblyAt(sim, plant)
  if (store) panels.stored = storedAt(store.inventory, store.spec)
  return panels
}

function addUpgrade(sim: GameView, player: number, entity: Entity, built: ReturnType<typeof Building.create>, panels: BuildingHud) {
  const gain = levelGain(built.type)
  if (!gain) return
  if (!panels.level) {
    let max = 1
    while (max < MAX_LEVEL && hasResearch(sim, player, levelTopic(max))) max++
    if (max === 1) return
    panels.level = { level: built.level, max, gain, factor: levelFactor(built.level), next: null, raising: null }
  }
  const { level } = panels
  const upgrade = sim.world.get(entity, Upgrade)
  if (upgrade) {
    level.raising ??= { buildings: [], progress: round(Math.min(1, upgrade.progress / upgradeTicks(built.type, built.level, sim.time.step, upgrade.scale))) }
    level.raising.buildings.push(entity)
  } else if (built.level < level.max && isUpgradable(sim, player, entity)) {
    level.next ??= { buildings: [], level: built.level + 1, factor: levelFactor(built.level + 1), cost: 0, materials: [], lack: null }
    level.next.buildings.push(entity)
  }
}

function siloAt(sim: GameView, player: number, entity: Entity, warhead: NonNullable<BuildingSpec['warhead']>, aimed?: Entity): BuildingHud['silo'] {
  const state = sim.world.get(entity, Silo)
  if (!state) return null
  const left = launchLeft(sim, entity)
  return {
    entity,
    stage: left !== undefined ? 'launching' : state.ready ? 'ready' : state.ticks > 0 ? 'assembling' : 'empty',
    progress: state.ticks > 0 ? round(Math.min(1, state.progress / state.ticks)) : 0,
    launch: left === undefined ? 0 : Math.ceil(left * sim.time.step),
    cost: warhead.cost,
    materials: exactOf(warhead.materials),
    time: clockOf(warhead.seconds),
    lack: warheadLack(sim, player, entity) ?? null,
    aiming: entity === aimed,
  }
}

function interceptorAt(sim: GameView, entity: Entity, guard: NonNullable<BuildingSpec['intercept']>): BuildingHud['interceptor'] {
  const charge = sim.world.get(entity, Interceptor)
  if (!charge) return null
  return {
    missiles: charge.missiles,
    capacity: guard.capacity,
    assembling: charge.ticks > 0,
    progress: charge.ticks > 0 ? round(Math.min(1, charge.progress / charge.ticks)) : 0,
    cost: guard.cost,
    materials: exactOf(guard.materials),
    time: clockOf(guard.seconds),
    radius: guard.radius,
    lack: interceptorLack(sim, entity) ?? null,
  }
}

function assemblyAt(sim: GameView, entity: Entity): BuildingHud['assembly'] {
  const assembling = sim.world.get(entity, Assembly)!
  const recipe = PRODUCT_SPECS[assembling.recipe]
  const seconds = cycleSeconds(assembling.recipe)
  return {
    plant: entity,
    recipe: assembling.recipe,
    on: assembling.on,
    progress: round(Math.min(1, assembling.progress / seconds)),
    have: Math.floor(productStock(sim, entity)),
    full: !hasRoom(sim, entity),
    inputs: exactOf(recipe.recipe),
    yield: recipe.yield,
    seconds,
  }
}

function storedAt(inventory: ReturnType<typeof Inventory.create>, spec: BuildingSpec): NonNullable<BuildingHud['stored']> {
  // У переработок и цехов у каждого груза своё место: показываем, сколько в каждом из скольких.
  const slots = inventory.accepts.length && inventory.accepts.every((good) => inventory.limits[good] !== undefined)
    ? inventory.accepts.map((good) => ({ resource: good, amount: Math.floor(amountOf(inventory, good)), of: inventory.limits[good]! }))
    : null
  return { items: stacksOf(inventory.items), capacity: inventory.capacity, store: !!spec.stores, buffer: !spec.inventory, slots }
}

function tradeAt(sim: GameView, player: number, entity: Entity, items: Amounts): BuildingHud['trade'] {
  const { world } = sim
  const zone = networkOf(sim, entity)
  const order = world.get(entity, Trade)
  const available = saleStockOf(sim, player, items)
  for (const resource of RESOURCES) available[resource] = saleLimit(sim, entity, resource, available)
  const near = zone ? stockOfZone(sim, zone).items : {}
  const ferry = world.get(entity, Transfer)
  const lack = exchangeLack(sim, entity)
  const inventory = world.get(entity, Inventory)!
  return {
    port: entity,
    flightSeconds: round(flightTicks(sim, entity, SELL_SECONDS) * sim.time.step),
    autoSale: lack === 'exchangeResearch' ? null : { lack, rule: world.get(entity, AutoSale) ?? null },
    off: world.has(entity, Off),
    offers: resourceStacksOf(available).map(({ resource, amount }) => ({
      resource, available: amount, here: Math.min(amount, Math.floor(near[resource] ?? 0)), price: RESOURCE_SPECS[resource].price,
    })),
    purchases: RESOURCES.filter(resource => isOrbital(resource) && !buyResearch(sim, player, resource)).map((resource) => ({
      resource,
      price: buyPrice(resource),
      room: Math.floor(roomFor(inventory, resource)),
    })),
    order: order
      ? {
          resource: order.resource,
          wanted: Math.round(order.wanted),
          delivered: Math.floor(deliveredTo(sim, entity)),
          price: order.buy ? buyPrice(order.resource) : RESOURCE_SPECS[order.resource].price,
          flight: order.total ? round(1 - order.left / order.total) : null,
          buy: order.buy,
        }
      : null,
    transfer: ferry
      ? {
          to: ferry.to,
          credits: Math.floor(ferry.credits),
          goods: stacksOf(ferry.goods),
          flight: ferry.total ? round(Math.min(1, 1 - ferry.left / ferry.total)) : 1,
        }
      : null,
  }
}
