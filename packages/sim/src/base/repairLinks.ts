import type { Entity } from '@kharos/engine/ecs'
import { BUILDINGS, buildingSpec } from './buildings'
import { NONE, ownerOf, turnToward, wrap } from '../common'
import { Building, Builds, Converting, Dig, Health, Owner, Path, Pave, Position, Repair, Site, Upgrade } from '../components'
import { creditsOf } from '../economy/credits'
import { overbuiltPlants, powerSupply } from '../economy/income'
import type { GameView, Sim } from '../state'
import { awaitsMaterials, distanceTo, upgradeAt, workAt, type Work } from './worksites'
import { carrierOf, turnerOf } from '../combat/turrets'
import { isSiteBlocked, outOfControl } from './placement'

/** Попадали ли по этому в последние repairPause секунд: по такому не работают и к нему не едут. */
export function underFire(sim: GameView, entity: Entity) {
  const health = sim.world.get(entity, Health)
  if (!health || health.hit < 0) return false
  return sim.time.tick - health.hit < sim.rules.repairPause / sim.time.step
}

export interface RepairLink {
  from: Entity
  to: Entity
  /** Единицы работы за тик. */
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
export function repairStations(sim: GameView) {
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

function isAimed(sim: GameView, link: RepairLink) {
  const turner = turnerOf(sim, link.from)
  if (!turner) return true
  return Math.abs(wrap(Math.atan2(link.toY - link.fromY, link.toX - link.fromX) - turner.body.facing)) <= REPAIR_AIM
}

function availableRepairers(sim: GameView) {
  const { world } = sim
  const repairers: Repairer[] = []
  for (const [entity, repair, position, owner] of world.query(Repair, Position, Owner)) {
    // Турель может чинить на ходу носителя.
    if (world.has(entity, Path)) continue
    const carrier = carrierOf(sim, entity)
    if (world.has(carrier, Converting) || world.has(entity, Site) || world.has(entity, Building)) continue
    repairers.push({
      entity, player: owner.player, x: position.x, y: position.y, radius: repair.radius, rate: repair.rate,
      site: world.get(entity, Builds)?.site, carrier, station: false,
    })
  }
  for (const station of repairStations(sim)) {
    const repair = world.get(station.entity, Repair)!
    repairers.push({ ...station, rate: repair.rate * station.share, carrier: station.entity, station: true })
  }
  return repairers
}

interface Repairer {
  entity: Entity
  player: number
  x: number
  y: number
  radius: number
  rate: number
  site?: number
  carrier: Entity
  station: boolean
}

function repairTargets(sim: GameView) {
  const { world } = sim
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
  return targets
}

export function repairLinks(sim: GameView): RepairLink[] {
  const repairers = availableRepairers(sim)
  if (!repairers.length) return []
  const targets = repairTargets(sim)
  const links: RepairLink[] = []
  const stalled = new Map<Entity, boolean>()
  const targetIsStalled = (entity: Entity) => {
    let value = stalled.get(entity)
    if (value === undefined) {
      value = isStalled(sim, entity)
      stalled.set(entity, value)
    }
    return value
  }

  for (const repairer of repairers) {
    let best: (typeof targets)[number] | undefined
    let bestDistance = Infinity
    for (const target of targets) {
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
      if (distance < bestDistance && !targetIsStalled(target.entity)) {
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

function isStalled(sim: GameView, entity: Entity) {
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
export function activeRepairs(sim: GameView): RepairLink[] {
  return repairLinks(sim).filter((link) => link.aimed && !isStalled(sim, link.to))
}

export function workDone(sim: Sim) {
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
