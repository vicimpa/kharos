import type { Entity } from '@kharos/engine/ecs'
import { isStore, BUILDINGS, buildingSpec, isReady, levelFactor, levelOf, type BuildingSpec } from '../base/buildings'
import { NONE, isOwn, onTurn, ownerOf } from '../common'
import { Landing, Airlift, Boarding, Building, Collection, Converting, Drop, Hauler, Inventory, Off, Owner, Path, Position, Site, SupplyLine, Trade, Unreachable, Wanted } from '../components'
import { DEPOSIT_KINDS, reserveLeft, takeReserve } from '../terrain/deposits'
import { amountOf, beamFor, put, reaches, resetBeams, roomFor, transfer } from '../economy/inventory'
import { receive } from '../economy/storage'
import { availableIn, emptyFlows, flowsOf, givenBy, spaceFor, spareOf } from './flows'
import { lineBetween, mineOre, permitsRoute, ships, stationIntakes } from './distribution'
import { acceptsDelivery, offersOf, pickupReserve, requestsOf, type RequestIndex } from './requests'
import { deliveryFor, dispatch, refineryFor } from './dispatch'
import { GOODS, resourceOf, type Good } from '../economy/resources'
import type { GameView, Sim } from '../state'
import { servicing, UNITS } from '../units/unitTypes'
import { networkOf } from '../economy/zones'
import { carriedBy, dropJob, HAUL_RETRY_TICKS, MAX_APPROACH_MISSES, ownTrucks, releaseHauler, seekBeam, seekDue, unreachable, type HaulPhase } from './haulers'
import { nextPile } from './salvage'
import { runRoutes } from './routes'
import { runCarry } from './carrying'
import { dropItems, sweepDrops } from './drops'

export { seekBeam } from './haulers'

/** Сколько ресурсов помещается в грузовик. */
export const TRUCK_CAPACITY = UNITS.truck.inventory!
const EPSILON = 1e-9

const specOf = (sim: GameView, building: Entity): BuildingSpec | undefined => {
  const type = sim.world.get(building, Building)?.type
  return type === undefined ? undefined : BUILDINGS[type]
}

/** Может ли игрок привязать грузовики к этому зданию: это его готовая шахта. */
export const canHaul = (sim: GameView, player: number, mine: Entity) => isReady(sim, player, mine) && !!specOf(sim, mine)?.extract

/**
 * Привязывает грузовики игрока к его шахте: с этого момента они возят только из неё на переработку, а не работают
 * на заявки зон. Не грузовики и чужие юниты из списка выбрасываются.
 */
export function assignHaulers(sim: Sim, player: number, mine: Entity, units: Entity[]) {
  const { world } = sim
  if (!canHaul(sim, player, mine)) return false
  const trucks = ownTrucks(sim, player, units)
  for (const truck of trucks) {
    releaseHauler(sim, truck)
    world.get(truck, Hauler)!.mine = mine
    // Тронется сам в ближайший тик: гружёный — в хранилище, пустой — к шахте.
    world.remove(truck, Path)
  }
  return trucks.length > 0
}

/** Есть ли у своего здания, стройки или машины незакрытая заявка на груз. */
export const canSupply = (sim: GameView, player: number, target: Entity) =>
  isOwn(sim, player, target) && requestsOf(sim, player, emptyFlows()).some((request) => request.to === target)

/**
 * Посылает грузовики игрока к получателю. Они бросают прежнюю работу и возят только по его заявкам,
 * беря груз где угодно у игрока, пока заявки не кончатся. Грузовик, у которого нужное уже в кузове, везёт его сразу.
 */
export function assignSupply(sim: Sim, player: number, target: Entity, units: Entity[]) {
  const { world } = sim
  if (!canSupply(sim, player, target)) return false
  const trucks = ownTrucks(sim, player, units)
  for (const truck of trucks) {
    releaseHauler(sim, truck)
    const hauler = world.get(truck, Hauler)!
    hauler.supply = target
    world.remove(truck, Path)
    const carried = carriedBy(sim, truck)
    if (carried !== undefined && acceptsDelivery(sim, player, target, carried)) {
      hauler.resource = carried
      hauler.to = target
      hauler.full = true
    }
  }
  return trucks.length > 0
}

/** Можно ли послать грузовики вывезти этот дроп: он ещё лежит. Дропы ничьи, так что забрать его может любой. */
const canPickup = (sim: Sim, drop: Entity) => sim.world.alive(drop) && sim.world.has(drop, Drop)

/**
 * Посылает грузовики игрока вывезти дроп: они бросают прежнюю работу, шахту и маршрут и возят с него груз рейсами
 * в хранилища и на переработку, где бы он ни лежал, пока он не опустеет. Потом свободны.
 */
export function assignPickup(sim: Sim, player: number, drop: Entity, units: Entity[]) {
  const { world } = sim
  if (!canPickup(sim, drop)) return false
  const trucks = ownTrucks(sim, player, units)
  for (const truck of trucks) {
    releaseHauler(sim, truck)
    world.get(truck, Hauler)!.pickup = drop
    world.remove(truck, Path)
  }
  return trucks.length > 0
}

/** Склад мог сменить хозяина, пока грузовик был в пути. */
const returnsTo = (sim: Sim, truck: Entity, building: Entity, resource: Good) => {
  if (!isOwn(sim, ownerOf(sim, truck), building)) return false
  const inventory = sim.world.get(building, Inventory)
  return !!inventory && sim.world.has(building, Building) && roomFor(inventory, resource) > EPSILON
}

/** Ближайший к грузовику заказчик этого груза; NONE — его никто не ждёт. */
function requesterFor(sim: Sim, truck: Entity, resource: Good): Entity {
  const { x, y } = sim.world.get(truck, Position)!
  let best = NONE as Entity
  let bestDistance = Infinity
  for (const request of requestsOf(sim, ownerOf(sim, truck))) {
    if (request.resource !== resource || unreachable(sim, request.to)) continue
    const at = sim.world.get(request.to, Position)!
    const far = Math.hypot(at.x - x, at.y - y)
    if (far < bestDistance) {
      best = request.to
      bestDistance = far
    }
  }
  return best
}

/** Если свободного склада нет, ищем заказчика и только потом пробуем вернуть груз. */
function fallbackFor(sim: Sim, truck: Entity, resource: Good, excluded?: Entity) {
  const requester = requesterFor(sim, truck, resource)
  if (requester !== NONE) return requester
  const from = sim.world.get(truck, Hauler)!.from as Entity
  if (from === NONE || from === excluded || unreachable(sim, from)) return NONE
  return returnsTo(sim, truck, from, resource) ? from : NONE
}

/** Бросает весь груз грузовика на землю дропом под ним и снимает с него работу. */
function unload(sim: Sim, truck: Entity) {
  const cargo = sim.world.get(truck, Inventory)!
  const { x, y } = sim.world.get(truck, Position)!
  dropItems(sim, x, y, cargo.items)
  for (const good of GOODS) if (cargo.items[good]) cargo.items[good] = 0
  dropJob(sim, truck)
}

/** Принимает ли этот груз хоть одно здание игрока, к которому его грузовикам сейчас не подъехать. */
function blockedTaker(sim: Sim, player: number, resource: Good) {
  for (const [entity] of sim.world.query(Unreachable)) {
    if (unreachable(sim, entity) && acceptsDelivery(sim, player, entity, resource)) return true
  }
  return false
}

/**
 * Грузовик бросает работу, к которой ему не подъехать. Груз в кузове едет туда, куда подъехать можно: в хранилище
 * или на переработку, заказчику или обратно, откуда взят. Такого места нет — груз ложится на землю дропом
 * у грузовика: диспетчер увезёт его, когда появится куда, а сам грузовик свободен. Запертый грузовик груз держит:
 * дроп в его кармане никому не забрать, а откроют проход — он довезёт сам.
 */
function abandon(sim: Sim, truck: Entity, building: Entity) {
  const { world } = sim
  const hauler = world.get(truck, Hauler)!
  hauler.misses = 0
  if (hauler.pickup === building) hauler.pickup = NONE
  const resource = carriedBy(sim, truck)
  if (!resource) return dropJob(sim, truck)
  if (hauler.trapped) return
  if (world.has(hauler.from as Entity, Collection) || lineBetween(sim, hauler.from as Entity, building, resource)) {
    hauler.to = NONE
    return
  }
  let to: Entity | typeof NONE = deliveryFor(sim, truck, resource, building)
  if (to === NONE) to = fallbackFor(sim, truck, resource, building)
  if (to !== NONE) {
    Object.assign(hauler, { to, resource, full: true, waiting: false })
    return
  }
  unload(sim, truck)
}

/** Подводит грузовик к зданию на длину луча, который перенесёт ресурс между ними. */
function seek(sim: Sim, truck: Entity, building: Entity, toBuilding: boolean) {
  seekBeam(sim, truck, building, toBuilding ? beamFor(sim, truck, building) : beamFor(sim, building, truck))
  const hauler = sim.world.get(truck, Hauler)!
  if (hauler.misses >= MAX_APPROACH_MISSES && (hauler.trapped || unreachable(sim, building))) abandon(sim, truck, building)
}

/** Раз в тик: шахты добывают руду в свои склады, пока там есть место; что и как быстро — решает месторождение. */
function extract(sim: Sim) {
  const { world, time } = sim
  const mines: Entity[] = []
  world.batch([Building, Inventory], (entity, building) => {
    if (buildingSpec(building.type).extract && !world.has(entity, Site)) mines.push(entity)
  })
  // Первая добыча заводит месторождению сущность, а состав мира меняется после обхода.
  for (const entity of mines) {
    const ore = mineOre(sim, entity)
    if (!ore) continue
    const inventory = world.get(entity, Inventory)!
    const { x, y } = world.get(entity, Position)!
    // Шахта уровнем выше качает быстрее — и месторождение под ней кончается раньше.
    const rate = DEPOSIT_KINDS[resourceOf(ore)].rate * levelFactor(levelOf(world, entity))
    receive(inventory, ore, rate * time.step, limit => takeReserve(sim, x, y, limit))
  }
}

/** Между назначением и погрузкой игрок может изменить резерв или закрыть продажу. */
function pickupLimit(sim: Sim, hauler: ReturnType<typeof Hauler.create>, cargo: ReturnType<typeof Inventory.create>) {
  const to = hauler.to as Entity
  const order = sim.world.get(to, Trade)
  const sale = order && !order.buy && !order.total && order.resource === hauler.resource && !sim.world.has(to, Off)
  const from = hauler.from as Entity
  if (!permitsRoute(sim, from, to, hauler.resource)) return 0
  if ((sim.world.has(from, Collection) || lineBetween(sim, from, to, hauler.resource)) &&
    !isReady(sim, ownerOf(sim, from), to)) return 0
  const available = givenBy(sim, from, hauler.resource, sale) - pickupReserve(sim, from, to, hauler.resource)
  const wanted = sim.world.get(to, Wanted)
  if (!wanted) return Math.max(0, available)
  const target = lineBetween(sim, from, to, hauler.resource)?.target ??
    (sim.world.has(from, Collection) ? Infinity : wanted.items[hauler.resource] ?? 0)
  const have = amountOf(sim.world.get(to, Inventory)!, hauler.resource) + amountOf(cargo, hauler.resource)
  return Math.max(0, Math.min(available, target - have))
}

function freightReceiver(sim: Sim, player: number, job: ReturnType<typeof Hauler.create>) {
  const to = job.to as Entity
  const line = lineBetween(sim, job.from as Entity, to, job.resource)
  if (!line || !isReady(sim, player, to)) return false
  const inventory = sim.world.get(to, Inventory)
  return !!inventory && roomFor(inventory, job.resource) > EPSILON && amountOf(inventory, job.resource) < line.target
}

/** Выработана ли шахта: в месторождении и в её складе пусто. */
function isSpent(sim: Sim, mine: Entity) {
  const position = sim.world.get(mine, Position)
  const inventory = sim.world.get(mine, Inventory)
  const ore = mineOre(sim, mine)
  if (!position || !inventory || !ore) return true
  return reserveLeft(sim, position.x, position.y) <= 0 && amountOf(inventory, ore) <= EPSILON
}

/**
 * Раз в тик: шахты добывают, грузовики возят. Груз между зданием и грузовиком переносит луч грузовика
 * (см. inventory.ts): ему достаточно встать в радиусе. Очередей нет: у одного склада грузятся все сразу.
 *
 * Привязанный к шахте грузовик возит руду из неё на переработку. Свободному работу даёт диспетчер зон: подвезти
 * заказанное или увезти готовое из переработки в хранилище (см. logistics/dispatch.ts). Работа — забрать груз со склада
 * from и сгрузить на склад to. Пропал склад, кончился груз или место — грузовик ищет другой или бросает работу.
 */
export function haul(sim: Sim, requests?: () => RequestIndex, measured?: (phase: HaulPhase) => void) {
  const { world, time } = sim
  resetBeams(sim)
  extract(sim)
  measured?.('mines')
  // Приказы и поиск зданий — после обхода: внутри него нельзя ни обходить мир заново, ни менять его состав.
  const seeking: { truck: Entity; building: Entity; toBuilding: boolean }[] = []
  const working: Entity[] = []
  const released: Entity[] = []
  const dropped: Entity[] = []
  /** Набравшие груз, которым надо решить, куда его везти. */
  const homeless: Entity[] = []
  const intakes = world.count(Collection) ? stationIntakes(sim) : undefined

  world.batch([Hauler, Owner, Inventory], (entity, hauler, owner, cargo) => {
    if (servicing(sim, entity) || world.has(entity, Landing) || world.has(entity, Airlift) || world.has(entity, Boarding)) return
    hauler.loading = false
    // Грузовик с маршрутом ездит по нему сам, с ручным приказом — по приказу: см. routes.ts и carrying.ts.
    if (hauler.route.length || hauler.order) return
    if (hauler.mine !== NONE && !canHaul(sim, owner.player, hauler.mine as Entity)) {
      // Шахты больше нет: грузовик свободен. Груз остаётся в кузове.
      released.push(entity)
      return
    }
    if (hauler.pickup !== NONE && !canPickup(sim, hauler.pickup as Entity)) {
      // Дроп вывезли или застроили: грузовик свободен.
      released.push(entity)
      return
    }
    if (world.has(entity, Path) || world.has(entity, Converting)) return
    const retry = onTurn(time, entity, HAUL_RETRY_TICKS)

    if (hauler.from === NONE && hauler.to === NONE) {
      const carried = GOODS.find((resource) => amountOf(cargo, resource) > EPSILON)
      if (carried) {
        // Остался груз — сначала в хранилище или переработку.
        hauler.resource = carried
        hauler.full = true
      } else if (hauler.mine !== NONE) {
        const ore = mineOre(sim, hauler.mine as Entity)
        // Шахта выработана и вывезена: грузовик свободен.
        if (!ore || isSpent(sim, hauler.mine as Entity)) {
          released.push(entity)
          return
        }
        // Руду, которую некуда везти, не берёт: ждёт у шахты, пока на переработке не освободится место. Место
        // бронирует сразу и набирает не больше него: иначе все грузовики шахты набрали бы по кузову на одно место.
        if (!retry) return
        // Переработку в сети шахты руда достигает по трубам: грузовик возит только в другие сети.
        const mine = hauler.mine as Entity
        const destination = world.get(mine, Collection)?.station as Entity | undefined
        const network = networkOf(sim, mine)
        const to = destination ?? refineryFor(sim, entity, ore, NONE as Entity, network)
        if (to === NONE) return
        let capacity = cargo.capacity
        if (destination !== undefined) {
          const intake = intakes?.get(to)?.get(ore)
          if (!intake || !intake.sources.includes(mine) || unreachable(sim, to) || (network && networkOf(sim, to) === network)) return
          const flows = flowsOf(sim, entity)
          const gap = intake.target - amountOf(world.get(to, Inventory)!, ore) - (flows.incoming.get(to)?.[ore] ?? 0)
          // Крупный транспорт не ждёт полного кузова у малой шахты. Бронируем
          // готовую партию или до полуминуты добычи, если склад ещё пуст.
          const minimum = Math.min(10, 30 * DEPOSIT_KINDS[resourceOf(ore)].rate)
          const batch = Math.max(minimum, availableIn(sim, flows, mine, ore))
          capacity = Math.min(capacity, batch, gap, spaceFor(sim, entity, to, ore, flows))
          if (capacity <= EPSILON) return
        } else capacity = Math.min(capacity, spaceFor(sim, entity, to, ore))
        hauler.from = hauler.mine
        hauler.to = to
        hauler.resource = ore
        hauler.amount = capacity
        hauler.full = false
      } else if (hauler.salvage) {
        if (!nextPile(sim, entity)) {
          released.push(entity)
          return
        }
      } else if (hauler.pickup !== NONE) {
        // Следующий рейс с дропа: первый груз, который пускает фильтр и которому есть куда ехать. Фильтр не пускает
        // ничего из лежащего — приказ снимается; места нет нигде — грузовик ждёт.
        const drop = hauler.pickup as Entity
        const goods = offersOf(sim, drop).filter((good) => !hauler.filter.length || hauler.filter.includes(good))
        if (!goods.length) {
          released.push(entity)
          return
        }
        if (!retry) return
        const job = goods.map((good) => ({ good, to: deliveryFor(sim, entity, good) })).find(({ to }) => to !== NONE)
        if (!job) return
        hauler.from = drop
        hauler.to = job.to
        hauler.resource = job.good
        hauler.amount = Math.min(cargo.capacity, spaceFor(sim, entity, job.to, job.good), spareOf(sim, drop, job.good))
        hauler.full = false
      } else {
        // Свободный и пустой ждёт работы от диспетчера.
        return
      }
    }

    if (hauler.full) {
      const back = hauler.to !== NONE && hauler.to === hauler.from && returnsTo(sim, entity, hauler.to as Entity, hauler.resource)
      if (hauler.to === NONE || !(back || freightReceiver(sim, owner.player, hauler) || acceptsDelivery(sim, owner.player, hauler.to as Entity, hauler.resource))) {
        if (retry || hauler.to !== NONE) homeless.push(entity)
        hauler.to = NONE
        return
      }
    } else if ((!isReady(sim, owner.player, hauler.from as Entity) && !world.has(hauler.from as Entity, Drop)) ||
        pickupLimit(sim, hauler, cargo) <= EPSILON) {
      // Брать нечего. Шахта ещё добывает — грузовик ждёт у неё; иначе везёт, что набрал, или бросает работу.
      const mining = hauler.from === hauler.mine && !isSpent(sim, hauler.from as Entity) &&
        (!world.has(hauler.mine as Entity, Collection) || isReady(sim, owner.player, hauler.to as Entity))
      if (!mining) {
        if (amountOf(cargo, hauler.resource) > EPSILON) hauler.full = true
        else dropped.push(entity)
        return
      }
    }

    const building = (hauler.full ? hauler.to : hauler.from) as Entity
    const toBuilding = hauler.full
    if (!(toBuilding ? reaches(sim, entity, building) : reaches(sim, building, entity))) {
      if (seekDue(sim, entity, hauler)) seeking.push({ truck: entity, building, toBuilding })
      hauler.waiting = true
      return
    }
    hauler.waiting = false
    working.push(entity)
  })

  for (const truck of released) releaseHauler(sim, truck)
  for (const truck of dropped) dropJob(sim, truck)

  for (const truck of working) {
    const hauler = world.get(truck, Hauler)!
    const cargo = world.get(truck, Inventory)!
    const resource = hauler.resource
    if (hauler.full) {
      hauler.loading = transfer(sim, truck, hauler.to as Entity, resource) > 0
      if (amountOf(cargo, resource) <= EPSILON) {
        // Доли копятся с погрешностью: пустой кузов — ровно пустой.
        cargo.items[resource] = 0
        dropJob(sim, truck)
      } else if (roomFor(world.get(hauler.to as Entity, Inventory)!, resource) <= EPSILON) {
        // Места больше нет — остаток повезёт в другое хранилище.
        homeless.push(truck)
      }
      continue
    }
    const want = Math.min(hauler.amount - amountOf(cargo, resource), pickupLimit(sim, hauler, cargo))
    hauler.loading = transfer(sim, hauler.from as Entity, truck, resource, want) > 0
    if (amountOf(cargo, resource) >= hauler.amount - EPSILON || roomFor(cargo, resource) <= EPSILON) {
      // Доли копятся с погрешностью: полный кузов — ровно полный.
      if (roomFor(cargo, resource) <= EPSILON) put(cargo, resource, EPSILON)
      if (hauler.salvage && roomFor(cargo, resource) > EPSILON && nextPile(sim, truck, resource)) continue
      hauler.full = true
      if (hauler.to === NONE) homeless.push(truck)
    } else if (hauler.from === hauler.mine && isSpent(sim, hauler.from as Entity)) {
      // Довозит остаток по назначенному адресу, даже если завод ближе.
      hauler.mine = NONE
      hauler.full = true
    }
  }

  for (const truck of homeless) {
    const hauler = world.get(truck, Hauler)!
    const resource = carriedBy(sim, truck)
    if (!resource) {
      dropJob(sim, truck)
      continue
    }
    // Хранилища полны — груз остаётся в кузове, грузовик пробует снова раз в HAUL_RETRY_TICKS.
    hauler.resource = resource
    hauler.full = true
    hauler.waiting = false
    // Взятое из хранилища и ставшее ненужным едет обратно туда же: возить из одного хранилища в другое незачем.
    const from = hauler.from as Entity
    const line = world.get(from, SupplyLine)
    const address = world.get(from, Collection)?.station ?? (line && ships(line.resource, resource) ? line.to : undefined)
    if (address !== undefined) {
      const station = address as Entity
      if (isReady(sim, ownerOf(sim, truck), station) && !unreachable(sim, station) && spaceFor(sim, truck, station, resource) > EPSILON) hauler.to = station
      else if (!isReady(sim, ownerOf(sim, truck), station) && returnsTo(sim, truck, from, resource)) hauler.to = from
      continue
    }
    if (from !== NONE && isStore(sim, from) && !unreachable(sim, from) && acceptsDelivery(sim, ownerOf(sim, truck), from, resource)) {
      hauler.to = from
      continue
    }
    // Остальное туда, откуда взял, не везёт: остаток едет в другое хранилище или на другую переработку. Другого
    // нет — везёт обратно: хранилище у каждого груза своё, и единственное нельзя исключать.
    const other = deliveryFor(sim, truck, resource, from)
    hauler.to = other === NONE ? deliveryFor(sim, truck, resource) : other
    // Хранилищ с местом нет — груз едет тому, кто его заказывал, а нет и таких — обратно, откуда взят, если там есть
    // место. Иначе грузовик так и стоял бы с полным кузовом и не брал работу.
    if (hauler.to === NONE) hauler.to = fallbackFor(sim, truck, resource)
    // Места нет только там, куда не подъехать, — груз ложится на землю, как у бросившего работу, см. abandon.
    // Просто полные хранилища — другое дело: груз ждёт в кузове, пока место не освободится.
    if (hauler.to === NONE && !hauler.trapped && blockedTaker(sim, ownerOf(sim, truck), resource)) unload(sim, truck)
  }

  measured?.('trips')
  runRoutes(sim, measured)
  runCarry(sim, measured)
  sweepDrops(sim)
  measured?.('drops')
  dispatch(sim, requests)
  measured?.('dispatch')
  for (const { truck, building, toBuilding } of seeking) seek(sim, truck, building, toBuilding)
  measured?.('paths')
}
