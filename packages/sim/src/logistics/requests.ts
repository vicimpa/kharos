import type { Entity } from '@kharos/engine/ecs'
import { STOCK_CYCLES } from '../data/products'
import { inputsOf, recipeOf } from '../economy/assembly'
import { isStore, buildingSpec, feedOf, isReady, type BuildingSpec } from '../base/buildings'
import { availableIn, flowsOf, spareOf, type Flows } from './flows'
import { isOwn } from '../common'
import { Assembly, Building, Converting, Drop, Inventory, ManualSupply, Off, Owner, Position, Producer, Site, SupplyLine, Trade, Unit, Wanted } from '../components'
import { lineBetween, mineOre, permitsRoute, ships, stationIntakes, type Intake } from './distribution'
import { SALE_EPSILON, centerOf, deliveredTo } from '../economy/inventory'
import { entriesOf, GOODS, isOre, isProduct, WARES, type Amounts, type Good, type Resource, type Ware } from '../economy/resources'
import type { GameView, Sim } from '../state'
import { amountOf, roomFor } from '../economy/storage'
import { researchNeeds } from '../economy/topics'
import { fieldGoods, unitSpec } from '../units/unitTypes'
import { inCircles, networkOf, zonesOf, type Zone } from '../economy/zones'

/**
 * Зональные заявки. Всё, что потребляет груз, само заказывает его у своей зоны строительства: стройка — материалы
 * на здание, производитель — материалы на первый заказ очереди, космопорт — товар по заявке на продажу, переработка
 * — руду из шахт (её берут где угодно: месторождение решает, где шахта, а не зона), цех — сырьё своего рецепта,
 * турель и станция поставки — патроны, машина снабжения — патроны туда, где она стоит, станция запроса — то, что
 * заказал игрок. Свободные грузовики игрока берут самую важную заявку и везут груз из хранилищ, переработки
 * и цехов той же зоны. Когда заявок нет, они развозят готовое по хранилищам. Назначенные шахты отправляют
 * добычу на станцию даже без переработки. Станция сама служит источником руды для следующих получателей.
 * Игроку не нужно указывать каждому грузовику, что и куда везти.
 */

/** Заявка: складу to не хватает amount груза resource. Чем выше priority, тем раньше её везут. */
export interface Request {
  to: Entity
  resource: Good
  amount: number
  priority: number
  zone: Zone
  /** Где искать груз: в своей зоне (готовое) или в своих шахтах где угодно (руда). */
  source: 'zone' | 'mines'
  /** Пункт принимает груз только у назначенных шахт и станций. */
  intake?: Intake
  /** Заявка на продажу: ей хранилища отдают и резерв, см. givenBy. */
  sale: boolean
  /** Дефицит материалов стройки или очереди нужно довезти до последней доли. */
  materials: boolean
}

/**
 * Что важнее везти: стройка, потом руда на переработку и патроны турелям — без них стоит добыча и молчит
 * оборона, — потом сырьё производству юнитов и цехам, потом товар на продажу.
 */
const PRIORITY = { site: 4, refine: 3, ammo: 3, production: 2, trade: 1 } as const

/**
 * Турель заказывает патроны, когда расстреляла столько своего запаса: по одному патрону грузовики не возят,
 * а четверти хватает, чтобы подвоз успел до того, как она замолчит.
 */
export const AMMO_REORDER = 0.25

/** Сколько каждого сырья нынешней темы лаборатория держит про запас: больше она не заказывает. */
const LAB_STOCK = 10
/** Минимальный размер обычной заявки. Материалы для конкретной стройки или заказа везут до последней доли. */
export const MIN_JOB = 0.5
/** Погрешность луча при проверке недостающих материалов. */
export const MATERIAL_EPSILON = 1e-6

/** Для стройки, производства и продажи можно забрать со склада последнюю долю единицы. */
export function minimumLoad(request: Pick<Request, 'materials' | 'sale'>, regular = MIN_JOB) {
  if (request.sale) return SALE_EPSILON
  return request.materials ? MATERIAL_EPSILON : regular
}

/** Станция ли это запроса: она держит заказанное игроком, см. BuildingSpec.requester. */
const isRequester = (sim: GameView, entity: Entity) => {
  const type = sim.world.get(entity, Building)?.type
  return type !== undefined && !!buildingSpec(type).requester
}

// Настройка отсека не отменяет уже назначенные рейсы и не меняет путь машины.
export function setAutoSupply(sim: Sim, player: number, units: Entity[], resource: Good, on: boolean) {
  if (typeof on !== 'boolean') return false
  const { world } = sim
  let changed = false
  for (const id of new Set(units)) {
    const unit = world.get(id, Unit)
    if (!unit || !isOwn(sim, player, id) || !fieldGoods(sim, player, unit.type).some(good => good === resource)) continue
    const manual = world.get(id, ManualSupply)?.goods ?? []
    if (manual.includes(resource) !== on) continue
    const goods = on ? manual.filter(good => good !== resource) : [...manual, resource]
    if (goods.length) world.set(id, ManualSupply, { goods })
    else world.remove(id, ManualSupply)
    changed = true
  }
  return changed
}

/** Сколько этого груза станция запроса держит по заказу игрока; у остальных — ноль. */
const wantedOf = (sim: Sim, entity: Entity, resource: Good) => sim.world.get(entity, Wanted)?.items[resource] ?? 0

/** Между станциями переезжает только избыток. Обычным потребителям станция выдаёт свой запас. */
export function availableFor(sim: Sim, flows: Flows, source: Entity, request: Request) {
  const { to, resource, sale } = request
  if (request.intake && !request.intake.sources.includes(source)) return 0
  if (!permitsRoute(sim, source, to, resource)) return 0
  const offered = availableIn(sim, flows, source, resource, sale)
  if (!sim.world.has(to, Wanted)) return offered
  const line = lineBetween(sim, source, to, resource)
  const limit = line ? line.target - amountOf(sim.world.get(to, Inventory)!, resource) - (flows.incoming.get(to)?.[resource] ?? 0) : Infinity
  const held = Math.max(wantedOf(sim, source, resource), line?.keep ?? 0, flows.targets?.get(source)?.[resource] ?? 0)
  return Math.max(0, Math.min(limit, offered - held))
}

/** Пока машина ехала за излишком, игрок мог увеличить запас станции. */
export function pickupReserve(sim: Sim, source: Entity, to: Entity, resource: Good) {
  const held = Math.max(wantedOf(sim, source, resource), lineBetween(sim, source, to, resource)?.keep ?? 0)
  return held && (sim.world.has(to, Wanted) || isStore(sim, to)) ? held : 0
}

/**
 * Заказ своих готовых станций запроса: сколько груза resource держать; ноль — не заказывать. Заказ всех грузов вместе
 * не больше склада станции. Руду не заказывают. Не станции, стройки и чужое из списка выбрасываются.
 */
export function setWanted(sim: Sim, player: number, buildings: Entity[], resource: Good, amount: number) {
  if (!Number.isFinite(amount) || !WARES.includes(resource as Ware)) return false
  let count = 0
  for (const building of new Set(buildings)) {
    const wanted = sim.world.get(building, Wanted)
    const inventory = sim.world.get(building, Inventory)
    if (!wanted || !inventory || !isReady(sim, player, building)) continue
    let others = 0
    for (const [good, held] of entriesOf(wanted.items)) if (good !== resource) others += held
    const next = Math.max(0, Math.min(inventory.capacity - others, Math.round(amount)))
    if (next > 0) wanted.items[resource] = next
    else delete wanted.items[resource]
    count++
  }
  return count > 0
}

/**
 * Материалы, которых ждёт сущность: стройка — на здание, производитель — на первый заказ очереди, пока тот не начат.
 * undefined — ничего не ждёт.
 */
export function materialsFor(sim: GameView, entity: Entity): Amounts | undefined {
  const { world } = sim
  const site = world.get(entity, Site)
  if (site) {
    if (site.demolish) return undefined
    // При закладке лимиты склада фиксируют смету. В сохранении она может отличаться от нового каталога.
    const limits = world.get(entity, Inventory)?.limits
    return limits && Object.keys(limits).length ? limits : buildingSpec(site.type).materials
  }
  const producer = world.get(entity, Producer)
  const [head] = producer?.queue ?? []
  if (!producer || !head || producer.progress > 0) return undefined
  return unitSpec(head).materials
}

/** Дефицит материалов на складе. При поиске нового рейса вычитают также входящий груз. */
export function missingFor(sim: GameView, entity: Entity, incoming?: Amounts): Amounts {
  const missing: Amounts = {}
  for (const [resource, amount] of entriesOf(materialsFor(sim, entity) ?? {})) {
    const lack = amount - spareOf(sim, entity, resource) - (incoming?.[resource] ?? 0)
    // Крошку меньше погрешности не ждут: стройка её прощает (см. materialShare).
    if (lack > MATERIAL_EPSILON) missing[resource] = lack
  }
  return missing
}

const NOTHING_OFFERED: Good[] = []

/**
 * Что здание отдаёт по заявкам: хранилище и переработка — готовое, шахта — свою руду, цех — всё, кроме сырья
 * своего рецепта: изделия и остатки прежнего рецепта. Пусто — ничего. Сколько груза есть на деле, решает
 * availableIn; шахту это не касается, её руду берут только заявкой.
 */
export function offersOf(sim: GameView, entity: Entity): readonly Good[] {
  // Дроп отдаёт всё, что на нём лежит, станция запроса — всё, что держит.
  if (sim.world.has(entity, Drop) || isRequester(sim, entity)) {
    const inventory = sim.world.get(entity, Inventory)
    return inventory ? GOODS.filter((good) => amountOf(inventory, good) > 1e-9) : NOTHING_OFFERED
  }
  const type = sim.world.get(entity, Building)?.type
  if (type === undefined || sim.world.has(entity, Site)) return NOTHING_OFFERED
  const spec = buildingSpec(type)
  if (spec.stores || spec.refines) return WARES
  // Выключенная заправка отдаёт остаток другим площадкам и производству.
  if (spec.service?.good === 'kerosene' && sim.world.has(entity, Off)) return ['kerosene']
  // Космопорт отдаёт то, что привезла закупка или осталось после продажи, — кроме товара открытой продажи.
  // Не отдаёт и материалы своего производства, которые ждут остальных.
  if (spec.trades) {
    const order = sim.world.get(entity, Trade)
    const materials = materialsFor(sim, entity) ?? {}
    return WARES.filter((ware) => !(order && !order.buy && ware === order.resource) && !materials[ware])
  }
  if (spec.assembles) {
    const inputs = inputsOf(sim, entity)
    return WARES.filter((ware) => !inputs.includes(ware as Resource))
  }
  // Лаборатория отдаёт всё, что не нужно ни нынешней теме, ни головной теме плана, которая ждёт сырья: остатки
  // прежних увозят обратно.
  if (spec.researches) {
    const needs = researchNeeds(sim, sim.world.get(entity, Owner)?.player ?? 0)
    return GOODS.filter((good) => !needs[good])
  }
  if (!spec.extract) return NOTHING_OFFERED
  const ore = mineOre(sim, entity)
  return ore ? [ore] : NOTHING_OFFERED
}

/** Здания, из которых свободный транспорт развозит готовое и остатки в хранилища. */
export const isOutlet = (spec: BuildingSpec) => spec.refines || spec.assembles || spec.trades || spec.researches || spec.requester || spec.service?.good === 'kerosene'

/** До перестройки сети постоянны только роли зданий. Товары и резервы меняются даже за один тик. */
const cargoNodes = new WeakMap<Zone, { sources: Entity[]; stores: Entity[]; outlets: Entity[] }>()

export function cargoIn(sim: GameView, zone: Zone) {
  let nodes = cargoNodes.get(zone)
  if (nodes) return nodes
  nodes = { sources: [], stores: [], outlets: [] }
  for (const entity of zone.buildings) {
    const spec = buildingSpec(sim.world.get(entity, Building)!.type)
    const outlet = isOutlet(spec)
    if (spec.stores) nodes.stores.push(entity)
    if (outlet) nodes.outlets.push(entity)
    if (spec.stores || outlet || spec.extract) nodes.sources.push(entity)
  }
  cargoNodes.set(zone, nodes)
  return nodes
}

/**
 * Кто в сети что отдаёт: возвращённая функция даёт здания сети, отдающие груз, в порядке зданий сети. Трубы, колодцы
 * и электростанции не отдают ничего, а их в сети большой базы тысячи — перебирать их на каждый вопрос дорого. Годится,
 * пока не изменилось, что здания отдают (вид, рецепт, тема исследований, продажа): на один обход системы, не дольше.
 */
export function offerIndex(sim: GameView) {
  const offering = new Map<Zone, Map<Good, Entity[]>>()
  return (zone: Zone, resource: Good): readonly Entity[] => {
    let goods = offering.get(zone)
    if (!goods) {
      offering.set(zone, (goods = new Map()))
      for (const source of cargoIn(sim, zone).sources) {
        for (const good of offersOf(sim, source)) {
          const list = goods.get(good)
          if (list) list.push(source)
          else goods.set(good, [source])
        }
      }
    }
    return goods.get(resource) ?? NOTHING_OFFERING
  }
}
const NOTHING_OFFERING: readonly Entity[] = []

/** Лишнее на станции запроса и сырьё прежнего рецепта вывозят до последней доли. */
export function outletCargo(sim: Sim, flows: Flows, source: Entity, resource: Good, transport: 'truck' | 'pipe') {
  const { world } = sim
  const type = world.get(source, Building)?.type
  const spec = type === undefined ? undefined : buildingSpec(type)
  const ore = spec?.refines
  const drained = ore && amountOf(world.get(source, Inventory)!, ore) <= 1e-9 && !(transport === 'truck' && flows.incoming.get(source)?.[ore])
  const remainder = !!(drained || spec?.service?.good === 'kerosene' || spec?.trades || spec?.researches || spec?.requester || world.has(source, Drop) || (world.has(source, Assembly) && !isProduct(resource)))
  const available = availableIn(sim, flows, source, resource)
  if (!spec?.requester) return { available, remainder }
  // Станция не выталкивает транзитный груз на склад раньше назначенного рейса.
  const line = world.get(source, SupplyLine)
  if (isOre(resource) || (line && ships(line.resource, resource))) return { available: 0, remainder }
  const held = flows.targets?.get(source)?.[resource] ?? wantedOf(sim, source, resource)
  return { available: Math.max(0, available - held), remainder }
}

/** Ближайшая к точке зона: по расстоянию до края её ближайшего круга. */
function nearestZone(zones: readonly Zone[], x: number, y: number): Zone | undefined {
  let best: Zone | undefined
  let bestDistance = Infinity
  for (const zone of zones) {
    for (let i = 0; i < zone.circles.length; i += 3) {
      const distance = Math.hypot(x - zone.circles[i], y - zone.circles[i + 1]) - zone.circles[i + 2]
      if (distance < bestDistance) {
        best = zone
        bestDistance = distance
      }
    }
  }
  return best
}

/** Кандидаты по владельцу на один проход труб или диспетчера. Остатки и резервы читаются при расчёте заявки. */
interface Requesters {
  materials: Entity[]
  refineries: Entity[]
  labs: Entity[]
  workshops: Entity[]
  feeds: Entity[]
  suppliers: Entity[]
  tenders: Entity[]
  stations: Entity[]
  sales: Entity[]
}

export function indexRequests(sim: GameView, players: Iterable<number>) {
  const { world } = sim
  const byPlayer = new Map<number, Requesters>()
  for (const player of players) byPlayer.set(player, {
    materials: [], refineries: [], labs: [], workshops: [], feeds: [], suppliers: [], tenders: [], stations: [], sales: [],
  })
  // Каждый обход сохраняет прежний порядок равнозначных заявок внутри одного владельца.
  world.batch([Owner, Inventory], (entity, owner) => {
    const list = byPlayer.get(owner.player)
    if (list && (world.has(entity, Site) || world.has(entity, Producer))) list.materials.push(entity)
  })
  world.batch([Owner, Inventory, Building], (entity, owner, _, building) => {
    if (buildingSpec(building.type).refines) byPlayer.get(owner.player)?.refineries.push(entity)
  })
  world.batch([Building, Owner], (entity, building, owner) => {
    if (buildingSpec(building.type).researches && world.has(entity, Inventory)) byPlayer.get(owner.player)?.labs.push(entity)
  })
  world.batch([Assembly, Inventory, Owner], (entity, _, __, owner) => {
    byPlayer.get(owner.player)?.workshops.push(entity)
  })
  world.batch([Building, Inventory, Owner], (entity, building, _, owner) => {
    if (feedOf(buildingSpec(building.type))) byPlayer.get(owner.player)?.feeds.push(entity)
  })
  world.batch([Unit, Inventory, Owner, Position], (entity, unit, _, owner) => {
    const spec = unitSpec(unit.type)
    if (spec.supplies) byPlayer.get(owner.player)?.suppliers.push(entity)
    if (spec.fieldService) byPlayer.get(owner.player)?.tenders.push(entity)
  })
  for (const [entity] of world.query(Wanted, Inventory)) {
    const owner = world.get(entity, Owner)
    if (owner) byPlayer.get(owner.player)?.stations.push(entity)
  }
  for (const [entity] of world.query(Trade, Inventory)) {
    const owner = world.get(entity, Owner)
    if (owner) byPlayer.get(owner.player)?.sales.push(entity)
  }
  const intakes = stationIntakes(sim)
  const targets = new Map<Entity, Amounts>()
  for (const [to, goods] of intakes) {
    for (const [good, intake] of goods) if (!isOre(good)) {
      let stock = targets.get(to)
      if (!stock) targets.set(to, stock = {})
      stock[good] = intake.target
    }
  }
  // Предложения могут измениться между трубами и грузовиками. Список самих заказчиков общий.
  return () => {
    const offering = offerIndex(sim)
    return (player: number, flows: Flows) => {
      flows.targets = targets
      const list = byPlayer.get(player)
      return list ? collectRequests(sim, player, flows, list, offering, intakes) : []
    }
  }
}

export type RequestIndex = ReturnType<typeof indexRequests>

/** Заявки зон игрока: что, куда и сколько везти, с учётом того, что уже едет. */
export function requestsOf(sim: GameView, player: number, flows = flowsOf(sim)): Request[] {
  return indexRequests(sim, [player])()(player, flows)
}

function collectRequests(sim: GameView, player: number, flows: Flows, list: Requesters, offering: ReturnType<typeof offerIndex>, intakes: ReturnType<typeof stationIntakes>): Request[] {
  const { world } = sim
  const zones = zonesOf(sim, player)
  const requests: Request[] = []
  /** Зона, которая кормит здание. anywhere — здание кормит и ближайшая зона, если оно ни в какую не входит. */
  const zoneOf = (entity: Entity, anywhere = false) => {
    const network = networkOf(sim, entity)
    if (network) return network
    const { x, y } = centerOf(sim, entity)
    const own = zones.find((zone) => inCircles(zone.circles, x, y))
    return own ?? (anywhere ? nearestZone(zones, x, y) : undefined)
  }
  type Demand = Partial<Pick<Request, 'source' | 'sale' | 'materials' | 'intake'>> & { anywhere?: boolean }
  const need = (to: Entity, resource: Good, amount: number, priority: number, options: Demand = {}) => {
    const { source = 'zone', anywhere = false, sale = false, materials = false } = options
    const left = amount - (flows.incoming.get(to)?.[resource] ?? 0)
    const minimum = minimumLoad({ materials, sale })
    if (materials || sale ? left <= minimum : left < minimum) return
    const zone = zoneOf(to, anywhere)
    if (zone) requests.push({ to, resource, amount: left, priority, zone, source, sale, materials, intake: options.intake })
  }

  // Стройки и производство: материалы, которых нет на месте.
  for (const entity of list.materials) {
    const site = world.has(entity, Site)
    // Выключенному производству материалы не везут, пока не включат.
    if (!site) {
      if (!world.get(entity, Producer)?.queue.length) continue
      if (!isReady(sim, player, entity) || world.has(entity, Converting) || world.has(entity, Off)) continue
    }
    for (const [resource, amount] of entriesOf(missingFor(sim, entity))) need(entity, resource, amount, site ? PRIORITY.site : PRIORITY.production, { materials: true })
  }
  // Переработка: своя руда из своих шахт, в какой бы зоне они ни стояли.
  for (const entity of list.refineries) {
    const inventory = world.get(entity, Inventory)!
    const ore = buildingSpec(world.get(entity, Building)!.type).refines!
    if (!isReady(sim, player, entity) || world.has(entity, Converting) || world.has(entity, Off)) continue
    // Сколько ещё поместится: больше буфера руды завод не просит, пока не переработает привезённое.
    const room = roomFor(inventory, ore)
    if (room > 0) need(entity, ore, room, PRIORITY.refine, { source: 'mines' })
  }
  // Лаборатории: сырьё нынешней темы и головной темы плана, если ведут не её (см. researchNeeds), по LAB_STOCK каждого, но не больше своей доли того, что теме осталось потратить:
  // остаток делится поровну, и работают все. Раньше каждая просила остаток за вычетом чужого — и первая забирала всё.
  // Лишнее у одной увезут обратно, когда тема кончится. Руду — из своих шахт, где бы они ни стояли, как переработке.
  const labs = list.labs.filter(entity => isReady(sim, player, entity) && !world.has(entity, Off))
  if (labs.length) {
    const needs = researchNeeds(sim, player)
    for (const [good, left] of entriesOf(needs)) {
      const share = Math.min(LAB_STOCK, Math.ceil(left / labs.length - 1e-6))
      for (const lab of labs) need(lab, good, share - amountOf(world.get(lab, Inventory)!, good), PRIORITY.production, { source: isOre(good) ? 'mines' : 'zone' })
    }
  }
  // Включённые заводы изделий: сырьё рецепта, сколько его держат про запас.
  for (const entity of list.workshops) {
    const assembly = world.get(entity, Assembly)!
    if (!assembly.on || !isReady(sim, player, entity)) continue
    const inventory = world.get(entity, Inventory)!
    for (const [resource, amount] of recipeOf(assembly.recipe)) {
      need(entity, resource, STOCK_CYCLES * amount - amountOf(inventory, resource), PRIORITY.production)
    }
  }
  // Турели, реакторы и заправки заказывают подвоз, когда израсходована четверть запаса. Оборону ставят и вне зон — её кормит
  // ближайшая зона.
  for (const entity of list.feeds) {
    if (!isReady(sim, player, entity)) continue
    const inventory = world.get(entity, Inventory)!
    const feed = feedOf(buildingSpec(world.get(entity, Building)!.type))!
    if (feed === 'kerosene' && world.has(entity, Off)) continue
    const room = roomFor(inventory, feed)
    if (room >= inventory.capacity * AMMO_REORDER) {
      // Не вытягивать первый бак из очереди производства ради большого запаса на пустой площадке.
      const priority = feed === 'kerosene' ? PRIORITY.production : PRIORITY.ammo
      need(entity, feed, room, priority, { anywhere: true })
    }
  }
  // Машины снабжения: патроны, когда израсходована четверть склада, — грузовики везут их в поле. Стоящая в сети, где
  // патроны есть, грузится из хранилищ сама (см. supply.ts), и грузовик к ней не гонят.
  for (const entity of list.suppliers) {
    const inventory = world.get(entity, Inventory)!
    const position = world.get(entity, Position)!
    const room = roomFor(inventory, 'ammo')
    if (room < inventory.capacity * AMMO_REORDER) continue
    const zone = zones.find((one) => inCircles(one.circles, position.x, position.y))
    if (zone && offering(zone, 'ammo').some((source) => availableIn(sim, flows, source, 'ammo') >= MIN_JOB)) continue
    need(entity, 'ammo', room, PRIORITY.ammo, { anywhere: true })
  }
  // Машина сама запрашивает груз с ближайшей базы. Один полный отсек не мешает другому.
  if (sim.rules.unitAmmo) for (const entity of list.tenders) {
    const inventory = world.get(entity, Inventory)!
    const manual = world.get(entity, ManualSupply)
    for (const good of fieldGoods(sim, player, world.get(entity, Unit)!.type)) {
      if (manual?.goods.includes(good)) continue
      const room = roomFor(inventory, good)
      if (room >= inventory.limits[good]! * AMMO_REORDER) need(entity, good, room, PRIORITY.production, { anywhere: true })
    }
  }
  // Станции запроса: недостающее до заказа игрока.
  for (const entity of list.stations) {
    if (!isReady(sim, player, entity)) continue
    const wanted = world.get(entity, Wanted)!
    const inventory = world.get(entity, Inventory)!
    const assigned = intakes.get(entity)
    for (const [resource, amount] of entriesOf(wanted.items)) {
      if (!assigned?.has(resource)) need(entity, resource, amount - amountOf(inventory, resource), PRIORITY.production)
    }
    if (assigned) for (const [resource, intake] of assigned) {
      need(entity, resource, intake.target - amountOf(inventory, resource), PRIORITY.production, {
        source: isOre(resource) ? 'mines' : 'zone', intake, materials: true,
      })
    }
  }
  // Продажа: товар заявки.
  for (const entity of list.sales) {
    const order = world.get(entity, Trade)!
    if (order.total > 0 || order.buy || !isReady(sim, player, entity) || world.has(entity, Off)) continue
    // Космопорт запрашивает целые партии. Излишек вернётся на склад после продажи.
    const amount = Math.ceil(order.wanted - deliveredTo(sim, entity) - SALE_EPSILON)
    need(entity, order.resource, amount, PRIORITY.trade, { sale: true })
  }
  return requests.sort((a, b) => b.priority - a.priority)
}

/**
 * Годится ли склад, чтобы выгрузить в него груз: своё хранилище с местом, переработка с местом под руду или то,
 * что этот груз заказывало (стройка, производитель, космопорт с заявкой на него).
 */
export function acceptsDelivery(sim: Sim, player: number, to: Entity, resource: Good) {
  const { world } = sim
  const inventory = world.get(to, Inventory)
  if (!inventory || !isOwn(sim, player, to) || roomFor(inventory, resource) <= 1e-9) return false
  if (world.has(to, Site)) return !!materialsFor(sim, to)?.[resource]
  // Машина снабжения принимает груз своих отсеков где угодно: к ней едут в поле.
  const unit = world.get(to, Unit)
  if (unit) return !!unitSpec(unit.type).supplies || fieldGoods(sim, player, unit.type).some(good => good === resource)
  if (!isReady(sim, player, to) || world.has(to, Converting)) return false
  if (isStore(sim, to)) return true
  if (isRequester(sim, to)) return isOre(resource) || amountOf(inventory, resource) < wantedOf(sim, to, resource) - 1e-9
  const order = world.get(to, Trade)
  if (order) return order.total <= 0 && !order.buy && !world.has(to, Off) && order.resource === resource
  if (materialsFor(sim, to)?.[resource]) return true
  // Цех — сырьё своего рецепта.
  if (inputsOf(sim, to).includes(resource as Resource)) return true
  // Свой склад здания: переработка так принимает руду, которой больше негде лежать, турель — патроны, реактор — стержни,
  // лаборатория — сырьё нынешней темы.
  const type = world.get(to, Building)?.type
  if (type === undefined) return false
  const spec = buildingSpec(type)
  // Лаборатория — сырьё своей нынешней темы.
  if (spec.researches && researchNeeds(sim, player)[resource]) return true
  return spec.refines === resource || feedOf(spec) === resource
}
