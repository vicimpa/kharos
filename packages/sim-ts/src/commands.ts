import type { Entity } from '@kharos/ecs'
import { setWorking } from './assembly'
import { setCarry } from './carrying'
import { orderAttack } from './combat'
import { isOwn, ownUnits } from './common'
import { Builds, Building, Converting, Deploys, Fetch, Path, Producer } from './components'
import { cancelBuild, demolish } from './construction'
import { DEPLOY_SECONDS, PACK_SECONDS, canDeploy, canPack, cancelDeploy, orderDeploy, startConverting } from './conversion'
import { scuttle, surrender } from './defeat'
import { sendFerry } from './ferry'
import { handOver } from './gift'
import { releaseHauler } from './haulers'
import { assignHaulers, assignPickup, assignSupply } from './hauling'
import { setReserve } from './cargoFlows'
import { setWanted } from './cargoRequests'
import { clearOrders, queueOrder, unitsOf } from './orderQueue'
import { ping } from './pings'
import type { Command } from './playerCommand'
import { cancelUnit, orderUnit } from './production'
import { cancelResearch, dequeueResearch, planResearch } from './research'
import { setFilter, setRoute, setServe } from './routes'
import { abortLaunch, cancelWarhead, orderLaunch, startWarhead } from './silos'
import type { Sim } from './sim'
import { clearTactics, orderPatrol, setStance, startMarch } from './tactics'
import { resolveOrder } from './target'
import { buy, closeSale, sell } from './trade'
import { stopAttack } from './turrets'
import { inBounds, orderGroupMove } from './units'
import { cancelUpgrade, orderUpgrade } from './upgrades'
import { assignBuilders } from './worksites'
import { issueBuildOrder, issueTileOrder } from './builderOrders'
import { filterRecipients } from './orderRecipients'

export type { Command } from './playerCommand'
export { recipientFilter } from './orderRecipients'

const isTileCoordinate = (value: unknown): value is number => Number.isInteger(value)
const isMapTile = (sim: Sim, x: unknown, y: unknown) => isTileCoordinate(x) && isTileCoordinate(y) && inBounds(sim, x, y)

type OrderSource = 'player' | 'queue'

// Внешняя команда с некорректными полями может бросить исключение даже при приведении к числу.
export function apply(sim: Sim, player: number, command: Command, source: OrderSource = 'player'): boolean {
  try {
    return dispatch(sim, player, command, source)
  } catch {
    return false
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

function dispatch(sim: Sim, player: number, order: Command, source: OrderSource): boolean {
  if (order.type === 'order') return issuePointOrder(sim, player, order, source)
  if (order.type === 'move' && !isMapTile(sim, order.x, order.y)) return false
  const command = filterRecipients(sim, order)
  if (!command) return false
  switch (command.type) {
    case 'pave': case 'pipes': case 'walls': case 'wells': case 'unpave': case 'dig':
      return issueTileOrder(sim, player, command)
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
      startMarch(sim, units)
      return true
    }
    case 'build':
      return issueBuildOrder(sim, player, command)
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
