import type { Entity } from '@kharos/ecs'
import { setWorking } from './assembly'
import { BUILDINGS } from './buildingTypes'
import { setCarry } from './carrying'
import { canHitLayer, orderAttack } from './combat'
import { isOwn, ownUnits } from './common'
import { Builds, Building, Converting, Deploys, Fetch, Hauler, Path, Producer, Repair, Unit } from './components'
import { cancelBuild, demolish, orderBuild, orderWalls, workIn } from './construction'
import { DEPLOY_SECONDS, PACK_SECONDS, canDeploy, canPack, cancelDeploy, orderDeploy, startConverting } from './conversion'
import { scuttle, surrender } from './defeat'
import { orderDigs } from './earthworks'
import { sendFerry } from './ferry'
import { handOver } from './gift'
import { releaseHauler } from './haulers'
import { assignHaulers, assignPickup, assignSupply } from './hauling'
import { setReserve } from './cargoFlows'
import { setWanted } from './cargoRequests'
import { clearOrders, isBusyBuilder, queueOrder, unitsOf } from './orderQueue'
import { orderPave, removePave } from './paving'
import { ping } from './pings'
import { orderPipes, orderWells } from './piping'
import type { Command } from './playerCommand'
import { cancelUnit, orderUnit } from './production'
import { cancelResearch, dequeueResearch, planResearch } from './research'
import { setFilter, setRoute, setServe } from './routes'
import { abortLaunch, cancelWarhead, orderLaunch, startWarhead } from './silos'
import type { Sim } from './sim'
import { clearTactics, orderPatrol, setStance, startMarch } from './tactics'
import { resolveOrder } from './target'
import { buy, closeSale, sell } from './trade'
import { canFight, stopAttack } from './turrets'
import { flies } from './unitTypes'
import { inBounds, orderGroupMove } from './units'
import { cancelUpgrade, orderUpgrade } from './upgrades'
import { assignBuilders } from './worksites'

export type { Command } from './playerCommand'

const isTileCoordinate = (value: unknown): value is number => Number.isInteger(value)
/** Тайл внутри карты: координаты из команды — целые и в её границах. */
const isMapTile = (sim: Sim, x: unknown, y: unknown) => isTileCoordinate(x) && isTileCoordinate(y) && inBounds(sim, x, y)

type OrderSource = 'player' | 'queue'
type TileCommand = Extract<Command, { tiles: number[] }>

/**
 * Выполняет команду игрока player. Команда приходит извне, поэтому проверяется заново, даже если клиент
 * уже проверил: негодная молча отбрасывается. Возвращает, выполнена ли она.
 *
 * Мусор в полях команды может уронить и саму проверку (объект вместо числа бросает при приведении): такая
 * команда отбрасывается, как любая негодная, а не роняет тик — иначе один игрок валит сервер одним сообщением.
 */
export function apply(sim: Sim, player: number, command: Command, source: OrderSource = 'player'): boolean {
  try {
    return dispatch(sim, player, command, source)
  } catch {
    return false
  }
}

/** Один приказ смешанной группе получают только его исполнители. У остальных сохраняются путь и очередь. */
export function recipientFilter(sim: Sim, command: Command): ((entity: Entity) => boolean) | undefined {
  switch (command.type) {
    case 'attack': {
      const target = sim.world.get(command.target as Entity, Unit)
      const air = !!target && flies(target.type)
      return entity => canHitLayer(sim, entity, air)
    }
    case 'assist':
      return entity => entity !== command.site && sim.world.has(entity, Repair) && !sim.world.has(entity, Converting)
    case 'build': case 'pave': case 'pipes': case 'walls': case 'wells': case 'unpave': case 'dig':
      return entity => sim.world.has(entity, Repair) && !sim.world.has(entity, Converting)
    case 'haul': case 'pickup': case 'supply': case 'route': case 'serve': case 'carry':
      return entity => sim.world.has(entity, Hauler)
    case 'patrol':
      return entity => canFight(sim, entity)
  }
}

function issuePointOrder(sim: Sim, player: number, order: Extract<Command, { type: 'order' }>, source: OrderSource) {
  const { x, y } = order
  if (!Array.isArray(order.units) || !Number.isFinite(x) || !Number.isFinite(y) || !inBounds(sim, x, y)) return false
  const units = ownUnits(sim, player, order.units)
  if (!units.length) return false

  // Один щелчок смешанной группой может дать разные приказы нескольким отрядам.
  let anyAccepted = false
  for (const resolved of resolveOrder(sim, player, units, order)) {
    if (dispatch(sim, player, { ...resolved, queue: !!order.queue }, source)) anyAccepted = true
  }
  return anyAccepted
}

function filterRecipients(sim: Sim, command: Command): Command | undefined {
  const accepts = recipientFilter(sim, command)
  if ('units' in command) {
    if (!Array.isArray(command.units)) return
    const units = accepts ? (command.units as Entity[]).filter(accepts) : command.units
    if (!units.length) return
    if (units.length !== command.units.length) return { ...command, units }
  } else if ('builders' in command && accepts) {
    if (!Array.isArray(command.builders)) return
    return { ...command, builders: (command.builders as Entity[]).filter(accepts) }
  }
  return command
}

function dispatch(sim: Sim, player: number, order: Command, source: OrderSource): boolean {
  if (order.type === 'order') return issuePointOrder(sim, player, order, source)
  if (order.type === 'move' && !isMapTile(sim, order.x, order.y)) return false
  const command = filterRecipients(sim, order)
  if (!command) return false
  switch (command.type) {
    case 'pave': case 'pipes': case 'walls': case 'wells': case 'unpave': case 'dig':
      return lay(sim, player, command)
  }
  if (command.queue) return queueOrder(sim, player, command)
  if (!executeCommand(sim, player, command)) return false

  // Настройки и стройка из меню сохраняют текущую работу и очередь.
  if (command.type === 'stance' || command.type === 'filter' || command.type === 'build') return true
  const own = unitsOf(command).filter(entity => isOwn(sim, player, entity))
  if (source === 'player') clearOrders(sim, own)
  for (const entity of own) {
    if (!sim.world.has(entity, Converting)) sim.world.remove(entity, Deploys)
  }
  return true
}

/**
 * Укладка протяжкой — покрытие, трубы, колодцы, стены и снятие. Как и стройка из меню, она не отнимает строителя
 * у работы, которую дал ему игрок, и не стирает его очередь: свободные едут сразу, занятым работа встаёт в конец
 * очереди. С Shift в очередь встаёт всем. Закладывается и оплачивается всё сразу.
 */
function lay(sim: Sim, player: number, command: TileCommand): boolean {
  const { tiles } = command
  if (!Array.isArray(tiles) || !Array.isArray(command.builders)) return false
  const builders = ownUnits(sim, player, command.builders)
  const { busy, free } = splitBuilders(sim, builders, command.queue)
  const done = placeTiles(sim, player, command, free, builders)
  if (!done) return false
  const work = busy.length ? workIn(sim, player, tiles) : undefined
  if (work !== undefined) queueOrder(sim, player, { type: 'assist', units: busy, site: work, queue: true })
  return true
}

function splitBuilders(sim: Sim, builders: Entity[], queueAll = false) {
  const busy: Entity[] = []
  const free: Entity[] = []
  for (const entity of builders) {
    if (queueAll || isBusyBuilder(sim, entity)) busy.push(entity)
    else free.push(entity)
  }
  return { busy, free }
}

function placeTiles(sim: Sim, player: number, command: TileCommand, free: Entity[], builders: Entity[]) {
  const { tiles } = command
  switch (command.type) {
    case 'pave': return orderPave(sim, player, command.kind, tiles, free) > 0
    case 'pipes': return orderPipes(sim, player, tiles, free) > 0
    case 'walls': return orderWalls(sim, player, tiles, free, command.gate === true ? 'gate' : 'wall') > 0
    case 'wells': return orderWells(sim, player, tiles, free)
    case 'unpave': return removePave(sim, player, tiles, builders, free)
    case 'dig': {
      const first = orderDigs(sim, player, command.kind, tiles)
      if (first === undefined) return false
      assignBuilders(sim, player, first, free)
      return true
    }
  }
}

/** Движение и остановка прерывают текущую работу юнита. */
function leaveAssignment(sim: Sim, entity: Entity) {
  sim.world.remove(entity, Builds)
  sim.world.remove(entity, Fetch)
  releaseHauler(sim, entity)
  stopAttack(sim, entity)
  clearTactics(sim, entity)
}

function executeCommand(sim: Sim, player: number, command: Command): boolean {
  switch (command.type) {
    case 'stop': {
      if (!Array.isArray(command.units)) return false
      const { world } = sim
      const units = ownUnits(sim, player, command.units)
      for (const entity of units) {
        world.remove(entity, Path)
        leaveAssignment(sim, entity)
        if (world.has(entity, Deploys) || world.has(entity, Converting)) cancelDeploy(sim, player, entity)
      }
      return units.length > 0
    }
    case 'move': {
      if (!Array.isArray(command.units)) return false
      const units = ownUnits(sim, player, command.units)
      if (!units.length) return false
      for (const entity of units) leaveAssignment(sim, entity)
      orderGroupMove(sim, units, command.x, command.y)
      // Агрессивные идут походом: по дороге бьют увиденных врагов и продолжают путь.
      startMarch(sim, units)
      return true
    }
    case 'build': {
      if (!Object.hasOwn(BUILDINGS, command.building) || !Array.isArray(command.builders)) return false
      // Стройка из меню не отнимает строителя у работы, которую дал ему игрок: занятым она встаёт в очередь.
      const { busy, free } = splitBuilders(sim, command.builders as Entity[])
      const site = orderBuild(sim, player, command.building, command.x, command.y, free)
      if (site === undefined) return false
      if (busy.length) queueOrder(sim, player, { type: 'assist', units: busy, site, queue: true })
      return true
    }
    case 'assist': {
      if (!Array.isArray(command.units)) return false
      return assignBuilders(sim, player, command.site as Entity, command.units as Entity[])
    }
    case 'haul': {
      if (!Array.isArray(command.units)) return false
      return assignHaulers(sim, player, command.mine as Entity, command.units as Entity[])
    }
    case 'pickup':
      return Array.isArray(command.units) && assignPickup(sim, player, command.drop as Entity, command.units as Entity[])
    case 'supply':
      return Array.isArray(command.units) && assignSupply(sim, player, command.target as Entity, command.units as Entity[])
    case 'attack': {
      if (!Array.isArray(command.units)) return false
      return orderAttack(sim, player, command.units as Entity[], command.target as Entity, command.visibleOnly)
    }
    case 'sell':
      return sell(sim, player, command.port as Entity, command.resource, command.amount)
    case 'buy':
      return buy(sim, player, command.port as Entity, command.resource, command.amount)
    case 'closeSale':
      return closeSale(sim, player, command.port as Entity)
    case 'ferry': {
      if (typeof command.goods !== 'object' || command.goods === null) return false
      return sendFerry(sim, player, command.port as Entity, Number(command.to), Number(command.credits), command.goods)
    }
    case 'gift': {
      if (!Array.isArray(command.units)) return false
      const to = Number(command.to)
      const units = handOver(sim, player, to, command.units as Entity[])
      if (units) sim.events.push({ type: 'gift', player, to, units })
      return units > 0
    }
    case 'scuttle':
      return Array.isArray(command.units) && scuttle(sim, player, command.units as Entity[])
    case 'work':
      return setWorking(sim, player, command.building as Entity, !!command.on)
    case 'ping':
      return ping(sim, player, Number(command.x), Number(command.y))
    case 'cancelBuild':
      return cancelBuild(sim, player, command.site as Entity)
    case 'surrender':
      return surrender(sim, player)
    case 'stance':
      return Array.isArray(command.units) && setStance(sim, player, command.units as Entity[], command.stance)
    case 'patrol':
      return Array.isArray(command.units) && Array.isArray(command.points) && orderPatrol(sim, player, command.units as Entity[], command.points, !!command.append)
    case 'route':
      return Array.isArray(command.units) && Array.isArray(command.stops) && setRoute(sim, player, command.units as Entity[], command.stops as Entity[])
    case 'serve':
      return Array.isArray(command.units) && Array.isArray(command.buildings) && setServe(sim, player, command.units as Entity[], command.buildings as Entity[])
    case 'carry':
      return Array.isArray(command.units) && setCarry(sim, player, command.units as Entity[], command.from as Entity, command.to as Entity, command.resource, command.amount)
    case 'filter':
      return Array.isArray(command.units) && Array.isArray(command.goods) && setFilter(sim, player, command.units as Entity[], command.goods)
    case 'reserve':
      return Array.isArray(command.buildings) && setReserve(sim, player, command.buildings as Entity[], command.amount)
    case 'want':
      return Array.isArray(command.buildings) && setWanted(sim, player, command.buildings as Entity[], command.resource, Number(command.amount))
    case 'demolish': {
      const builders = Array.isArray(command.builders) ? (command.builders as Entity[]) : []
      return demolish(sim, player, command.building as Entity, builders)
    }
    case 'upgrade': {
      const builders = Array.isArray(command.builders) ? (command.builders as Entity[]) : []
      return orderUpgrade(sim, player, command.building as Entity, builders)
    }
    case 'cancelUpgrade':
      return cancelUpgrade(sim, player, command.building as Entity)
    case 'research':
      return planResearch(sim, player, command.topic, command.front === true)
    case 'dequeue':
      return dequeueResearch(sim, player, command.topic)
    case 'cancelResearch':
      return cancelResearch(sim, player)
    case 'warhead':
      return startWarhead(sim, player, command.silo as Entity)
    case 'cancelWarhead':
      return cancelWarhead(sim, player, command.silo as Entity)
    case 'launch':
      return isMapTile(sim, command.x, command.y) && orderLaunch(sim, player, command.silo as Entity, command.x, command.y)
    case 'abortLaunch':
      return abortLaunch(sim, player, command.silo as Entity)
    case 'rally': {
      const building = command.building as Entity
      const producer = sim.world.get(building, Producer)
      if (!isMapTile(sim, command.x, command.y) || !producer || !sim.world.has(building, Building) || !isOwn(sim, player, building)) return false
      producer.rally = [command.x, command.y]
      return true
    }
    case 'deploy': {
      const unit = command.unit as Entity
      // С местом — ехать туда и развернуться; без него — на месте, как раньше.
      const { x, y } = command
      if (x !== undefined || y !== undefined) {
        return isTileCoordinate(x) && isTileCoordinate(y) && orderDeploy(sim, player, unit, x, y)
      }
      if (!canDeploy(sim, player, unit)) return false
      startConverting(sim, unit, DEPLOY_SECONDS)
      return true
    }
    case 'cancelDeploy':
      return cancelDeploy(sim, player, command.unit as Entity)
    case 'pack': {
      const building = command.building as Entity
      if (!canPack(sim, player, building)) return false
      startConverting(sim, building, PACK_SECONDS)
      return true
    }
    case 'produce':
      return orderUnit(sim, player, command.producer as Entity, command.unit)
    case 'cancelProduction':
      return cancelUnit(sim, player, command.producer as Entity)
    default:
      return false
  }
}
