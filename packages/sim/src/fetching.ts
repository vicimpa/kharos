import type { DataOf, Entity } from '@kharos/engine/ecs'
import { isStore } from './buildings'
import { NONE, isOwn, onTurn, ownerOf } from './common'
import { Beam, Builds, Building, Converting, Fetch, Inventory, Owner, Path, Position, Repair, Site, Unit } from './components'
import { awaitsMaterials } from './worksites'
import { dropItems } from './drops'
import { amountOf, approach, beamFor, centerOf, reaches, roomFor, take, transfer } from './inventory'
import { availableIn, flowsOf, givenBy, type Flows } from './cargoFlows'
import { missingFor, offersOf } from './cargoRequests'
import { GOODS, entriesOf, type Good } from './resources'
import type { Sim } from './sim'

/**
 * Строители сами возят материалы. Стройка, которой не хватает материалов, встаёт, когда построено всё, что позволяет
 * привезённое; если недостающее никто не везёт — ни трубы, ни грузовики, ни другие строители, — её строитель едет
 * к ближайшему своему зданию, которое отдаёт нужное (хранилищу, переработке, главному зданию), берёт его своим лучом,
 * сколько поместится в кузов, и сгружает на площадку. Так первую базу можно построить без грузовиков и труб.
 *
 * Поручение (Fetch) живёт, пока строитель на этой стройке: увели — бросает, груз остаётся в кузове. Остаток в кузове
 * свободного строителя едет в ближайшее хранилище. Что строитель везёт, учитывают заявки (flowsOf в cargoFlows.ts):
 * грузовики и трубы того же не повезут.
 */

type FetchData = DataOf<[typeof Fetch]>[0]

/** Дальше этого от стройки, в тайлах, строитель за материалом не едет: туда пусть возят грузовики. */
const FETCH_REACH = 40
/** Раз во сколько тиков строитель ищет, где взять материал, и пробует подъехать снова. */
const RETRY_TICKS = 20
/** После скольких промахов подъезда подряд строитель бросает поручение. */
const GIVE_UP = 3
const EPSILON = 1e-9

/** Что в кузове: первый груз, которого там есть хоть сколько-то; undefined — пусто. */
function cargoOf(sim: Sim, builder: Entity): Good | undefined {
  const inventory = sim.world.get(builder, Inventory)
  return inventory && GOODS.find((good) => amountOf(inventory, good) > EPSILON)
}

/**
 * Где строителю взять материал для стройки: ближайшее к нему своё готовое здание, которое отдаёт недостающее, не дальше
 * FETCH_REACH от стройки. Хранилища отдают только сверх резерва. freed — место, которое освободит возврат прежнего груза.
 */
function fetchSource(sim: Sim, builder: Entity, site: Entity, flows: Flows = flowsOf(sim), freed = 0) {
  const { world } = sim
  const player = world.get(builder, Owner)?.player
  const inventory = world.get(builder, Inventory)
  const position = world.get(builder, Position)
  if (player === undefined || !inventory || !position || !world.has(site, Site)) return undefined
  const short = missingFor(sim, site, flows.incoming.get(site))
  if (!Object.keys(short).length) return undefined
  const to = centerOf(sim, site)
  let best: { from: Entity; resource: Good; amount: number } | undefined
  let bestDistance = Infinity
  for (const [entity, , owner] of world.query(Building, Owner, Inventory)) {
    if (owner.player !== player || entity === site || world.has(entity, Site)) continue
    const at = centerOf(sim, entity)
    if (Math.hypot(at.x - to.x, at.y - to.y) > FETCH_REACH) continue
    const distance = Math.hypot(at.x - position.x, at.y - position.y)
    if (distance >= bestDistance) continue
    const offers = offersOf(sim, entity)
    for (const [good, need] of entriesOf(short)) {
      if (!offers.includes(good)) continue
      const spare = availableIn(sim, flows, entity, good)
      const amount = Math.min(need, spare, roomFor(inventory, good) + freed)
      if (amount <= EPSILON) continue
      best = { from: entity, resource: good, amount }
      bestDistance = distance
      break
    }
  }
  return best
}

/** Ближайшее своё готовое хранилище, куда поместится этот груз: туда свободный строитель отвозит остаток. */
function storeFor(sim: Sim, builder: Entity, resource: Good): Entity | undefined {
  const { world } = sim
  const player = world.get(builder, Owner)?.player
  const position = world.get(builder, Position)!
  let best: Entity | undefined
  let bestDistance = Infinity
  for (const [entity, , owner, inventory] of world.query(Building, Owner, Inventory)) {
    if (owner.player !== player || world.has(entity, Site) || !isStore(sim, entity) || roomFor(inventory, resource) <= EPSILON) continue
    const at = centerOf(sim, entity)
    const distance = Math.hypot(at.x - position.x, at.y - position.y)
    if (distance < bestDistance) {
      best = entity
      bestDistance = distance
    }
  }
  return best
}

/** Может ли этот юнит возить материалы: ремонтник с кузовом и лучом. */
const canFetch = (sim: Sim, unit: Entity) => sim.world.has(unit, Repair) && sim.world.has(unit, Inventory) && sim.world.has(unit, Beam) && sim.world.has(unit, Unit)

/**
 * Будет ли строитель возить материал на свою стройку, а не искать другую работу: стройка ждёт материалов, а взять их
 * есть где. Так считает и volunteer в construction.ts: такой строитель другой работы не берёт.
 */
export function willFetch(sim: Sim, builder: Entity, site: Entity) {
  if (!canFetch(sim, builder)) return false
  const cargo = cargoOf(sim, builder)
  if (cargo === undefined) return fetchSource(sim, builder, site) !== undefined
  const inventory = sim.world.get(builder, Inventory)!
  if (entriesOf(missingFor(sim, site)).some(([good]) => amountOf(inventory, good) > EPSILON) || storeFor(sim, builder, cargo) !== undefined) return true
  return fetchSource(sim, builder, site, flowsOf(sim), amountOf(inventory, cargo)) !== undefined
}

/** Подводит строителя к складу target на длину луча; не вышло GIVE_UP раз подряд — бросает поручение. */
function goTo(sim: Sim, builder: Entity, fetch: FetchData, target: Entity) {
  const { world, time } = sim
  if (world.has(builder, Path)) return
  if (fetch.misses && !onTurn(time, builder, RETRY_TICKS)) return
  const beam = fetch.full ? beamFor(sim, builder, target) : beamFor(sim, target, builder)
  fetch.misses = beam !== undefined && approach(sim, builder, target, world.get(beam, Beam)!.radius) ? 0 : fetch.misses + 1
  if (fetch.misses >= GIVE_UP) world.remove(builder, Fetch)
}

/** Один тик поручения: набрать груз у from, довезти и сгрузить на to. */
function run(sim: Sim, builder: Entity, fetch: FetchData) {
  const { world } = sim
  const to = fetch.to as Entity
  const player = ownerOf(sim, builder)
  const toSite = world.get(to, Site)
  const builds = world.get(builder, Builds)
  // Новый приказ строителю снимает Fetch. У склада он может сдавать остаток ради следующей стройки.
  if (!isOwn(sim, player, to) || !world.has(to, Inventory) || (toSite ? toSite.demolish || builds?.site !== to : !isStore(sim, to))) {
    world.remove(builder, Path)
    world.remove(builder, Fetch)
    return
  }
  const cargo = world.get(builder, Inventory)!
  const have = amountOf(cargo, fetch.resource)
  if (!fetch.full) {
    const from = fetch.from as Entity
    const want = fetch.amount - have
    const gone = !isOwn(sim, player, from) || !world.has(from, Inventory) || world.has(from, Site)
    if (gone) world.remove(builder, Path)
    else if (want > EPSILON) {
      if (!reaches(sim, from, builder)) return goTo(sim, builder, fetch, from)
      const moved = transfer(sim, from, builder, fetch.resource, Math.min(want, givenBy(sim, from, fetch.resource)))
      if (moved > EPSILON) {
        world.remove(builder, Path)
        return
      }
    }
    // Набрал, сколько хотел, или больше не дают: едет с тем, что есть.
    if (have <= EPSILON) {
      world.remove(builder, Fetch)
      return
    }
    fetch.full = true
  }
  if (have <= EPSILON) {
    world.remove(builder, Fetch)
    return
  }
  if (!reaches(sim, builder, to)) return goTo(sim, builder, fetch, to)
  const need = toSite ? (missingFor(sim, to)[fetch.resource] ?? 0) : Infinity
  // Сгрузил всё, стройке больше не нужно или класть некуда — поручение кончено.
  const moved = transfer(sim, builder, to, fetch.resource, Math.min(need, fetch.amount))
  fetch.amount -= moved
  if (moved <= EPSILON || fetch.amount <= EPSILON || amountOf(cargo, fetch.resource) <= EPSILON) world.remove(builder, Fetch)
}

/**
 * Раз в тик, после грузовиков: строители ведут свои поручения, а свободные от них — берут новые. Строитель на стройке,
 * которая ждёт материалов, едет за ними, если их никто не везёт; материал, нужный стройке, уже в кузове — везёт сразу.
 * Свободный строитель с грузом отвозит его в хранилище.
 */
export function fetchMaterials(sim: Sim) {
  const { world, time } = sim
  const builders: Entity[] = []
  for (const [entity] of world.query(Unit, Repair, Inventory, Beam)) if (!world.has(entity, Converting)) builders.push(entity)
  if (!builders.length) return
  let flows: Flows | undefined
  for (const builder of builders) {
    const fetch = world.get(builder, Fetch)
    if (fetch) {
      run(sim, builder, fetch)
      flows = undefined
      continue
    }
    const cargo = cargoOf(sim, builder)
    const builds = world.get(builder, Builds)
    const site = builds?.site as Entity | undefined
    if (site !== undefined && world.has(site, Site)) {
      if (world.get(site, Site)!.demolish) continue
      if (cargo !== undefined) {
        const inventory = world.get(builder, Inventory)!
        const needed = entriesOf(missingFor(sim, site, (flows ??= flowsOf(sim)).incoming.get(site))).find(([good]) => amountOf(inventory, good) > EPSILON)
        if (needed) {
          const [good, need] = needed
          world.add(builder, Fetch({ from: NONE, to: site, resource: good, amount: Math.min(need, amountOf(inventory, good)), full: true }))
          flows = undefined
          continue
        }
      }
      if (!onTurn(time, builder, RETRY_TICKS) || !awaitsMaterials(sim, site)) continue
      let source = fetchSource(sim, builder, site, (flows ??= flowsOf(sim)))
      if (!source && cargo !== undefined) {
        const inventory = world.get(builder, Inventory)!
        const amount = amountOf(inventory, cargo)
        const store = storeFor(sim, builder, cargo)
        if (store !== undefined) {
          world.add(builder, Fetch({ from: NONE, to: store, resource: cargo, amount, full: true }))
          world.remove(builder, Path)
          flows = undefined
          continue
        }
        // Сдать некуда. Освобождает кузов, только если есть, что везти на заказанную стройку.
        source = fetchSource(sim, builder, site, flows, amount)
        if (!source) continue
        const at = world.get(builder, Position)!
        dropItems(sim, at.x, at.y, { [cargo]: take(inventory, cargo, amount) })
      }
      if (!source) continue
      world.add(builder, Fetch({ from: source.from, to: site, resource: source.resource, amount: source.amount, full: false }))
      world.remove(builder, Path)
      // Следующему строителю в этот тик — с учётом того, что повезёт этот.
      flows = undefined
      continue
    }
    if (cargo === undefined || builds || world.has(builder, Path) || !onTurn(time, builder, RETRY_TICKS)) continue
    const store = storeFor(sim, builder, cargo)
    if (store !== undefined) {
      world.add(builder, Fetch({ from: NONE, to: store, resource: cargo, amount: amountOf(world.get(builder, Inventory)!, cargo), full: true }))
      flows = undefined
    }
  }
}
