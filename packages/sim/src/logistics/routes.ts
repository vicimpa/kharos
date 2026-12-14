import { fieldGoods, servicing, unitSpec } from '../units/unitTypes'
import type { Entity } from '@kharos/engine/ecs'
import { isReady } from '../base/buildings'
import { NONE, isOwn, onTurn } from '../common'
import { Landing, Converting, Doomed, Hauler, Inventory, Owner, Path, Unit } from '../components'
import { amountOf, beamFor, reachesStop, transfer } from '../economy/inventory'
import { carriedBy, dropJob, HAUL_RETRY_TICKS, ownTrucks, releaseHauler, seekBeam, seekDue, type HaulPhase } from './haulers'
import { lineBetween, permitsRoute } from './distribution'
import { acceptsDelivery, offersOf, pickupReserve } from './requests'
import { givenBy } from './flows'
import { GOODS, type Good } from '../economy/resources'
import type { GameView, Sim } from '../state'

/** Сколько остановок может быть в маршруте. */
export const ROUTE_LIMIT = 8
const EPSILON = 1e-9

/** Годится ли здание в остановку маршрута игрока: своё готовое здание со складом. */
export const isStop = (sim: GameView, player: number, building: Entity) => isReady(sim, player, building) && sim.world.has(building, Inventory)

/** Возит ли грузовик этот груз: фильтр пуст или груз в нём есть. */
const carries = (filter: readonly Good[], resource: Good) => !filter.length || filter.includes(resource)

/**
 * Что грузовику взять на остановке from, чтобы сгрузить на следующей to: первый груз из разрешённых фильтром,
 * который from отдаёт, у него есть и to примет. undefined — брать нечего.
 */
function pickFor(sim: Sim, player: number, filter: readonly Good[], from: Entity, to: Entity, except?: Good, carried?: Good): Good | undefined {
  for (const resource of offersOf(sim, from)) {
    if (carried && resource !== carried) continue
    if (!permitsRoute(sim, from, to, resource)) continue
    if (givenBy(sim, from, resource) <= pickupReserve(sim, from, to, resource) + EPSILON) continue
    if (resource === except || !carries(filter, resource)) continue
    const line = lineBetween(sim, from, to, resource)
    if (line ? amountOf(sim.world.get(to, Inventory)!, resource) < line.target : acceptsDelivery(sim, player, to, resource)) return resource
  }
  return undefined
}

/**
 * Даёт грузовикам игрока маршрут: здания-остановки по кругу. Остановки — свои готовые здания со складом, подряд
 * одинаковые склеиваются; меньше двух — маршрут снимается. Грузовик бросает прежнюю работу, шахту, дроп, назначение
 * и обеспечение; груз в кузове повезёт по маршруту. Не грузовики и чужие из списка выбрасываются.
 */
export function setRoute(sim: Sim, player: number, units: Entity[], stops: Entity[]) {
  const { world } = sim
  const route: Entity[] = []
  for (const stop of stops.slice(0, ROUTE_LIMIT)) {
    if (!isStop(sim, player, stop) || route[route.length - 1] === stop) continue
    route.push(stop)
  }
  if (route.length > 1 && route[0] === route[route.length - 1]) route.pop()
  const trucks = ownTrucks(sim, player, units)
  for (const truck of trucks) {
    releaseHauler(sim, truck)
    if (route.length > 1) world.get(truck, Hauler)!.route = [...route]
    world.remove(truck, Path)
  }
  return trucks.length > 0
}

// Мобильную цель снабжают по заявкам. Грузовик не забирает из неё груз на следующую остановку.
export function canServe(sim: GameView, player: number, target: Entity) {
  const { world } = sim
  const unit = world.get(target, Unit)
  if (!unit) return isStop(sim, player, target)
  return isOwn(sim, player, target) && !world.has(target, Doomed) && world.has(target, Inventory)
    && (!!unitSpec(unit.type).supplies || fieldGoods(sim, player, unit.type).length > 0)
}

/** Сколько получателей может обслуживать грузовик. */
export const SERVE_LIMIT = 16

/**
 * Грузовик возит только по заявкам отмеченных зданий и машин. Сырьё ищет на всех своих базах.
 * Пустой список снимает назначение. Чужие и потерянные цели не прерывают прежнюю работу.
 */
export function setServe(sim: Sim, player: number, units: Entity[], buildings: Entity[]) {
  const { world } = sim
  const serve = [...new Set(buildings)].filter(target => canServe(sim, player, target)).slice(0, SERVE_LIMIT)
  if (buildings.length && !serve.length) return false
  const trucks = ownTrucks(sim, player, units)
  for (const truck of trucks) {
    releaseHauler(sim, truck)
    world.get(truck, Hauler)!.serve = serve
    world.remove(truck, Path)
  }
  return trucks.length > 0
}

/**
 * Ставит грузовикам игрока фильтр груза; пустой — возят всё. Неизвестные грузы выбрасываются. Начатая работа с грузом,
 * которого фильтр не пускает, бросается.
 */
export function setFilter(sim: Sim, player: number, units: Entity[], goods: Good[]) {
  const { world } = sim
  const filter = GOODS.filter((good) => goods.includes(good))
  let count = 0
  for (const truck of new Set(units)) {
    const hauler = world.get(truck, Hauler)
    if (!hauler || !isOwn(sim, player, truck)) continue
    hauler.filter = filter
    // Работа на заявку с грузом, который фильтр теперь не пускает, бросается сразу: грузовик встаёт и ждёт новой.
    // Набранное он, как после любой отмены, сначала отвезёт в хранилище.
    const job = hauler.from !== NONE || hauler.to !== NONE
    if (job && filter.length && !filter.includes(hauler.resource)) {
      dropJob(sim, truck)
      world.remove(truck, Path)
    }
    count++
  }
  return count > 0
}

/**
 * Грузовик уезжает к остановке stop. На стоянке full — разгрузка кончилась и идёт погрузка, resource при amount > 0 —
 * что он здесь сгрузил: поля работы у грузовика с маршрутом свободны, заявки зон его не трогают.
 */
function leave(hauler: { stop: number; full: boolean; amount: number }, stop: number) {
  hauler.stop = stop
  hauler.full = false
  hauler.amount = 0
}

/**
 * Раз в тик: грузовики с маршрутом объезжают его. На остановке грузовик сгружает то, что она принимает, и берёт
 * то, что примет следующая, кроме только что привезённого сюда; разгрузился и загрузился — едет дальше. Пустой, которому здесь брать нечего, едет
 * к ближайшей по кругу остановке, где груз для следующей есть; нет такой — ждёт на месте. Пропавшие остановки
 * выпадают из маршрута, и с одной остановкой маршрут кончается.
 */
export function runRoutes(sim: Sim, measured?: (phase: HaulPhase) => void) {
  const { world, time } = sim
  const seeking: { truck: Entity; building: Entity }[] = []
  const ended: Entity[] = []

  world.batch([Hauler, Owner, Inventory], (truck, hauler, owner) => {
    if (servicing(sim, truck) || world.has(truck, Landing)) return
    if (!hauler.route.length) return
    if (world.has(truck, Path) || world.has(truck, Converting)) return
    const player = owner.player
    if (hauler.route.some((stop) => !isStop(sim, player, stop as Entity))) {
      hauler.route = hauler.route.filter((stop) => isStop(sim, player, stop as Entity))
      hauler.stop = 0
    }
    const route = hauler.route as Entity[]
    if (route.length < 2) {
      ended.push(truck)
      return
    }
    hauler.stop %= route.length
    const retry = onTurn(time, truck, HAUL_RETRY_TICKS)
    const here = route[hauler.stop]
    if (!reachesStop(sim, truck, here)) {
      if (seekDue(sim, truck, hauler)) seeking.push({ truck, building: here })
      hauler.waiting = true
      return
    }
    hauler.waiting = false
    const next = route[(hauler.stop + 1) % route.length]
    // Сначала грузовик сгружает всё, что здесь принимают, и только потом грузится: иначе на складе, который
    // и принимает, и отдаёт, он перекладывал бы один и тот же груз туда и обратно.
    if (!hauler.full) {
      const carried = carriedBy(sim, truck)
      const previous = route[(hauler.stop + route.length - 1) % route.length]
      const line = carried && lineBetween(sim, previous, here, carried)
      const moved = carried && (line || acceptsDelivery(sim, player, here, carried)) ? transfer(sim, truck, here, carried) : 0
      hauler.loading = moved > 0
      if (moved > 0) {
        // Привезённое сюда отсюда же и не забирают.
        hauler.resource = carried!
        hauler.amount = 1
        return
      }
      hauler.full = true
    }
    // Берёт для следующей остановки: тот же груз, что уже в кузове, или первый подходящий.
    const carried = carriedBy(sim, truck)
    const unloaded = hauler.amount > 0 ? hauler.resource : undefined
    const wanted = pickFor(sim, player, hauler.filter, here, next, unloaded, carried)
    hauler.loading = false
    if (wanted) {
      const line = lineBetween(sim, here, next, wanted)
      const available = givenBy(sim, here, wanted) - pickupReserve(sim, here, next, wanted)
      const limit = line ? line.target - amountOf(world.get(next, Inventory)!, wanted) - amountOf(world.get(truck, Inventory)!, wanted) : Infinity
      hauler.loading = transfer(sim, here, truck, wanted, Math.min(limit, available)) > 0
    }
    if (hauler.loading) return
    if (carried) {
      leave(hauler, (hauler.stop + 1) % route.length)
      return
    }
    // Пустой и брать здесь нечего: едет туда, где груз есть, а нет его нигде — ждёт.
    if (!retry) return
    for (let step = 1; step < route.length; step++) {
      const index = (hauler.stop + step) % route.length
      if (pickFor(sim, player, hauler.filter, route[index], route[(index + 1) % route.length])) {
        leave(hauler, index)
        break
      }
    }
  })

  for (const truck of ended) {
    const hauler = world.get(truck, Hauler)!
    hauler.route = []
    hauler.stop = 0
  }
  measured?.('routes')
  for (const { truck, building } of seeking) seekBeam(sim, truck, building, beamFor(sim, truck, building) ?? beamFor(sim, building, truck))
  measured?.('paths')
}
