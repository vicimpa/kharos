import type { Entity } from '@kharos/ecs'
import { tileKey } from '@kharos/shared/terrain'
import { BUILDINGS, CORE, applyLevel, buildingSpec, canPlace, durabilityOf, equip, isUnlocked, newBuilding, siteAt, upgradeSpent, type BuildingSpec, type BuildingType } from './buildings'
import { NONE, isOwn, onTurn, ownerOf, turnToward, wrap } from './common'
import { Building, Builds, Converting, Dig, Fetch, Health, Inventory, Owner, Path, Pave, Position, Producer, Repair, Site, Trade, Unit, Upgrade } from './components'
import { willFetch } from './fetching'
import { digAt, finishDig } from './earthworks'
import { reserveLeft } from './deposits'
import { entriesOf, totalOf } from './resources'
import { addCredits, creditsOf, earn, reward, spend } from './economy'
import { overbuiltPlants, powerSupply } from './income'
import type { Sim } from './sim'
import {
  PAVE_LIMIT, approachWork, assignBuilders, awaitsMaterials, buildSpeed, distanceTo, isRepairable, materialShare,
  paveCost, siteTicks, upgradeAt, workAt, workTicks, type Work,
} from './worksites'
import { settlePave } from './paved'
import { clearDrops, dropCargo } from './drops'
import { inCircles, inForeignZone, zoneOf } from './zones'
import { carrierOf, turnerOf } from './turrets'
import { cancelUpgrade } from './upgrades'
import { refundQueue } from './production'
import { buyPrice, refundPurchase } from './trade'
import { UNITS, clearGround, unitsIn } from './units'
import { REPAIR_COST } from '@kharos/data/rules'

export { awaitsMaterials, canRepair, materialShare, siteTicks, upgradeTicks } from './worksites'

/** С какого расстояния до основания свободный строитель сам берётся за стройку или разбор, в тайлах. */
export const WORK_RADIUS = 10
/** Раз во сколько тиков юнит, не дошедший до здания, пробует подъехать снова. */
const RETRY_TICKS = 20
/** Самая долгая отсрочка подъезда строителя после промахов — в RETRY_TICKS: 2^5, около полуминуты. */
const MAX_BACKOFF = 5

/** Попадает ли центр основания здания с левым верхним углом в (x, y) в зону строительства игрока. */
function inControl(sim: Sim, player: number, type: BuildingType, x: number, y: number) {
  const { width, height } = BUILDINGS[type]
  return inCircles(zoneOf(sim, player), x + width / 2, y + height / 2)
}

/**
 * Нужна ли зданию своя зона строительства: здание с собственной зоной её не требует — оно начинает новую,
 * а оборонительные постройки и трубы ставят и вовсе где угодно, лишь бы не в чужой зоне.
 */
function needsZone(type: BuildingType) {
  const { zone, defense, pipe } = buildingSpec(type)
  return zone === undefined && !defense && !pipe
}

/** Стоит ли стройка здесь без зоны: здание её требует, а в зоне игрока его нет. Фундамент зону не заменяет. */
const outOfControl = (sim: Sim, player: number, type: BuildingType, x: number, y: number) =>
  needsZone(type) && !inControl(sim, player, type, x, y)

/**
 * Может ли игрок заложить здесь здание: вид строится строителями, место годится, лежит в своей зоне строительства
 * и не задевает чужую. Своей зоны не требуют здание с собственной зоной (оно начинает новую) и оборонительные
 * постройки: их ставят и вне своих зон, но по-прежнему не в чужих.
 */
export function canBuild(sim: Sim, player: number, type: BuildingType, x: number, y: number) {
  if (!isUnlocked(sim, player, type) || !canPlace(sim, type, x, y)) return false
  const { width, height }: BuildingSpec = BUILDINGS[type]
  if (inForeignZone(sim, player, x, y, width, height)) return false
  // Шахта встаёт ровно на месторождение, в котором ещё что-то есть.
  if (buildingSpec(type).extract && reserveLeft(sim, x, y) <= 0) return false
  return !outOfControl(sim, player, type, x, y)
}

// Числа ремонта по умолчанию — данные (@kharos/data/rules); стройка отдаёт их и дальше, как раньше.
export { REPAIR_COST, REPAIR_PAUSE, REPAIR_SPEED } from '@kharos/data/rules'

/** Попадали ли по этому в последние repairPause секунд: по такому не работают и к нему не едут. */
function underFire(sim: Sim, entity: Entity) {
  const health = sim.world.get(entity, Health)
  if (!health || health.hit < 0) return false
  return sim.time.tick - health.hit < sim.rules.repairPause / sim.time.step
}

/** Сколько кредитов стоит дочинить объект до его max; share — доля цены за починку от нуля до обычной единицы. */
export const repairCostOf = (cost: number, health: number, share = REPAIR_COST, max = 1) => Math.ceil(cost * share * (max - health))

/**
 * Первая своя работа на тайлах (x и y подряд): стройка, разбор или покрытие, которое кладут или снимают.
 * undefined — работы там нет. К ней посылают строителей после укладки протяжкой.
 */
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

/** Стоят ли на основании ещё не начатой площадки юниты: пока они там, стройка не начнётся. */
export function isSiteBlocked(sim: Sim, site: Entity) {
  const { world } = sim
  const position = world.get(site, Position)
  const work = world.get(site, Site)
  if (!position || !work || world.has(site, Building)) return false
  return unitsIn(sim, position.x, position.y, BUILDINGS[work.type].width, BUILDINGS[work.type].height).length > 0
}

/**
 * Освобождает основание площадки перед началом стройки и говорит, свободно ли оно. Свои стоящие юниты
 * с evict уходят сами — и строители тоже; тех, кто едет, не трогают: проедут. Чужих остаётся только ждать.
 */
function clearSite(sim: Sim, site: Entity, evict: boolean) {
  const { world } = sim
  const { x, y } = world.get(site, Position)!
  const { width, height } = BUILDINGS[world.get(site, Site)!.type]
  return clearGround(sim, ownerOf(sim, site), x, y, width, height, evict)
}

/** Своя стройка: площадка или недостроенное здание игрока. */
const isOwnSite = (sim: Sim, player: number, site: Entity) =>
  sim.world.has(site, Site) && isOwn(sim, player, site)

/** Сколько ещё предстоит заплатить за построение этого здания. */
function remainingCost(type: BuildingType, progress: number, step: number) {
  return BUILDINGS[type].cost * Math.max(0, 1 - progress / siteTicks(type, step))
}

/** Баланс после оплаты всех заложенных строек. Отрицательный остаток показывает нехватку кредитов. */
export function freeCredits(sim: Sim, player: number) {
  let owed = 0
  for (const [, site, owner] of sim.world.query(Site, Owner)) {
    if (owner.player !== player || site.demolish) continue
    owed += remainingCost(site.type, site.progress, sim.time.step)
  }
  return creditsOf(sim, player) - owed
}

/**
 * Своим стройкам каких не хватит кредитов на счету: кредиты раздаются стройкам по порядку закладки, каждой — на остаток
 * её цены, и кому не досталось, те ждут кредитов. Доход приносит кредит, а стройка тут же его тратит, поэтому счёт
 * прыгает между нулём и единицей; такая раздача от этого не мигает. Разбор не платит и не в счёт.
 */
export function sitesShortOfCredits(sim: Sim, player: number) {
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
  // Материалы привезут грузовики: площадка заказывает их у своей зоны, см. logistics.ts.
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
export function wallStroke(sim: Sim, player: number, tiles: readonly number[], type: 'wall' | 'gate' = 'wall'): boolean[] {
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

/**
 * Отменяет стройку. Площадка, к которой строитель ещё не приступил, исчезает сразу: за неё ничего не уплачено.
 * Недостроенное здание не исчезает, а разбирается, как готовое (undo): строители снимают построенное, и уплаченное
 * за него возвращается по ходу разбора (разбитое врагом не возвращается). Отмена разбора готового здания оставляет
 * его целым: денег за него ещё не выдавали. Разбор отменённой стройки не отменить: недострой не может стать целым.
 */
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

/**
 * Убирает стройку сразу, без разбора: возвращается цена построенной доли (уплачено за неё было столько же; разбитое
 * врагом не возвращается), привезённые материалы остаются на земле. Так уходит стройка трубы, вместо которой кладут
 * другую: тайл нужен сейчас же.
 */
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
export function prepaidOf(sim: Sim, entity: Entity) {
  let paid = 0
  for (const unit of sim.world.get(entity, Producer)?.queue ?? []) paid += UNITS[unit].cost
  const order = sim.world.get(entity, Trade)
  if (order?.buy) paid += order.wanted * buyPrice(order.resource)
  return paid
}

/** Может ли игрок разобрать здание: оно своё, готовое и не главное — главное сворачивают в MCV. */
export function canDemolish(sim: Sim, player: number, building: Entity) {
  const { world } = sim
  const type = world.get(building, Building)?.type
  if (type === undefined || type === CORE) return false
  return isOwn(sim, player, building) && !world.has(building, Site) && !world.has(building, Converting)
}

/**
 * Назначает готовое здание под разбор и посылает к нему строителей. Разбирают его строители — так же, как строят,
 * только быстрее; часть цены возвращается, когда здание разобрано до конца. С этого момента здание не работает
 * и зону не расширяет. Зона строительства для разбора не нужна — так можно забрать хоть что-то за здание,
 * оставшееся без главного.
 */
export function demolish(sim: Sim, player: number, building: Entity, builders: Entity[]) {
  if (!canDemolish(sim, player, building)) return false
  // Недоделанное улучшение разбор отменяет: его цена возвращается целиком.
  cancelUpgrade(sim, player, building)
  const { type } = sim.world.get(building, Building)!
  sim.world.add(building, Site({ type, progress: siteTicks(type, sim.time.step), demolish: true }))
  assignBuilders(sim, player, building, builders)
  return true
}

/**
 * Свободные строители сами берутся за работу поблизости: каждый идёт на ближайшую свою стройку, разбор
 * или к повреждённому зданию или стоящему юниту не дальше WORK_RADIUS. Электростанцию зоны, где потребителей больше,
 * чем потянули бы и целые станции, сами не чинят: починка только жгла бы кредиты; по приказу игрока — чинят. Стройку вне зоны не берут — она всё равно стоит. Строитель проверяет окрестности
 * не каждый тик, а раз в RETRY_TICKS, причём каждый в свой тик.
 */
function volunteer(sim: Sim) {
  const { world, time } = sim
  const idle: Entity[] = []
  for (const [entity] of world.query(Repair, Unit, Owner)) {
    if (!onTurn(time, entity, RETRY_TICKS) || world.has(entity, Converting)) continue
    // Стройка, которая ждёт материалов, строителя не держит: он берётся за другую работу, а вернётся, когда подвезут. Если
    // только материал не везёт он сам или взять его есть где, — тогда он поедет за ним, см. fetching.ts.
    if (world.has(entity, Fetch)) continue
    const builds = world.get(entity, Builds)
    if (builds ? !awaitsMaterials(sim, builds.site as Entity) || willFetch(sim, entity, builds.site as Entity) : world.has(entity, Path)) continue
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

/** Ремонтник from работает над to: строит, чинит или, если demolish, разбирает. */
export interface RepairLink {
  from: Entity
  to: Entity
  /** Сколько работы за тик он вкладывает. */
  rate: number
  demolish: boolean
  /** Откуда и куда тянется работа, в тайлах: центр ремонтника и ближняя к нему точка цели. */
  fromX: number
  fromY: number
  toX: number
  toY: number
  /** Смотрит ли ремонтник на цель: работает он, только глядя на неё. Здание смотрит во все стороны. */
  aimed: boolean
}

/** На сколько тайлов вглубь основания здания приходится точка, над которой работает ремонтник. */
const WORK_INSET = 0.4
/** Насколько точно юнит-ремонтник должен смотреть на цель, чтобы работать, в радианах. */
const REPAIR_AIM = 0.2

/**
 * Работающие ремонтные станции (BuildingSpec.repair): готовые, не выключенные и с энергией. share — доля энергии
 * зоны, с которой станция работает; центр — середина здания.
 */
export function repairStations(sim: Sim) {
  const { world } = sim
  const stations: { entity: Entity; player: number; x: number; y: number; radius: number; share: number }[] = []
  let supply: ReadonlyMap<Entity, number> | undefined
  for (const [entity, repair, building, position, owner] of world.query(Repair, Building, Position, Owner)) {
    if (world.has(entity, Site)) continue
    // Выключенный потребитель и потребитель вне сети в долях энергии не значатся; здание без расхода работает всегда.
    const share = (buildingSpec(building.type).power ?? 0) < 0 ? ((supply ??= powerSupply(sim)).get(entity) ?? 0) : 1
    if (share <= 0) continue
    const { width, height } = BUILDINGS[building.type]
    stations.push({ entity, player: owner.player, x: position.x + width / 2, y: position.y + height / 2, radius: repair.radius, share })
  }
  return stations
}

/** Смотрит ли ремонтник на то, над чем работает. */
function isAimed(sim: Sim, link: RepairLink) {
  const turner = turnerOf(sim, link.from)
  if (!turner) return true
  return Math.abs(wrap(Math.atan2(link.toY - link.fromY, link.toX - link.fromX) - turner.body.facing)) <= REPAIR_AIM
}

/**
 * Над чем сейчас работает каждый ремонтник. Работа у него одна: та, к которой его послали, если он до неё дотягивается,
 * а иначе — ближайшая из тех, до которых дотягивается и которые не стоят.
 */
export function repairLinks(sim: Sim): RepairLink[] {
  const { world } = sim
  const links: RepairLink[] = []
  const repairers: { entity: Entity; player: number; x: number; y: number; radius: number; rate: number; site?: number; carrier: Entity; station: boolean }[] = []
  for (const [entity, repair, position, owner] of world.query(Repair, Position, Owner)) {
    // На ходу, разворачиваясь и недостроенным не работают; турель — работает и на ходу носителя.
    if (world.has(entity, Path) || world.has(carrierOf(sim, entity), Converting) || world.has(entity, Site) || world.has(entity, Building)) continue
    repairers.push({ entity, player: owner.player, x: position.x, y: position.y, radius: repair.radius, rate: repair.rate, site: world.get(entity, Builds)?.site, carrier: carrierOf(sim, entity), station: false })
  }
  for (const station of repairStations(sim)) {
    const repair = world.get(station.entity, Repair)!
    repairers.push({ ...station, rate: repair.rate * station.share, carrier: station.entity, station: true })
  }
  if (!repairers.length) return links

  const targets: { entity: Entity; work: Work; player: number; ordered: boolean }[] = []
  let overbuilt: Set<Entity> | undefined
  function addTarget(entity: Entity, player: number, kind?: Work['kind']) {
    const work = workAt(sim, entity)
    if (!work || (kind && work.kind !== kind)) return
    // Перегруженную электростанцию чинят только по приказу. Её улучшение доступно и свободным строителям.
    const ordered = work.kind === 'repair' && world.has(entity, Building) && (overbuilt ??= overbuiltPlants(sim)).has(entity)
    targets.push({ entity, work, player, ordered })
  }
  for (const [entity, , , owner] of world.query(Site, Position, Owner)) addTarget(entity, owner.player)
  for (const entity of sim.paving.unfinished()) {
    const owner = world.get(entity, Owner)
    if (owner) addTarget(entity, owner.player)
  }
  for (const [entity, , , owner] of world.query(Dig, Position, Owner)) addTarget(entity, owner.player)
  for (const [entity, health, , owner] of world.query(Health, Position, Owner)) {
    // Посланный к повреждённой цели строитель пережидает обстрел.
    if (health.value < health.max && !underFire(sim, entity)) addTarget(entity, owner.player, 'repair')
  }
  for (const [entity, , , owner] of world.query(Upgrade, Position, Owner)) addTarget(entity, owner.player, 'upgrade')
  const stalled = new Map<Entity, boolean>()
  const stands = (entity: Entity) => {
    let value = stalled.get(entity)
    if (value === undefined) stalled.set(entity, (value = isStalled(sim, entity)))
    return value
  }

  for (const repairer of repairers) {
    let best: (typeof targets)[number] | undefined
    let bestDistance = Infinity
    for (const target of targets) {
      // Себя и свой носитель ремонтник не чинит.
      if (target.player !== repairer.player || target.entity === repairer.carrier) continue
      // Станция только чинит: стройки, покрытия, разбор и улучшения — работа строителя.
      if (repairer.station && target.work.kind !== 'repair') continue
      if (target.ordered && repairer.site !== target.entity) continue
      const distance = distanceTo(target.work, repairer.x, repairer.y)
      if (distance > repairer.radius) continue
      // Посланный к работе занят ею, остальное подождёт.
      if (repairer.site === target.entity) {
        best = target
        break
      }
      if (distance < bestDistance && !stands(target.entity)) {
        best = target
        bestDistance = distance
      }
    }
    if (!best) continue
    const { work } = best
    const insetX = Math.min(WORK_INSET, work.width / 2)
    const insetY = Math.min(WORK_INSET, work.height / 2)
    const link: RepairLink = {
      from: repairer.entity, to: best.entity, rate: repairer.rate, demolish: work.kind === 'demolition', fromX: repairer.x, fromY: repairer.y,
      toX: Math.min(work.x + work.width - insetX, Math.max(work.x + insetX, repairer.x)),
      toY: Math.min(work.y + work.height - insetY, Math.max(work.y + insetY, repairer.y)),
      aimed: false,
    }
    link.aimed = isAimed(sim, link)
    links.push(link)
  }
  return links
}

/**
 * Стоит ли работа, хотя ремонтник до неё дотянулся: стройка вне зоны строительства, с юнитами на ещё пустой
 * площадке или без материалов, а починка — без кредитов.
 */
function isStalled(sim: Sim, entity: Entity) {
  const { world } = sim
  // Покрытие и улучшение оплачены сразу и ничего не ждут.
  if (world.has(entity, Pave) || world.has(entity, Dig) || upgradeAt(sim, entity)) return false
  const site = world.get(entity, Site)
  // Бесплатная починка не стоит и без кредитов.
  if (!site) return sim.rules.repairCost > 0 && creditsOf(sim, ownerOf(sim, entity)) <= 0
  if (site.demolish) return false
  const { x, y } = world.get(entity, Position)!
  if (outOfControl(sim, ownerOf(sim, entity), site.type, x, y)) return true
  return isSiteBlocked(sim, entity) || awaitsMaterials(sim, entity)
}

/** Работы, которые идут прямо сейчас: их клиент показывает лучом от ремонтника к цели. */
export function activeRepairs(sim: Sim): RepairLink[] {
  return repairLinks(sim).filter((link) => link.aimed && !isStalled(sim, link.to))
}

/**
 * Работа за этот тик: ремонтник поворачивается к своей цели и, если уже смотрит на неё, вкладывает в неё работу.
 * Возвращает, сколько работы досталось каждой стройке и каждому повреждённому зданию или юниту.
 */
function workDone(sim: Sim) {
  const { world, time } = sim
  const done = new Map<Entity, number>()
  for (const [, repair] of world.query(Repair)) repair.target = NONE
  for (const link of repairLinks(sim)) {
    world.get(link.from, Repair)!.target = link.to
    const turner = turnerOf(sim, link.from)
    // За работой юнит или турель поворачивается к ней — и юнит светит на неё фарами.
    if (turner) turner.body.facing = turnToward(turner.body.facing, Math.atan2(link.toY - link.fromY, link.toX - link.fromX), turner.turn * time.step)
    if (isAimed(sim, link)) done.set(link.to, (done.get(link.to) ?? 0) + link.rate)
  }
  return done
}

/**
 * Раз в тик: ремонтники (Repair) вкладывают работу во всё своё, до чего дотягиваются, — чем их больше, тем быстрее.
 * Стройку строят, здание под разбор разбирают, повреждённое здание или юнит — чинят, здание с заказанным улучшением
 * поднимают на уровень; ремонтником может быть и юнит, и здание. Строитель сам подъезжает к своей работе (Builds), а дальше работает как любой ремонтник.
 * С первым тиком работы площадка становится недостроенным зданием и занимает тайлы. Пока на ней стоят юниты,
 * работа не начинается: свои с неё уходят, чужих ждут.
 * Стройка вне радиуса контроля (главное здание свернули) стоит, пока контроль не вернётся; оборонительным
 * постройкам контроль не нужен, их стройка не встаёт.
 */
export function construct(sim: Sim) {
  const { world, time } = sim
  // Состав мира меняется после обхода.
  const free: Entity[] = []
  const late: { builder: Entity; work: Work }[] = []

  for (const [entity, position, , builds, repair] of world.query(Position, Unit, Builds, Repair)) {
    const site = builds.site as Entity
    const work = workAt(sim, site)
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

  for (const entity of free) world.remove(entity, Builds)
  for (const { builder, work } of late) {
    const builds = world.get(builder, Builds)!
    builds.misses = approachWork(sim, builder, work) ? 0 : builds.misses + 1
  }
  volunteer(sim)

  const workers = workDone(sim)
  for (const [entity, count] of workers) {
    const dig = world.get(entity, Dig)
    if (dig) {
      dig.work += count
      if (dig.work >= workTicks(dig.cost, time.step)) finishDig(sim, entity)
      continue
    }
    const pave = world.get(entity, Pave)
    if (pave?.remove) {
      pave.work -= count * DEMOLISH_SPEED
      if (pave.work > 0) continue
      // Разобрали: покрытие уходит с тайла вместе с работой.
      const { x, y } = world.get(entity, Position)!
      sim.paving.lift(x, y)
      world.destroy(entity)
      continue
    }
    if (pave) {
      const { x, y } = world.get(entity, Position)!
      pave.work += count
      if (pave.work < workTicks(paveCost(sim, pave.kind, x, y), time.step)) continue
      pave.done = true
      settlePave(sim, entity)
      continue
    }
    const site = world.get(entity, Site)
    const raised = upgradeAt(sim, entity)
    if (raised) {
      raised.upgrade.progress += count
      if (raised.upgrade.progress < workTicks(raised.cost, time.step)) continue
      world.remove(entity, Upgrade)
      raised.building.level++
      applyLevel(world, entity)
      continue
    }
    if (!site) {
      // Починка идёт быстрее стройки и оплачивается по мере работы; кончились кредиты — стоит.
      const health = world.get(entity, Health)
      const work = workAt(sim, entity)
      if (!health || !work || underFire(sim, entity)) continue
      const gain = Math.min(health.max - health.value, (count * sim.rules.repairSpeed) / workTicks(work.cost, time.step))
      const price = gain * work.cost * sim.rules.repairCost
      if (price <= 0 || spend(sim, ownerOf(sim, entity), price)) health.value += gain
      continue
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
      if (site.progress > 0) continue
      if (site.undo) {
        dropCargo(sim, entity)
        world.destroy(entity)
        continue
      }
      addCredits(sim, player, refundOf(site.type, world.get(entity, Building)?.level))
      // Оплаченное вперёд — очередь юнитов и закупка с орбиты — возвращается целиком, как при отмене.
      refundQueue(sim, player, entity)
      refundPurchase(sim, player, entity)
      // Что лежало на складе здания, остаётся на земле.
      dropCargo(sim, entity)
      world.destroy(entity)
      continue
    }
    if (outOfControl(sim, player, site.type, position.x, position.y)) continue
    if (!world.has(entity, Building)) {
      // Выгонять пробуют не каждый тик: поиск пути недёшев.
      if (!clearSite(sim, entity, onTurn(time, entity, RETRY_TICKS))) continue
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
    if (site.progress < total - 1e-9) continue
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
}
