import type { Entity } from '@kharos/engine/ecs'
import { buildingSpec, isReady, isStore } from './buildings'
import { addCargo, availableIn, emptyFlows, flowsOf, spaceFor, spareOf, type Flows } from './cargoFlows'
import { MATERIAL_EPSILON, MIN_JOB, barred, indexRequests, isOutlet, offerIndex, offersOf, outletCargo, type Request } from './cargoRequests'
import { NONE } from './common'
import { Building, Converting, Drop, Hauler, Inventory, Off, Owner, Path, Position, Unit, Unreachable } from './components'
import { unreachable, walledIn } from './haulers'
import { centerDistance } from './inventory'
import { isOre, type Good, type Ore } from './resources'
import type { Sim } from './sim'
import { loadOf } from './storage'
import { inCircles, networkOf, zonesOf, type Zone } from './zones'

export { flowsOf, incomingTo, spaceFor, spareOf } from './cargoFlows'
export { AMMO_REORDER, materialsFor, missingFor, requestsOf } from './cargoRequests'
export { unreachable } from './haulers'

/** Сколько тайлов пути перевешивает одна ступень важности: ближняя мелкая заявка не обгоняет важную дальнюю. */
const PRIORITY_WEIGHT = 1000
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
function dropsIn(sim: Sim, zone: Zone): Entity[] {
  const found: Entity[] = []
  for (const [entity, , , position] of sim.world.query(Drop, Inventory, Position)) {
    if (inCircles(zone.circles, position.x + 0.5, position.y + 0.5)) found.push(entity)
  }
  return found
}

/** Можно ли забирать груз со склада: свой готовый склад, где он есть. */
export function offersPickup(sim: Sim, player: number, from: Entity, resource: Good) {
  return (isReady(sim, player, from) || sim.world.has(from, Drop)) && spareOf(sim, from, resource) > 1e-9
}

interface Fleet {
  trucks: Entity[]
  outlets: Entity[]
  mines: Entity[]
}

/** Группирует свободные грузовики и их поставщиков в порядке обхода мира. */
function idleFleets(sim: Sim) {
  const { world } = sim
  const fleets = new Map<number, Fleet>()
  for (const [truck, hauler, owner] of world.query(Hauler, Owner, Unit)) {
    if (hauler.route.length || hauler.order || hauler.mine !== NONE || hauler.pickup !== NONE || hauler.from !== NONE || hauler.to !== NONE) continue
    const cargo = world.get(truck, Inventory)
    if ((cargo && loadOf(cargo) > 1e-9) || world.has(truck, Path) || world.has(truck, Converting)) continue
    if (hauler.trapped && (hauler.trapped = walledIn(sim, truck))) continue
    let fleet = fleets.get(owner.player)
    if (!fleet) fleets.set(owner.player, (fleet = { trucks: [], mines: [], outlets: [] }))
    fleet.trucks.push(truck)
  }
  if (!fleets.size) return fleets
  for (const [entity, building, , owner] of world.query(Building, Inventory, Owner)) {
    const fleet = fleets.get(owner.player)
    if (!fleet || !isReady(sim, owner.player, entity) || world.has(entity, Converting)) continue
    const spec = buildingSpec(building.type)
    if (isOutlet(spec)) fleet.outlets.push(entity)
    else if (spec.extract) fleet.mines.push(entity)
  }
  return fleets
}

/** Предложения игрока на один проход. При назначении рейсов меняются только резервы, набор поставщиков тот же. */
function dispatchSources(sim: Sim, player: number, fleet: Fleet, bound: ReadonlySet<Entity>) {
  const zones = zonesOf(sim, player)
  const offeringIn = offerIndex(sim)
  const zoneDrops = new Map<Zone, Entity[]>()
  if (sim.world.count(Drop)) for (const zone of zones) zoneDrops.set(zone, dropsIn(sim, zone))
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
  const stores = new Map<Zone, Entity[]>()
  const storesIn = (zone: Zone) => {
    let list = stores.get(zone)
    if (!list) stores.set(zone, (list = zone.buildings.filter((entity) => isStore(sim, entity))))
    return list
  }
  return { outlets, mines, offeringIn, allOffering, localOffering, storesIn }
}

type Sources = ReturnType<typeof dispatchSources>

/** Выбирает рейс в порядке приоритета заявки и длины обеих частей пути. */
function requestedJob(sim: Sim, flows: Flows, sources: Sources, requests: readonly Request[], truck: Entity, room: number, filter: readonly Good[], serving?: ReadonlySet<number>) {
  let best: Job | undefined
  for (const request of requests) {
    const { resource, to, sale } = request
    const minimum = request.materials ? MATERIAL_EPSILON : MIN_JOB
    if (request.amount < minimum || (filter.length && !filter.includes(resource)) || (serving && !serving.has(to)) || unreachable(sim, to)) continue
    const network = serving ? undefined : networkOf(sim, to)
    // В своей сети заказчик получит груз по трубам. Назначенный игроком грузовик сам обслуживает цель.
    if (network && sources.offeringIn(network, resource).some((source) => source !== to && !barred(sim, to, source) && availableIn(sim, flows, source, resource, sale) >= minimum)) continue
    const wanted = Math.min(request.amount, room, spaceFor(sim, truck, to, resource, flows))
    if (wanted < minimum) continue

    const consider = (candidates: readonly Entity[]) => {
      let found = false
      for (const source of candidates) {
        if (source === to || unreachable(sim, source) || (network && networkOf(sim, source) === network) || barred(sim, to, source)) continue
        const available = availableIn(sim, flows, source, resource, sale)
        if (available < minimum) continue
        found = true
        const score = request.priority * PRIORITY_WEIGHT - centerDistance(sim, truck, source) - centerDistance(sim, source, to)
        if (!best || score > best.score) best = { from: source, to, resource, amount: Math.min(wanted, available), score }
      }
      return found
    }
    if (request.source === 'mines') consider(sources.mines.get(resource) ?? [])
    else if (serving || network || !consider(sources.localOffering(request.zone, resource))) consider(sources.allOffering(resource))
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
export function dispatch(sim: Sim) {
  const { world } = sim
  // Отметки «не подъехать», чей срок вышел, снимаются: здание снова получает работу.
  const expired: Entity[] = []
  for (const [entity, mark] of world.query(Unreachable)) if (mark.until <= sim.time.tick) expired.push(entity)
  for (const entity of expired) world.remove(entity, Unreachable)
  const fleets = idleFleets(sim)
  if (!fleets.size) return
  const flows = flowsOf(sim)
  const requestsFor = indexRequests(sim, fleets.keys())
  // Свободные грузовики оставляют привязанные шахты их собственным возчикам.
  const bound = new Set<Entity>()
  for (const [, hauler] of world.query(Hauler)) if (hauler.mine !== NONE) bound.add(hauler.mine as Entity)
  for (const [player, fleet] of fleets) {
    const sources = dispatchSources(sim, player, fleet, bound)
    const requests = requestsFor(player, flows)
    let needs: Request[] | undefined
    for (const truck of fleet.trucks) {
      const room = world.get(truck, Inventory)?.capacity ?? 0
      if (!room) continue
      const hauler = world.get(truck, Hauler)!
      if (hauler.serve.length) hauler.serve = hauler.serve.filter((building) => isReady(sim, player, building as Entity) && world.has(building as Entity, Inventory))
      // Цель освобождает грузовик после получения всего заказа. Обещанного в рейсах пока недостаточно.
      if (hauler.supply !== NONE && !(needs ??= requestsFor(player, emptyFlows())).some((request) => request.to === hauler.supply)) hauler.supply = NONE
      const serving = hauler.supply !== NONE ? new Set([hauler.supply]) : hauler.serve.length ? new Set(hauler.serve) : undefined
      let job = requestedJob(sim, flows, sources, requests, truck, room, hauler.filter, serving)
      if (!job && !serving) job = outletJob(sim, flows, sources, truck, room, hauler.filter)
      if (!job) continue
      const { from, to, resource, amount } = job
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
  }
}
