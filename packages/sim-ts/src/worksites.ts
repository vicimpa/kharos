import type { Entity } from '@kharos/ecs'
import { Terrain, terrainAt, tileKey } from '@kharos/shared/terrain'
import { BUILDINGS, BUILD_RATE, buildingSpec, siteAt, upgradeCost, type BuildingType } from './buildings'
import { isOwn, rectDistance } from './common'
import { Building, Builds, Converting, Dig, Fetch, Health, Inventory, Path, Pave, Position, Repair, Site, Unit, Upgrade } from './components'
import { digArea } from './earthworks'
import { amountOf } from './inventory'
import { MATERIAL_EPSILON } from './cargoRequests'
import { isPaved, type PaveKind } from './paved'
import { entriesOf } from './resources'
import type { Sim } from './sim'
import { UNITS, isWalkable, orderMove, standingUnits } from './units'

/**
 * Что может сделать строитель на выбранной площадке, сколько займёт работа и откуда до неё достанет луч.
 * Эти правила используют и приказ игрока, и самостоятельный выбор работы, и доставка материалов.
 */

/** Сколько тиков работы одного строителя нужно на то, что стоит cost кредитов. */
export const workTicks = (cost: number, step: number) => Math.round(cost / BUILD_RATE / step)

/** Сколько тиков работы одного строителя нужно на здание. */
export const siteTicks = (type: BuildingType, step: number) => workTicks(BUILDINGS[type].cost, step)

/** Цена тайла фундамента. */
export const FOUNDATION_COST = 15
/** Цена тайла дороги. */
export const ROAD_COST = 5
/** Цена тайла моста — дороги по болоту. */
export const BRIDGE_COST = 20
/** Во сколько раз быстрее строится здание на фундаменте на скале. */
const FOUNDATION_ROCK = 2
/** Скорость стройки на фундаменте на песке — доля скорости на голой скале. */
const FOUNDATION_SAND = 0.8
/** Сколько тайлов можно заложить одной командой. */
export const PAVE_LIMIT = 400

/** Что стоит тайл покрытия: дорога по болоту — мост — дороже. */
export function paveCost(sim: Sim, kind: PaveKind, x: number, y: number) {
  if (kind === 'foundation') return FOUNDATION_COST
  return terrainAt(sim.land, x, y) === Terrain.Swamp ? BRIDGE_COST : ROAD_COST
}

/**
 * Во сколько раз быстрее голой скалы строится здание на этом месте: по самому медленному тайлу основания.
 * Фундамент на скале ускоряет, на песке — разрешает стройку, но чуть медленнее скалы.
 */
export function buildSpeed(sim: Sim, type: BuildingType, x: number, y: number) {
  const { width, height } = BUILDINGS[type]
  let speed = Infinity
  for (let tileY = y; tileY < y + height; tileY++) {
    for (let tileX = x; tileX < x + width; tileX++) {
      if (!isPaved(sim, 'foundation', tileX, tileY)) speed = Math.min(speed, 1)
      else speed = Math.min(speed, terrainAt(sim.land, tileX, tileY) === Terrain.Sand ? FOUNDATION_SAND : FOUNDATION_ROCK)
    }
  }
  return speed === Infinity ? 1 : speed
}

/**
 * Какую долю стройки позволяют привезённые материалы, от 0 до 1: строить дальше привезённого нельзя.
 * Здание без материалов строится целиком.
 */
export function materialShare(sim: Sim, site: Entity) {
  const { world } = sim
  const type = world.get(site, Site)?.type
  const materials = type === undefined ? undefined : buildingSpec(type).materials
  const inventory = world.get(site, Inventory)
  if (!materials || !inventory) return 1
  // Луч переносит груз долями. Нехватку в пределах погрешности стройка и заявки считают нулевой.
  return Math.min(1, ...entriesOf(materials).map(([resource, amount]) => {
    const have = amountOf(inventory, resource)
    return have >= amount - MATERIAL_EPSILON ? 1 : have / amount
  }))
}

/** Стройка дошла до того, что позволяют привезённые материалы, и ждёт подвоза. */
export function awaitsMaterials(sim: Sim, site: Entity) {
  const work = sim.world.get(site, Site)
  if (!work || work.demolish) return false
  // Всё привезено — ждать нечего, даже если до конца осталась крошка счёта: иначе к такой стройке не пошёл бы никто.
  const share = materialShare(sim, site)
  return share < 1 && work.progress >= siteTicks(work.type, sim.time.step) * share - 1e-9
}

/**
 * Можно ли это чинить: готовое повреждённое здание или повреждённый юнит, чья прочность чинится
 * (Health.repairable). Пехоту, например, не чинят — она поправляется сама, см. recover в combat.ts.
 */
export function isRepairable(sim: Sim, entity: Entity) {
  const { world } = sim
  // Нулевая скорость ремонта — ремонта нет вовсе: строители не едут чинить и не стоят без дела у разбитого.
  if (sim.rules.repairSpeed <= 0) return false
  const health = world.get(entity, Health)
  return !!health?.repairable && health.value < health.max && !world.has(entity, Site) && !world.has(entity, Converting)
}

/**
 * Улучшение, над которым здесь сейчас работают, и уровень, с которого здание поднимают. Повреждённое здание сначала
 * чинят, а здание под разбором не улучшают: тогда улучшения в работе нет.
 */
export function upgradeAt(sim: Sim, entity: Entity) {
  const { world } = sim
  const upgrade = world.get(entity, Upgrade)
  const building = world.get(entity, Building)
  if (!upgrade || !building || world.has(entity, Site) || isRepairable(sim, entity)) return undefined
  return { upgrade, building, cost: upgradeCost(building.type, building.level, upgrade.scale).credits }
}

/** Сколько тиков работы одного строителя нужно, чтобы поднять здание с уровня level на следующий. */
export const upgradeTicks = (type: BuildingType, level: number, step: number, scale = 1) => workTicks(upgradeCost(type, level, scale).credits, step)

/** Может ли игрок послать строителей чинить это здание или юнит. */
export const canRepair = (sim: Sim, player: number, entity: Entity) => isOwn(sim, player, entity) && isRepairable(sim, entity)

/** То, над чем работают строители: стройка, разбор или починка. */
export interface Work {
  kind: 'construction' | 'demolition' | 'repair' | 'upgrade'
  /** Прямоугольник основания в тайлах; у юнита — точка в его центре. */
  x: number
  y: number
  width: number
  height: number
  /** Радиус юнита; у здания ноль. */
  radius: number
  /** Цена того, что строят или чинят: из неё считаются время и цена работы. */
  cost: number
}

/** Над чем здесь работают строители: стройка, разбор, починка или улучшение; undefined — работы нет. */
export function workAt(sim: Sim, entity: Entity): Work | undefined {
  const { world } = sim
  const position = world.get(entity, Position)
  if (!position) return undefined
  const { x, y } = position
  const pave = world.get(entity, Pave)
  if (pave) {
    if (pave.done && !pave.remove) return undefined
    return { kind: pave.remove ? 'demolition' : 'construction', x, y, width: 1, height: 1, radius: 0, cost: paveCost(sim, pave.kind, x, y) }
  }
  const dig = world.get(entity, Dig)
  if (dig) {
    const area = digArea(sim, entity)
    return area && { kind: 'construction', ...area, radius: 0, cost: dig.cost }
  }
  const site = world.get(entity, Site)
  if (site) {
    const { width, height, cost } = BUILDINGS[site.type]
    return { kind: site.demolish ? 'demolition' : 'construction', x, y, width, height, radius: 0, cost }
  }
  if (isRepairable(sim, entity)) {
    const unit = world.get(entity, Unit)
    if (unit) {
      const { radius, cost } = UNITS[unit.type]
      return { kind: 'repair', x, y, width: 0, height: 0, radius, cost }
    }
    const building = world.get(entity, Building)
    if (building) {
      const { width, height, cost } = BUILDINGS[building.type]
      return { kind: 'repair', x, y, width, height, radius: 0, cost }
    }
  }
  const raised = upgradeAt(sim, entity)
  if (!raised) return undefined
  const { width, height } = BUILDINGS[raised.building.type]
  return { kind: 'upgrade', x, y, width, height, radius: 0, cost: raised.cost }
}

/** Расстояние от точки до края того, над чем работают, в тайлах; внутри основания — ноль. */
export const distanceTo = (work: Work, x: number, y: number) =>
  Math.max(0, rectDistance(work.x, work.y, work.width, work.height, x, y) - work.radius)

/** На сколько тайлов ближе своего радиуса встаёт ремонтник: с запасом на то, что юнит, которого он чинит, может сдвинуться. */
const APPROACH_MARGIN = 0.5

/**
 * Подводит ремонтника к работе ровно настолько, чтобы она попала в его радиус: на ближайший к нему свободный тайл,
 * откуда он до неё дотягивается. Вплотную ему не нужно. Если уже дотягивается — остаётся где стоит.
 * claimed — тайлы, уже розданные другим этим же приказом: иначе все поехали бы в один и толкались бы там.
 * Возвращает, доведёт ли его путь до работы: false — к ней не подъехать.
 */
export function approachWork(sim: Sim, builder: Entity, work: Work, claimed = new Set<number>()) {
  const { world } = sim
  const position = world.get(builder, Position)!
  const repair = world.get(builder, Repair)
  if (!repair) return false
  if (distanceTo(work, position.x, position.y) <= repair.radius) return true
  const reach = Math.max(0, repair.radius - APPROACH_MARGIN)
  const taken = standingUnits(sim, new Set([builder]), UNITS[world.get(builder, Unit)!.type].radius)
  const span = Math.ceil(reach + work.radius)
  let best: { x: number; y: number } | undefined
  let bestDistance = Infinity
  for (let y = Math.floor(work.y) - span; y <= Math.floor(work.y + work.height) + span; y++) {
    for (let x = Math.floor(work.x) - span; x <= Math.floor(work.x + work.width) + span; x++) {
      const distance = Math.hypot(x + 0.5 - position.x, y + 0.5 - position.y)
      if (distance >= bestDistance) continue
      // Само основание займёт здание.
      const edge = distanceTo(work, x + 0.5, y + 0.5)
      if (edge > reach || (work.width > 0 && edge === 0)) continue
      const key = tileKey(x, y)
      if (claimed.has(key) || taken.has(key) || !isWalkable(sim, x, y)) continue
      // На площадке не встают: оттуда строителя попросят, как только там начнут строить.
      if (siteAt(sim, x, y) !== undefined) continue
      best = { x, y }
      bestDistance = distance
    }
  }
  if (!best) return false
  claimed.add(tileKey(best.x, best.y))
  orderMove(sim, builder, best.x, best.y)
  const points = world.get(builder, Path)?.points
  return !!points?.length && distanceTo(work, points[points.length - 2], points[points.length - 1]) <= repair.radius
}

/**
 * Посылает строителей игрока на его стройку, разбор или к повреждённому зданию или юниту — чинить.
 * Юниты без Repair и чужие из списка выбрасываются; сам себя ремонтник не чинит.
 */
export function assignBuilders(sim: Sim, player: number, site: Entity, units: Entity[], ordered = true) {
  const { world } = sim
  if (!isOwn(sim, player, site)) return false
  const work = workAt(sim, site)
  if (!work) return false
  const builders = [...new Set(units)].filter((entity) => {
    return entity !== site && world.has(entity, Unit) && world.has(entity, Repair) && isOwn(sim, player, entity) && !world.has(entity, Converting)
  })
  const claimed = new Set<number>()
  for (const builder of builders) {
    // Новая работа снимает и поручение везти материал на прежнюю: груз остаётся в кузове.
    world.remove(builder, Fetch)
    world.add(builder, Builds({ site, ordered, misses: 0 }))
    approachWork(sim, builder, work, claimed)
  }
  return builders.length > 0
}
