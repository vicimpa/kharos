import type { Entity } from '@kharos/engine/ecs'
import { tileKey } from '@kharos/engine/terrain'
import { BUILDINGS, CORE, applyLevel, buildingSpec, durabilityOf, equip, newBuilding, siteAt, upgradeSpent, type BuildingType } from './buildings'
import { isOwn, onTurn, ownerOf } from '../common'
import {
  Boarding, Building, Builds, Converting, Dig, Fetch, Health, Inventory, Owner, Path, Pave, Position, Producer,
  Repair, Site, Trade, Unit, Upgrade,
} from '../components'
import { willFetch } from '../logistics/fetching'
import { digAt, finishDig } from '../terrain/earthworks'
import { entriesOf, totalOf } from '../economy/resources'
import { addCredits, creditsOf, earn, reward, spend } from '../economy/credits'
import { overbuiltPlants } from '../economy/income'
import type { GameView, Sim } from '../state'
import {
  PAVE_LIMIT, approachWork, assignBuilders, awaitsMaterials, buildSpeed, distanceTo, isRepairable,
  materialShare, paveCost, siteTicks, upgradeAt, workAt, workTicks, type Work,
} from './worksites'
import { settlePave } from '../terrain/paved'
import { clearDrops, dropCargo } from '../logistics/drops'
import { cancelUpgrade } from './upgrades'
import { refundQueue } from '../economy/production'
import { buyPrice, refundPurchase } from '../economy/trade'
import { UNITS } from '../units/unitTypes'
import { clearGround } from '../units/destination'
import { REPAIR_COST } from '../rules'
import { canBuild, outOfControl } from './placement'
import { underFire, workDone } from './repairLinks'

export { awaitsMaterials, canRepair, materialShare, siteTicks, upgradeTicks } from './worksites'
export { canBuild, isSiteBlocked } from './placement'
export { activeRepairs, repairLinks, repairStations, type RepairLink } from './repairLinks'
export { REPAIR_COST, REPAIR_PAUSE, REPAIR_SPEED } from '../rules'

/** С какого расстояния до основания свободный строитель сам берётся за стройку или разбор, в тайлах. */
export const WORK_RADIUS = 10
/** Раз во сколько тиков юнит, не дошедший до здания, пробует подъехать снова. */
const RETRY_TICKS = 20
/** Самая долгая отсрочка подъезда строителя после промахов — в RETRY_TICKS: 2^5, около полуминуты. */
const MAX_BACKOFF = 5

/** Сколько кредитов стоит дочинить объект до его max; share — доля цены за починку от нуля до обычной единицы. */
export const repairCostOf = (cost: number, health: number, share = REPAIR_COST, max = 1) => Math.ceil(cost * share * (max - health))

/** Первая своя работа вдоль протяжки. Координаты в tiles записаны парами x, y. */
export function workIn(sim: Sim, player: number, tiles: readonly number[]): Entity | undefined {
  for (let i = 0; i + 1 < tiles.length; i += 2) {
    const site = siteAt(sim, tiles[i], tiles[i + 1])
    if (site !== undefined && isOwn(sim, player, site)) return site
    const paved = sim.paving.at(tiles[i], tiles[i + 1])
    const pave = paved === undefined ? undefined : sim.world.get(paved, Pave)
    if (paved !== undefined && pave && (!pave.done || pave.remove) && isOwn(sim, player, paved)) return paved
    const dig = digAt(sim, tiles[i], tiles[i + 1])
    if (dig !== undefined && isOwn(sim, player, dig)) return dig
  }
  return undefined
}

/** С evict свои стоящие юниты освобождают площадку. Чужих приходится ждать. */
function clearSite(sim: Sim, site: Entity, evict: boolean) {
  const { world } = sim
  const { x, y } = world.get(site, Position)!
  const { width, height } = BUILDINGS[world.get(site, Site)!.type]
  return clearGround(sim, ownerOf(sim, site), x, y, width, height, evict)
}

const isOwnSite = (sim: Sim, player: number, site: Entity) =>
  sim.world.has(site, Site) && isOwn(sim, player, site)

function remainingCost(type: BuildingType, progress: number, step: number) {
  return BUILDINGS[type].cost * Math.max(0, 1 - progress / siteTicks(type, step))
}

/** Баланс после оплаты всех заложенных строек. Отрицательный остаток показывает нехватку кредитов. */
export function freeCredits(sim: GameView, player: number) {
  let owed = 0
  for (const [, site, owner] of sim.world.query(Site, Owner)) {
    if (owner.player !== player || site.demolish) continue
    owed += remainingCost(site.type, site.progress, sim.time.step)
  }
  return creditsOf(sim, player) - owed
}

/** Распределение по порядку закладки сохраняет очередь строек при колебаниях баланса. */
export function sitesShortOfCredits(sim: GameView, player: number) {
  const short = new Set<Entity>()
  let budget = creditsOf(sim, player)
  for (const [entity, site, owner] of sim.world.query(Site, Owner)) {
    if (owner.player !== player || site.demolish) continue
    const left = remainingCost(site.type, site.progress, sim.time.step)
    if (budget >= left) budget -= left
    else short.add(entity)
  }
  return short
}

/**
 * Закладывает площадку под здание и посылает к ней строителей. Заложить можно и без кредитов: платят по ходу стройки
 * (см. construct), и стройка, которой не хватило, стоит, пока их не прибавится, — значок над ней это показывает.
 * Возвращает площадку или undefined, если заложить не вышло.
 */
export function orderBuild(sim: Sim, player: number, type: BuildingType, x: number, y: number, builders: Entity[]) {
  if (!canBuild(sim, player, type, x, y)) return undefined
  const site = sim.world.spawn(Position({ x, y }), Site({ type }), Owner({ player }))
  // Материалы привезут грузовики: площадка заказывает их у своей зоны, см. logistics/dispatch.ts.
  const materials = buildingSpec(type).materials
  if (materials) {
    sim.world.add(site, Inventory({ capacity: totalOf(materials), accepts: entriesOf(materials).map(([resource]) => resource), limits: { ...materials } }))
  }
  // Свои юниты уходят с площадки сразу, не дожидаясь строителя.
  clearSite(sim, site, true)
  assignBuilders(sim, player, site, builders)
  return site
}

/**
 * Какие тайлы протянутой стены можно заложить, по тайлу (тайлы x, y подряд): где её можно построить, см. canBuild.
 * Кредиты здесь не считаются.
 */
export function wallStroke(sim: GameView, player: number, tiles: readonly number[], type: 'wall' | 'gate' = 'wall'): boolean[] {
  const taken = new Set<number>()
  const allowed: boolean[] = []
  for (let i = 0; i + 1 < tiles.length; i += 2) {
    const x = tiles[i]
    const y = tiles[i + 1]
    const ok = Number.isInteger(x) && Number.isInteger(y) && !taken.has(tileKey(x, y)) && canBuild(sim, player, type, x, y)
    if (ok) taken.add(tileKey(x, y))
    allowed.push(ok)
  }
  return allowed
}

/**
 * Закладывает протянутую стену или ворота — type (тайлы x, y подряд, по порядку протяжки) и посылает к ней строителей.
 * Куда нельзя (см. wallStroke) — не кладут; кредиты, как у любой стройки, — по ходу работы. Возвращает, сколько заложено.
 */
export function orderWalls(sim: Sim, player: number, tiles: readonly number[], builders: Entity[], type: 'wall' | 'gate' = 'wall') {
  const allowed = wallStroke(sim, player, tiles.slice(0, PAVE_LIMIT * 2), type)
  let first: Entity | undefined
  let count = 0
  for (let i = 0; i < allowed.length; i++) {
    if (!allowed[i]) continue
    const site = orderBuild(sim, player, type, tiles[i * 2], tiles[i * 2 + 1], [])
    if (site === undefined) break
    first ??= site
    count++
  }
  if (first !== undefined) assignBuilders(sim, player, first, builders)
  return count
}

/** Недострой разбирается с возвратом уцелевшей доли. Такой разбор уже нельзя отменить. */
export function cancelBuild(sim: Sim, player: number, site: Entity) {
  if (!isOwnSite(sim, player, site)) return false
  const { demolish, undo } = sim.world.get(site, Site)!
  if (undo) return false
  if (demolish) {
    sim.world.remove(site, Site)
    return true
  }
  if (sim.world.has(site, Building)) {
    const standing = standingProgress(sim, site)
    sim.world.set(site, Site, { demolish: true, undo: true, progress: standing })
    return true
  }
  // Привезённые материалы остаются на земле.
  dropCargo(sim, site)
  sim.world.destroy(site)
  return true
}

/** Замена трубы сразу освобождает тайл. Игроку возвращается стоимость уцелевшей части. */
export function scrapSite(sim: Sim, player: number, site: Entity) {
  if (!isOwnSite(sim, player, site)) return false
  const { type, demolish } = sim.world.get(site, Site)!
  if (!demolish) earn(sim, player, BUILDINGS[type].cost * Math.min(1, standingProgress(sim, site) / siteTicks(type, sim.time.step)))
  dropCargo(sim, site)
  sim.world.destroy(site)
  return true
}

/** Оплаченная часть недостроя, сохранившаяся после урона между рабочими тиками. */
function standingProgress(sim: Sim, entity: Entity) {
  const site = sim.world.get(entity, Site)!
  const health = sim.world.get(entity, Health)
  return health ? Math.min(site.progress, siteTicks(site.type, sim.time.step) * health.value / health.max) : site.progress
}

/** С какой доли прочности начинается недостроенное здание: ноль значил бы, что оно уже разбито. */
const SITE_FLOOR = 0.02

/** Какую долю цены возвращает разбор готового здания. */
const DEMOLISH_REFUND = 0.5
/** Во сколько раз разбирать быстрее, чем строить. */
const DEMOLISH_SPEED = 1.5

/** Сколько кредитов вернёт разбор здания этого вида и уровня: доля его цены и вложенного в уровни. */
export const refundOf = (type: BuildingType, level = 1) => Math.floor((BUILDINGS[type].cost + upgradeSpent(type, level)) * DEMOLISH_REFUND)

/** Сколько кредитов здание держит оплаченными вперёд: очередь юнитов и закупка с орбиты. Разбор их возвращает. */
export function prepaidOf(sim: GameView, entity: Entity) {
  let paid = 0
  for (const unit of sim.world.get(entity, Producer)?.queue ?? []) paid += UNITS[unit].cost
  const order = sim.world.get(entity, Trade)
  if (order?.buy) paid += order.wanted * buyPrice(order.resource)
  return paid
}

/** Может ли игрок разобрать здание: оно своё, готовое и не главное — главное сворачивают в MCV. */
export function canDemolish(sim: GameView, player: number, building: Entity) {
  const { world } = sim
  const type = world.get(building, Building)?.type
  if (type === undefined || type === CORE) return false
  return isOwn(sim, player, building) && !world.has(building, Site) && !world.has(building, Converting)
}

/** Разбор доступен и вне зоны строительства. Возврат за готовое здание начисляется по окончании. */
export function demolish(sim: Sim, player: number, building: Entity, builders: Entity[]) {
  if (!canDemolish(sim, player, building)) return false
  // Недоделанное улучшение разбор отменяет: его цена возвращается целиком.
  cancelUpgrade(sim, player, building)
  const { type } = sim.world.get(building, Building)!
  sim.world.add(building, Site({ type, progress: siteTicks(type, sim.time.step), demolish: true }))
  assignBuilders(sim, player, building, builders)
  return true
}

function volunteer(sim: Sim) {
  const { world, time } = sim
  const idle: Entity[] = []
  for (const [entity] of world.query(Repair, Unit, Owner)) {
    if (!onTurn(time, entity, RETRY_TICKS) || world.has(entity, Converting) || world.has(entity, Boarding)) continue
    if (world.has(entity, Fetch)) continue
    const builds = world.get(entity, Builds)
    if (builds) {
      const site = builds.site as Entity
      if (!awaitsMaterials(sim, site) || willFetch(sim, entity, site)) continue
    } else if (world.has(entity, Path)) continue
    idle.push(entity)
  }
  if (!idle.length) return

  /** type — вид здания, которое строят: такой работе нужна зона строительства. Разбору и починке она не нужна. */
  const sites: { entity: Entity; work: Work; player: number; type?: BuildingType }[] = []
  for (const [entity, , site, owner] of world.query(Position, Site, Owner)) {
    // Ждущая материалов стройка добровольцев не зовёт: работы для них там нет.
    if (awaitsMaterials(sim, entity)) continue
    sites.push({ entity, work: workAt(sim, entity)!, player: owner.player, type: site.demolish ? undefined : site.type })
  }
  for (const entity of sim.paving.unfinished()) {
    const owner = world.get(entity, Owner)
    if (owner) sites.push({ entity, work: workAt(sim, entity)!, player: owner.player })
  }
  for (const [entity, , , owner] of world.query(Dig, Position, Owner)) {
    const work = workAt(sim, entity)
    if (work) sites.push({ entity, work, player: owner.player })
  }
  for (const [entity, , , owner] of world.query(Upgrade, Position, Owner)) {
    const work = workAt(sim, entity)
    if (work?.kind === 'upgrade') sites.push({ entity, work, player: owner.player })
  }
  // Считается недёшево, поэтому только если есть что чинить, и один раз.
  let overbuilt: Set<Entity> | undefined
  const damaged: Entity[] = []
  for (const [entity, health] of world.query(Health, Position, Owner)) if (health.value < health.max) damaged.push(entity)
  for (const entity of damaged) {
    // За едущим юнитом сами не гоняются: встанет — починят. К тому, по кому бьют, тоже не едут: переждут бой.
    if (!isRepairable(sim, entity) || world.has(entity, Path) || underFire(sim, entity)) continue
    if (world.has(entity, Building) && (overbuilt ??= overbuiltPlants(sim)).has(entity)) continue
    sites.push({ entity, work: workAt(sim, entity)!, player: ownerOf(sim, entity) })
  }
  /** Зона нужна только стройке; считается раз на игрока и только если до неё дошло дело. */
  const open = new Map<Entity, boolean>()
  for (const builder of idle) {
    const position = world.get(builder, Position)!
    const player = ownerOf(sim, builder)
    let best: Entity | undefined
    let bestDistance = WORK_RADIUS
    for (const site of sites) {
      if (site.player !== player || site.entity === builder) continue
      const distance = distanceTo(site.work, position.x, position.y)
      if (distance > bestDistance) continue
      let workable = open.get(site.entity)
      if (workable === undefined) {
        const { type, work } = site
        workable = type === undefined || !outOfControl(sim, player, type, work.x, work.y)
        open.set(site.entity, workable)
      }
      if (!workable) continue
      best = site.entity
      bestDistance = distance
    }
    if (best !== undefined) assignBuilders(sim, player, best, [builder], false)
  }
}

function assignWork(sim: Sim) {
  const { world, time } = sim
  // Состав мира меняется после обхода.
  const free: Entity[] = []
  const late: { builder: Entity; work: Work }[] = []

  for (const [entity, position, , builds, repair] of world.query(Position, Unit, Builds, Repair)) {
    const site = builds.site as Entity
    const work = isOwn(sim, ownerOf(sim, entity), site) ? workAt(sim, site) : undefined
    if (!work) {
      free.push(entity)
      continue
    }
    // Едущий за материалом к стройке не рвётся: вернётся с грузом сам.
    if (world.has(entity, Path) || world.has(entity, Fetch)) continue
    const distance = distanceTo(work, position.x, position.y)
    if (distance > repair.radius) {
      // Не доехал или его оттеснили. Пробует снова не каждый тик: поиск пути недёшев; к работе, к которой не подъехать,
      // — всё реже, как грузовик к недоступному зданию (см. seekDue).
      if (onTurn(time, entity, RETRY_TICKS << Math.min(builds.misses, MAX_BACKOFF))) late.push({ builder: entity, work })
    }
  }

  for (const entity of free) {
    world.remove(entity, Builds)
    if (!world.has(entity, Fetch)) world.remove(entity, Path)
  }
  for (const { builder, work } of late) {
    const builds = world.get(builder, Builds)!
    builds.misses = approachWork(sim, builder, work) ? 0 : builds.misses + 1
  }
  volunteer(sim)
}

export function construct(sim: Sim) {
  assignWork(sim)
  for (const [entity, amount] of workDone(sim)) applyWork(sim, entity, amount)
}

function applyWork(sim: Sim, entity: Entity, count: number) {
  const { world, time } = sim
  const dig = world.get(entity, Dig)
  if (dig) {
    dig.work += count
    if (dig.work >= workTicks(dig.cost, time.step)) finishDig(sim, entity)
    return
  }
  const pave = world.get(entity, Pave)
  if (pave?.remove) {
    pave.work -= count * DEMOLISH_SPEED
    if (pave.work > 0) return
    // Разобрали: покрытие уходит с тайла вместе с работой.
    const { x, y } = world.get(entity, Position)!
    sim.paving.lift(x, y)
    world.destroy(entity)
    return
  }
  if (pave) {
    const { x, y } = world.get(entity, Position)!
    pave.work += count
    if (pave.work < workTicks(paveCost(sim, pave.kind, x, y), time.step)) return
    pave.done = true
    settlePave(sim, entity)
    return
  }
  const site = world.get(entity, Site)
  const raised = upgradeAt(sim, entity)
  if (raised) {
    raised.upgrade.progress += count
    if (raised.upgrade.progress < workTicks(raised.cost, time.step)) return
    world.remove(entity, Upgrade)
    raised.building.level++
    applyLevel(world, entity)
    return
  }
  if (!site) {
    // Починка идёт быстрее стройки и оплачивается по мере работы; кончились кредиты — стоит.
    const health = world.get(entity, Health)
    const work = workAt(sim, entity)
    if (!health || !work || underFire(sim, entity)) return
    const gain = Math.min(health.max - health.value, (count * sim.rules.repairSpeed) / workTicks(work.cost, time.step))
    const price = gain * work.cost * sim.rules.repairCost
    if (price <= 0 || spend(sim, ownerOf(sim, entity), price)) health.value += gain
    return
  }
  const position = world.get(entity, Position)!
  const player = ownerOf(sim, entity)
  if (site.demolish) {
    const before = site.undo ? standingProgress(sim, entity) : site.progress
    site.progress = before - count * DEMOLISH_SPEED
    // Отменённая стройка возвращает уплаченное за снятую долю, как платили за построенную, — по ходу.
    if (site.undo) {
      const total = siteTicks(site.type, time.step)
      const standing = Math.max(0, site.progress)
      earn(sim, player, ((before - standing) / total) * BUILDINGS[site.type].cost)
      const health = world.get(entity, Health)!
      health.value = health.max * standing / total
    }
    if (site.progress > 0) return
    if (site.undo) {
      dropCargo(sim, entity)
      world.destroy(entity)
      return
    }
    addCredits(sim, player, refundOf(site.type, world.get(entity, Building)?.level))
    // Оплаченное вперёд — очередь юнитов и закупка с орбиты — возвращается целиком, как при отмене.
    refundQueue(sim, player, entity)
    refundPurchase(sim, player, entity)
    // Что лежало на складе здания, остаётся на земле.
    dropCargo(sim, entity)
    world.destroy(entity)
    return
  }
  if (outOfControl(sim, player, site.type, position.x, position.y)) return
  if (!world.has(entity, Building)) {
    // Выгонять пробуют не каждый тик: поиск пути недёшев.
    if (!clearSite(sim, entity, onTurn(time, entity, RETRY_TICKS))) return
    world.add(entity, newBuilding(world, site.type))
    // Стройка давит брошенный под ней груз.
    clearDrops(sim, position.x, position.y, BUILDINGS[site.type].width, BUILDINGS[site.type].height)
    const durability = durabilityOf(sim, site.type, position.x, position.y)
    world.add(entity, Health({ value: durability * SITE_FLOOR, max: durability }))
  }
  // Прочность недостроенного — доля построенного: урон откатывает стройку, и разбитое строят и оплачивают заново.
  const total = siteTicks(site.type, time.step)
  const health = world.get(entity, Health)!
  site.progress = Math.min(site.progress, (total * health.value) / health.max)
  // Дальше привезённых материалов стройка не идёт. Фундамент под основанием меняет скорость стройки. Платят по ходу:
  // за каждую построенную долю — та же доля цены; кончились кредиты — стройка стоит.
  const speed = buildSpeed(sim, site.type, position.x, position.y)
  const reached = Math.min(site.progress + count * speed, total * materialShare(sim, entity))
  if (reached > site.progress && spend(sim, player, ((reached - site.progress) / total) * BUILDINGS[site.type].cost)) site.progress = reached
  health.value = Math.max(health.value, health.max * Math.max(SITE_FLOOR, site.progress / total))
  // Доли работы складываются с погрешностью: 399,99999999999966 из 400 — уже готово.
  if (site.progress < total - 1e-9) return
  site.progress = total
  health.value = health.max
  world.remove(entity, Site)
  // Материалы ушли в здание; склад у готового здания свой.
  world.remove(entity, Inventory)
  if (buildingSpec(site.type).produces) world.add(entity, Producer)
  equip(world, entity, site.type)
  reward(sim, player, site.type)
  sim.events.push({ type: 'built', entity, player, building: site.type, x: position.x, y: position.y })
}
