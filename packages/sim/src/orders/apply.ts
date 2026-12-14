import { recallFlights } from '../units/flight'
import { orderLanding, takeOff } from '../units/landing'
import type { Entity } from '@kharos/engine/ecs'
import { setWorking } from '../economy/assembly'
import { embark, startAirlift, stopAirlift } from '../logistics/airlift'
import { assignSalvage } from '../logistics/salvage'
import { setCarry } from '../logistics/carrying'
import { orderAttack } from '../combat/fight'
import { isOwn, ownUnits } from '../common'
import { Building, Converting, Deploys, Flight, Landing, Orders, Path, Producer } from '../components'
import { cancelBuild, demolish } from '../base/construction'
import { cancelDeploy, orderDeploy, orderPack } from '../base/conversion'
import { scuttle, surrender } from '../players/defeat'
import { sendFerry } from '../economy/ferry'
import { handOver } from '../players/gift'
import { assignHaulers, assignPickup, assignSupply } from '../logistics/hauling'
import { setReserve } from '../logistics/flows'
import { collectAt, linkSupply } from '../logistics/distribution'
import { setAutoSupply, setWanted } from '../logistics/requests'
import { clearOrders, queueOrder, unitsOf } from './queue'
import { ping } from '../players/pings'
import type { Command } from './command'
import { cancelUnit, orderUnit } from '../economy/production'
import { cancelResearch, dequeueResearch, planResearch } from '../economy/research'
import { setFilter, setRoute, setServe } from '../logistics/routes'
import { abortLaunch, cancelWarhead, orderLaunch, startWarhead } from '../combat/silos'
import type { Sim } from '../state'
import { orderPatrol, setStance, startMarch } from '../units/tactics'
import { resolveOrder } from './target'
import { buy, closeSale, sell, setAutoSale } from '../economy/trade'
import { leaveAssignment, stopUnit } from './assignments'
import { inBounds } from '../units/passability'
import { orderGroupMove } from '../units/destination'
import { cancelUpgrade, orderUpgrade } from '../base/upgrades'
import { assignBuilders } from '../base/worksites'
import { issueBuildOrder, issueTileOrder } from './builders'
import { filterRecipients } from './recipients'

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
  if (order.type === 'autoSupply') {
    return !order.queue && Array.isArray(order.units) && setAutoSupply(sim, player, order.units as Entity[], order.resource, order.on)
  }
  if (order.type === 'recall') return !order.queue && recallFlights(sim, player, order.units)
  if (order.type === 'salvage') {
    if (order.queue || !Array.isArray(order.units) || !isMapTile(sim, order.x, order.y)) return false
    const accepted = assignSalvage(sim, player, order.units, order.x, order.y)
    for (const id of accepted) {
      const flight = sim.world.get(id, Flight)
      if (flight) flight.destination = undefined
      takeOff(sim, id)
    }
    clearOrders(sim, accepted, player)
    return accepted.length > 0
  }
  if (order.type === 'land') {
    if (order.queue) return false
    const accepted = orderLanding(sim, player, order.units, order.landed)
    clearOrders(sim, accepted, player)
    return accepted.length > 0
  }
  // При перевозке сохраняем очередь пассажиров, даже если нужны несколько рейсов.
  if (order.type === 'airlift') {
    if (!isMapTile(sim, order.x, order.y) || !startAirlift(sim, player, order)) return false
    takeOff(sim, order.plane as Entity)
    return true
  }
  if (order.type === 'embark') return embark(sim, player, order.plane as Entity, order.units)
  if (order.type === 'stopAirlift') return stopAirlift(sim, player, order.plane as Entity)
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
  const { world } = sim
  // У разового перелёта нет собственной системы, которая продолжила бы его после обслуживания.
  if (world.count(Flight)) {
    const targets = 'plane' in command ? [command.plane as Entity] : unitsOf(command)
    for (const id of targets) {
      const flight = world.get(id, Flight)
      if (!flight || !isOwn(sim, player, id)) continue
      const path = command.type === 'move' && world.get(id, Path)
      flight.destination = path ? { x: path.goalX, y: path.goalY } : undefined
    }
  }
  if (world.count(Landing)) {
    switch (command.type) {
      case 'move': case 'attack': case 'patrol': case 'haul': case 'supply': case 'pickup': case 'route': case 'serve': case 'carry':
        for (const id of unitsOf(command)) if (isOwn(sim, player, id)) takeOff(sim, id)
        break
      case 'stop':
        for (const id of unitsOf(command)) {
          const state = world.get(id, Landing)
          if (state && state.height > 0 && isOwn(sim, player, id)) takeOff(sim, id)
        }
    }
  }
  const clearQueue = source === 'player' && world.count(Orders) > 0
  // При обходе мира добавление Deploys может ещё ждать в очереди.
  const cancelPending = world.defersStructuralChanges || world.count(Deploys) > 0
  if (!clearQueue && !cancelPending) return true

  const units = unitsOf(command)
  if (clearQueue) clearOrders(sim, units, player)
  if (cancelPending) {
    const own = units.filter(entity => isOwn(sim, player, entity))
    for (const entity of own) {
      if (!world.has(entity, Converting)) world.remove(entity, Deploys)
    }
  }
  return true
}

function executeCommand(sim: Sim, player: number, command: Command): boolean {
  switch (command.type) {
    case 'stop': {
      if (!Array.isArray(command.units)) return false
      const units = ownUnits(sim, player, command.units)
      for (const entity of units) if (!stopAirlift(sim, player, entity)) stopUnit(sim, player, entity)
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
    case 'autoSale':
      return setAutoSale(sim, player, command.port as Entity, { resource: command.resource, keep: command.keep })
    case 'stopAutoSale':
      return setAutoSale(sim, player, command.port as Entity, null)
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
    case 'collect':
      return collectAt(sim, player, command.mines as Entity[], command.station as Entity)
    case 'linkSupply':
      return linkSupply(sim, player, command)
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
    case 'deploy':
      return orderDeploy(sim, player, command.unit as Entity, command.x, command.y)
    case 'cancelDeploy':
      return cancelDeploy(sim, player, command.unit as Entity)
    case 'pack':
      return orderPack(sim, player, command.building as Entity)
    case 'produce':
      return orderUnit(sim, player, command.producer as Entity, command.unit)
    case 'cancelProduction':
      return cancelUnit(sim, player, command.producer as Entity)
    default:
      return false
  }
}
