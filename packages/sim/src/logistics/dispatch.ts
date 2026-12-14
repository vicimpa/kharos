import { canServe } from './routes'
import { servicing } from '../units/unitTypes'
import type { Entity } from '@kharos/engine/ecs'
import { UNDERGROUND_REACH, buildingSpec, isReady, isStore } from '../base/buildings'
import { addCargo, emptyFlows, flowsOf, spaceFor, type Flows } from './flows'
import { availableFor, cargoIn, minimumLoad, indexRequests, isOutlet, offerIndex, offersOf, outletCargo, type Request, type RequestIndex } from './requests'
import { NONE } from '../common'
import { Landing, Airlift, Boarding, Building, Collection, SupplyLine, Converting, Drop, Hauler, Inventory, Off, Owner, Path, Position, Unit, Unreachable, Wanted } from '../components'
import { lineBetween, ships } from './distribution'
import { unreachable, walledIn } from './haulers'
import { centerDistance, centerOf } from '../economy/inventory'
import { isOre, type Good, type Ore } from '../economy/resources'
import type { Sim } from '../state'
import { loadOf } from '../economy/storage'
import { allZones, inCircles, networkOf, zonesOf, type Zone } from '../economy/zones'
import { inPathWindow } from '../units/path'

export { flowsOf, incomingTo, spaceFor, spareOf } from './flows'
export { AMMO_REORDER, materialsFor, missingFor, requestsOf } from './requests'
export { unreachable } from './haulers'

/** Сколько тайлов пути перевешивает одна ступень важности: ближняя мелкая заявка не обгоняет важную дальнюю. */
const PRIORITY_WEIGHT = 1000
/** Каждый парк получает работу раз в десять тиков с фазой по номеру игрока. */
const DISPATCH_TICKS = 10
/** Один общий проход на группу игроков, чтобы не пересобирать заявки на каждом тике. */
const DISPATCH_STRIDE = 2
/** В малой партии один проход дешевле и сохраняет общий порядок назначения. */
const STAGGER_PLAYERS = 10
/**
 * Сколько добытого должно накопиться, чтобы за ним поехал грузовик и увёз в хранилище: PUSH_MIN единиц
 * или половина того, что шахта вмещает, — что меньше.
 */
const PUSH_MIN = 10
const PUSH_SHARE = 0.5

/** Диспетчер бронирует груз и место по выбранному рейсу одновременно. */
interface Job {
  from: Entity
  to: Entity
  resource: Good
  amount: number
  score: number
}

/**
 * Своё хранилище, куда грузовик отвезёт груз: самое пустое по этому грузу с учётом едущего туда, из равных — ближайшее.
 * Так запас расходится по всем хранилищам, а не копится в ближайшем, пока соседние стоят пустыми. NONE — места нет нигде.
 */
function storeFor(sim: Sim, truck: Entity, resource: Good, except: Entity, flows: Flows): Entity {
  const player = sim.world.get(truck, Owner)?.player ?? 0
  let best = NONE as Entity
  let bestFill = Infinity
  let bestDistance = Infinity
  for (const [entity, inventory] of sim.world.query(Inventory, Building)) {
    if (entity === except || !isStore(sim, entity) || !isReady(sim, player, entity) || sim.world.has(entity, Converting) || unreachable(sim, entity)) continue
    const space = spaceFor(sim, truck, entity, resource, flows)
    if (space <= 1e-9) continue
    const holds = Math.min(inventory.limits[resource] ?? inventory.capacity, inventory.capacity)
    // Доля занятого с учётом едущего — до десятых: почти равные хранилища считаются равными, и решает близость.
    const fill = Math.round((1 - space / holds) * 10)
    const far = centerDistance(sim, truck, entity)
    if (fill < bestFill || (fill === bestFill && far < bestDistance)) {
      best = entity
      bestFill = fill
      bestDistance = far
    }
  }
  return best
}

/** Ближайшая к грузовику своя переработка этой руды, куда она поместится с учётом едущего туда, не из сети skip; NONE — такой нет. */
export function refineryFor(sim: Sim, truck: Entity, ore: Ore, except: Entity = NONE as Entity, skip?: Zone, flows = flowsOf(sim, truck)): Entity {
  const player = sim.world.get(truck, Owner)?.player ?? 0
  let best = NONE as Entity
  let bestDistance = Infinity
  for (const [entity, , building] of sim.world.query(Inventory, Building)) {
    if (entity === except || buildingSpec(building.type).refines !== ore || !isReady(sim, player, entity) || sim.world.has(entity, Converting) || sim.world.has(entity, Off)) continue
    if (spaceFor(sim, truck, entity, ore, flows) <= 1e-9) continue
    if ((skip && networkOf(sim, entity) === skip) || unreachable(sim, entity)) continue
    const far = centerDistance(sim, truck, entity)
    if (far < bestDistance) {
      best = entity
      bestDistance = far
    }
  }
  return best
}

/** Куда везти груз без заявки: готовое — в ближайшее хранилище, руду — на ближайшую переработку. */
export const deliveryFor = (sim: Sim, truck: Entity, resource: Good, except: Entity = NONE as Entity, flows = flowsOf(sim, truck)): Entity =>
  isOre(resource) ? refineryFor(sim, truck, resource, except, undefined, flows) : storeFor(sim, truck, resource, except, flows)

/** Дропы, лежащие в зоне: груз с них берут так же, как со складов зоны. */
function dropsIn(sim: Sim, player: number, zone: Zone): Entity[] {
  const found: Entity[] = []
  for (const [entity, , , position] of sim.world.query(Drop, Inventory, Position)) {
    if (inCircles(zone.circles, position.x + 0.5, position.y + 0.5) && sim.vision.seesEntity(player, entity)) found.push(entity)
  }
  return found
}

interface Fleet {
  trucks: Entity[]
  outlets: Entity[]
  mines: Entity[]
}

/** Группирует свободные грузовики и их поставщиков в порядке обхода мира. */
function idleFleets(sim: Sim, staggered: boolean) {
  const { world } = sim
  const fleets = new Map<number, Fleet>()
  const phase = sim.time.tick % DISPATCH_TICKS
  world.batch([Hauler, Owner, Unit], (truck, hauler, owner) => {
    if (staggered && (Math.max(0, owner.player - 1) * DISPATCH_STRIDE) % DISPATCH_TICKS !== phase) return
    if (servicing(sim, truck) || world.has(truck, Landing) || world.has(truck, Airlift) || world.has(truck, Boarding)) return
    if (hauler.route.length || hauler.order || hauler.mine !== NONE || hauler.pickup !== NONE || hauler.salvage || hauler.from !== NONE || hauler.to !== NONE) return
    const cargo = world.get(truck, Inventory)
    if ((cargo && loadOf(cargo) > 1e-9) || world.has(truck, Path) || world.has(truck, Converting)) return
    if (hauler.trapped && (hauler.trapped = walledIn(sim, truck))) return
    let fleet = fleets.get(owner.player)
    if (!fleet) fleets.set(owner.player, (fleet = { trucks: [], mines: [], outlets: [] }))
    fleet.trucks.push(truck)
  })
  if (!fleets.size) return fleets
  world.batch([Building, Inventory, Owner], (entity, building, _, owner) => {
    const fleet = fleets.get(owner.player)
    if (!fleet || !isReady(sim, owner.player, entity) || world.has(entity, Converting)) return
    const spec = buildingSpec(building.type)
    if (isOutlet(spec)) fleet.outlets.push(entity)
    if (spec.extract || spec.requester) fleet.mines.push(entity)
  })
  return fleets
}

/** Предложения игрока на один проход. При назначении рейсов меняются только резервы, набор поставщиков тот же. */
function dispatchSources(sim: Sim, player: number, fleet: Fleet, bound: ReadonlySet<Entity>) {
  const zones = zonesOf(sim, player)
  const offeringIn = offerIndex(sim)
  const zoneDrops = new Map<Zone, Entity[]>()
  if (sim.world.count(Drop)) for (const zone of zones) zoneDrops.set(zone, dropsIn(sim, player, zone))
  const drops = [...new Set([...zoneDrops.values()].flat())]
  const outlets = [...fleet.outlets, ...drops]
  const mines = new Map<Good, Entity[]>()
  for (const source of [...fleet.mines, ...drops]) {
    if (bound.has(source)) continue
    for (const good of offersOf(sim, source)) {
      let list = mines.get(good)
      if (!list) mines.set(good, (list = []))
      list.push(source)
    }
  }
  const offeredDrops = (list: readonly Entity[], good: Good) => list.filter((source) => offersOf(sim, source).includes(good))
  const everywhere = new Map<Good, Entity[]>()
  const allOffering = (good: Good) => {
    let list = everywhere.get(good)
    // Сначала здания всех зон, потом дропы. При равной оценке остаётся первый поставщик.
    if (!list) {
      list = [...zones.flatMap((zone) => offeringIn(zone, good)), ...offeredDrops(drops, good)]
      everywhere.set(good, list)
    }
    return list
  }
  const localOffering = (zone: Zone, good: Good) => {
    const buildings = offeringIn(zone, good)
    const localDrops = zoneDrops.get(zone)
    return localDrops?.length ? [...buildings, ...offeredDrops(localDrops, good)] : buildings
  }
  const storesIn = (zone: Zone) => cargoIn(sim, zone).stores
  return { outlets, mines, offeringIn, allOffering, localOffering, storesIn, hasDrops: drops.length > 0 }
}

type Sources = ReturnType<typeof dispatchSources>

interface DeliveryLeg {
  source: Entity
  at: { x: number; y: number }
  distance: number
}

interface RequestSources {
  pipes: readonly Entity[]
  local: readonly DeliveryLeg[]
  outer: readonly DeliveryLeg[]
}

/** Геометрия и пригодность пары постоянны в пределах прохода. Остатки и резервы меняются при каждом рейсе. */
function planRequests(sim: Sim, flows: Flows, sources: Sources) {
  const ordinary = new Map<Request, RequestSources>()
  const assigned = new Map<Request, RequestSources>()
  return (request: Request, serving: boolean) => {
    const cache = serving ? assigned : ordinary
    const saved = cache.get(request)
    if (saved) return saved
    const { to, resource } = request
    const minimum = minimumLoad(request)
    const network = serving ? undefined : networkOf(sim, to)
    // Свободного груза в пределах диспетчеризации может только убавиться.
    const allowed = (source: Entity) =>
      source !== to && availableFor(sim, flows, source, request) >= minimum
    const target = centerOf(sim, to)
    const legs = (offering: readonly Entity[]) => {
      const result: DeliveryLeg[] = []
      for (const source of offering) {
        if (!allowed(source) || unreachable(sim, source) || (network && networkOf(sim, source) === network)) continue
        const at = centerOf(sim, source)
        result.push({ source, at, distance: Math.hypot(at.x - target.x, at.y - target.y) })
      }
      return result
    }
    const plan = {
      pipes: network ? sources.offeringIn(network, resource).filter(allowed) : [],
      local: !serving && !network && request.source === 'zone' ? legs(sources.localOffering(request.zone, resource)) : [],
      outer: legs(request.source === 'mines' ? sources.mines.get(resource) ?? [] : sources.allOffering(resource)),
    }
    cache.set(request, plan)
    return plan
  }
}

/** При постоянном спросе на металл очередь кремния тоже должна двигаться. */
function lastTrip(sim: Sim, from: Entity, resource: Good) {
  return sim.world.get(from, Collection)?.lastTrip ?? sim.world.get(from, SupplyLine)?.lastTrip[resource] ?? -1
}

/** Пустую машину не держим у станции. После полуминуты ожидания вывозим и неполную партию. */
function canTakeTrip(sim: Sim, truck: Entity, assigned: Entity | undefined, source: Entity, request: Request, room: number, available: number) {
  if (assigned !== undefined && source !== assigned &&
    (request.to !== assigned || sim.world.get(assigned, SupplyLine)?.to !== source)) return false
  if (!request.intake) return assigned === undefined
  const line = lineBetween(sim, source, request.to, request.resource)
  if (!line) return assigned === undefined
  if (line.trucks.length && !line.trucks.includes(truck)) return false
  if (sim.world.get(truck, Unit)?.type !== 'heavyTruck') return true
  const since = line.waiting[request.resource] ?? sim.time.tick
  if ((sim.time.tick - since) * sim.time.step >= 30) return true
  const cargo = sim.world.get(source, Inventory)!
  return loadOf(cargo) >= cargo.capacity - 1e-6 || available >= Math.min(room, request.amount, line.target) * 2 / 3
}

/** Выбирает рейс в порядке приоритета заявки и длины обеих частей пути. */
function requestedJob(sim: Sim, flows: Flows, plan: ReturnType<typeof planRequests>, requests: readonly Request[], truck: Entity, room: number, filter: readonly Good[], serving?: ReadonlySet<number>, assigned?: Entity) {
  let best: Job | undefined
  let last: number | undefined
  const at = centerOf(sim, truck)
  for (const request of requests) {
    // Заявки идут по убыванию приоритета. Обе части пути могут только уменьшить оценку.
    const priority = request.priority * PRIORITY_WEIGHT
    if (best && priority < best.score) break
    const { resource, to } = request
    const minimum = minimumLoad(request)
    if (assigned !== undefined && to !== assigned && !request.intake?.sources.includes(assigned)) continue
    if (request.amount < minimum || (filter.length && !filter.includes(resource)) || (serving && !serving.has(to)) || unreachable(sim, to)) continue
    const { pipes, local, outer } = plan(request, serving !== undefined)
    if (!local.length && !outer.length) continue
    // Сначала оставляем местные заказы трубе. Дальние станции проверим после обычных рейсов.
    if (pipes.length && pipes.some(source => availableFor(sim, flows, source, request) >= minimum)) continue
    // Место у получателя имеет смысл проверять лишь для рейса, который может стать лучшим.
    let wanted: number | undefined
    for (const candidates of [local, outer]) {
      let found = false
      for (const leg of candidates) {
        // Наличие местного груза исключает внешних поставщиков, даже если рейс уступает лучшему.
        if (!request.intake && candidates === outer && best && priority - leg.distance <= best.score) continue
        const available = availableFor(sim, flows, leg.source, request)
        if (available < minimum || !canTakeTrip(sim, truck, assigned, leg.source, request, room, available)) continue
        found = true
        const score = priority - Math.hypot(at.x - leg.at.x, at.y - leg.at.y) - leg.distance
        // В пределах одного пункта сравниваем давность последнего вывоза, затем длину пути.
        const trip = request.intake ? lastTrip(sim, leg.source, resource) : undefined
        if (best && (best.to === to && last !== undefined && trip !== undefined && trip !== last
          ? trip > last : score <= best.score)) continue
        wanted ??= Math.min(request.amount, room, spaceFor(sim, truck, to, resource, flows))
        if (wanted < minimum) break
        last = trip
        best = { from: leg.source, to, resource, amount: Math.min(wanted, available), score }
      }
      if (found) break
    }
  }
  return best
}

/**
 * Свободная машина в пределах одного пролёта колодцев помогает на линии длиной от двух пролётов.
 * Из двух полных кузовов один оставляем трубе, чтобы станция не ждала последнюю мелочь с машиной.
 */
function assistStation(sim: Sim, flows: Flows, plan: ReturnType<typeof planRequests>, stations: Request[], truck: Entity, room: number, filter: readonly Good[]) {
  let best: Job | undefined
  for (const request of stations) {
    const { to, resource } = request
    if (request.amount < 2 * room || (filter.length && !filter.includes(resource)) || unreachable(sim, to)) continue
    const { pipes } = plan(request, false)
    if (!pipes.length || spaceFor(sim, truck, to, resource, flows) < room) continue
    let nearest: Entity | undefined
    let distance = Infinity
    for (const source of pipes) {
      if (availableFor(sim, flows, source, request) < minimumLoad(request)) continue
      const length = centerDistance(sim, source, to)
      if (length < distance) {
        nearest = source
        distance = length
      }
    }
    if (nearest === undefined || distance < 2 * UNDERGROUND_REACH || unreachable(sim, nearest)) continue
    const available = availableFor(sim, flows, nearest, request)
    if (available < 2 * room || !canTakeTrip(sim, truck, undefined, nearest, request, room, available)) continue
    const pickup = centerDistance(sim, truck, nearest)
    if (pickup > UNDERGROUND_REACH || (best && best.score >= -pickup - distance)) continue
    best = { from: nearest, to, resource, amount: room, score: -pickup - distance }
  }
  return best
}

/** Развоз остатков, когда нет заявки. Сначала выбирает место в работающей переработке или хранилище. */
function outletJob(sim: Sim, flows: Flows, sources: Sources, truck: Entity, room: number, filter: readonly Good[]) {
  let best: Job | undefined
  for (const from of sources.outlets) {
    if (unreachable(sim, from)) continue
    const network = networkOf(sim, from)
    const inventory = sim.world.get(from, Inventory)!
    for (const resource of offersOf(sim, from)) {
      if (filter.length && !filter.includes(resource)) continue
      if (network && sources.storesIn(network).some((store) => spaceFor(sim, truck, store, resource, flows) > 1e-9)) continue
      const { available, remainder } = outletCargo(sim, flows, from, resource, 'truck')
      const holds = Math.min(inventory.limits[resource] ?? inventory.capacity, inventory.capacity)
      if (available < (remainder ? 1e-9 : Math.min(PUSH_MIN, room, holds * PUSH_SHARE))) continue
      const score = -centerDistance(sim, truck, from)
      if (best && score <= best.score) continue
      const to = deliveryFor(sim, truck, resource, from, flows)
      if (to === NONE) continue
      const amount = Math.min(available, room, spaceFor(sim, truck, to, resource, flows))
      if (amount > 1e-9) best = { from, to, resource, amount, score }
    }
  }
  return best
}

/**
 * Раздаёт работу свободным грузовикам. Каждому — лучшая из заявок его игрока: важнее и ближе (путь до склада,
 * откуда брать, и оттуда до заказчика). Готовое берётся в хранилищах зоны заказчика, руда — в шахтах игрока,
 * где бы они ни стояли. Если заявок, которые можно выполнить, нет — грузовик увозит готовое из переработки
 * и цехов в ближайшее хранилище с местом; нет места нигде — не берёт ничего. Руду без заявки не возит никто.
 */
export function dispatch(sim: Sim, requests?: () => RequestIndex) {
  if (sim.time.tick % DISPATCH_STRIDE !== 0) return
  const staggered = allZones(sim).size >= STAGGER_PLAYERS
  if (!staggered && sim.time.tick % DISPATCH_TICKS !== 0) return
  const { world } = sim
  // Отметки «не подъехать», чей срок вышел, снимаются: здание снова получает работу.
  if (sim.time.tick % DISPATCH_TICKS === 0) {
    const expired: Entity[] = []
    for (const [entity, mark] of world.query(Unreachable)) if (mark.until <= sim.time.tick) expired.push(entity)
    for (const entity of expired) world.remove(entity, Unreachable)
  }
  const assigned = new Map<Entity, Entity>()
  for (const [source, line, inventory, owner] of world.query(SupplyLine, Inventory, Owner)) {
    if (!isReady(sim, owner.player, source) || !isReady(sim, owner.player, line.to as Entity)) continue
    for (const id of line.trucks) {
      const truck = id as Entity
      const job = world.get(truck, Hauler)
      // Погибшую машину или переведённую на другую постоянную работу заменяет свободный парк.
      if (!job || world.get(truck, Owner)?.player !== owner.player || job.mine !== NONE || job.salvage || job.serve.length || job.route.length) continue
      assigned.set(truck, source)
    }
    if (line.trucks.some(id => assigned.get(id as Entity) !== source)) {
      line.trucks = line.trucks.filter(id => assigned.get(id as Entity) === source)
    }
    for (const resource of Object.keys(inventory.items) as Good[]) {
      if (!ships(line.resource, resource)) continue
      if ((inventory.items[resource] ?? 0) <= line.keep) delete line.waiting[resource]
      else line.waiting[resource] ??= sim.time.tick
    }
  }
  const fleets = idleFleets(sim, staggered)
  if (!fleets.size) return
  let shared: Flows | undefined
  const requestsFor = (requests?.() ?? indexRequests(sim, fleets.keys()))()
  // Свободные грузовики оставляют привязанные шахты их собственным возчикам.
  const bound = new Set<Entity>()
  world.batch([Hauler], (_, hauler) => {
    if (hauler.mine !== NONE) bound.add(hauler.mine as Entity)
  })
  for (const [player, fleet] of fleets) {
    const sources = dispatchSources(sim, player, fleet, bound)
    const flows = sources.hasDrops ? flowsOf(sim, undefined, player) : (shared ??= flowsOf(sim))
    const requests = requestsFor(player, flows)
    const plan = planRequests(sim, flows, sources)
    // На постоянных линиях сначала даём свободным большим машинам шанс взять полную партию.
    if (requests.some(request => request.intake?.sources.some(source => world.has(source, SupplyLine)))) {
      const rank = (truck: Entity) => assigned.has(truck) ? 0 : world.get(truck, Unit)?.type === 'heavyTruck' ? 1 : 2
      fleet.trucks.sort((a, b) => rank(a) - rank(b))
    }
    let needs: Request[] | undefined
    let stations: Request[] | undefined
    const distant: Entity[] = []
    const assign = (truck: Entity, retry: boolean) => {
      const room = world.get(truck, Inventory)?.capacity ?? 0
      if (!room) return
      const hauler = world.get(truck, Hauler)!
      if (hauler.serve.length) hauler.serve = hauler.serve.filter(target => canServe(sim, player, target as Entity))
      // Цель освобождает грузовик после получения всего заказа. Обещанного в рейсах пока недостаточно.
      if (hauler.supply !== NONE && !(needs ??= requestsFor(player, emptyFlows())).some((request) => request.to === hauler.supply)) hauler.supply = NONE
      const serving = hauler.supply !== NONE ? new Set([hauler.supply]) : hauler.serve.length ? new Set(hauler.serve) : undefined
      const line = serving ? undefined : assigned.get(truck)
      if (line === undefined && !serving && world.get(truck, Unit)?.type === 'airTransport') return
      let job = requestedJob(sim, flows, plan, requests, truck, room, hauler.filter, serving, line)
      if (!job && line !== undefined) return
      if (!job && !serving) job = outletJob(sim, flows, sources, truck, room, hauler.filter)
      if (!job && !serving && requests.length) {
        stations ??= requests.filter(request => world.has(request.to, Wanted))
        if (stations.length) job = assistStation(sim, flows, plan, stations, truck, room, hauler.filter)
      }
      if (!job) return
      const { from, to, resource, amount } = job
      // Дальний порожний пробег оставляем на конец этого прохода. Местные машины успеют забрать
      // заявку, а явные назначения игрока сохраняют свою очередь.
      if (!retry && !serving && fleet.trucks.length > 1) {
        const at = world.get(truck, Position)!
        const source = centerOf(sim, from)
        if (!inPathWindow(Math.floor(at.x), Math.floor(at.y), Math.floor(source.x), Math.floor(source.y))) {
          distant.push(truck)
          return
        }
      }
      const supply = lineBetween(sim, from, to, resource)
      if (supply) {
        delete supply.waiting[resource]
        supply.lastTrip[resource] = sim.time.tick
      }
      const collection = world.get(from, Collection)
      if (collection) collection.lastTrip = sim.time.tick
      hauler.from = from
      hauler.to = to
      hauler.resource = resource
      hauler.amount = amount
      hauler.full = hauler.waiting = false
      addCargo(flows.outgoing, from, resource, amount)
      addCargo(flows.incoming, to, resource, amount)
      const request = requests.find((item) => item.to === to && item.resource === resource)
      if (request) request.amount -= amount
    }
    for (const truck of fleet.trucks) assign(truck, false)
    // Заново выбираем рейс по оставшимся заявкам, свободному грузу и месту у получателя.
    for (const truck of distant) assign(truck, true)
  }
}
