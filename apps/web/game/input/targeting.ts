import type { Entity } from '@kharos/engine/ecs'
import { isOwn } from '@kharos/sim'
import { canSendDeploy, siteAt } from '@kharos/sim/base'
import { canFight } from '@kharos/sim/combat'
import { Airlift, Hauler, Inventory, Silo, Unit } from '@kharos/sim/components'
import { creditsOf } from '@kharos/sim/economy'
import { ROUTE_LIMIT, SERVE_LIMIT, canServe, isCarrySource, isCarryTarget, isStop } from '@kharos/sim/logistics'
import { BRIDGE_COST, CLIFF_COST, FOUNDATION_COST, PEAK_COST, ROAD_COST } from '@kharos/sim/terrain'
import type { Point } from '../camera/view'
import { canPickFreight, finishFreight, pickFreight } from './freight'
import { unitUnder } from './orders'
import { paveStrokeOf, pavingCommand, placementOf } from './placing'
import { sendCommand, type PaveTool, type Scene, type Targeting } from '../scene'

/** У дорог цена зависит от грунта. Стройки с поэтапной оплатой можно заложить и без кредитов. */
const UPFRONT_COST: Partial<Record<PaveTool, number>> = {
  foundation: FOUNDATION_COST, road: Math.min(ROAD_COST, BRIDGE_COST), peak: PEAK_COST, cliff: CLIFF_COST,
}

/** Можно ли продолжить начатый приказ после изменения выделения или получения нового снимка. */
export function canContinueTargeting({ sim, player, selection }: Scene, target: Targeting): boolean {
  switch (target.type) {
    case 'place':
    case 'pave': {
      const cost = target.type === 'pave' && UPFRONT_COST[target.tool]
      if (cost && creditsOf(sim, player) < cost) return false
      for (const entity of selection) if (sim.world.get(entity, Unit)?.type === 'builder') return true
      return false
    }
    case 'freight': return canPickFreight({ sim, player, selection }, target.pick)
    case 'deploy': return selection.has(target.unit) && canSendDeploy(sim, player, target.unit)
    case 'aim': return selection.has(target.silo) && !!sim.world.get(target.silo, Silo)?.ready
    case 'patrol':
      for (const entity of selection) if (canFight(sim, entity)) return true
      return false
    case 'route':
    case 'serve':
    case 'carry':
      if (target.type === 'carry' && target.pick !== 'source' && !sim.world.alive(target.pick.from as Entity)) return false
      for (const entity of selection) {
        if (sim.world.has(entity, Hauler) && (target.type !== 'carry' || isOwn(sim, player, entity))) return true
      }
      return false
  }
}

export function selectedTrucks({ sim, player, selection }: Scene) {
  return [...selection].filter(entity => sim.world.has(entity, Hauler) && !sim.world.has(entity, Airlift) && isOwn(sim, player, entity))
}

/** Для ручной перевозки под указателем сначала проверяется свой юнит со складом, затем здание или стройка. */
export function storeAt(scene: Scene, { x, y }: Point): Entity | undefined {
  const { sim } = scene
  const unit = unitUnder(scene, x, y)
  if (unit !== undefined && sim.world.has(unit, Inventory) && !sim.world.has(unit, Hauler)) return unit
  return sim.occupancy.at(Math.floor(x), Math.floor(y)) ?? siteAt(sim, Math.floor(x), Math.floor(y))
}

/** Правая кнопка и «Готово» завершают маршрут или список обслуживания. Остальные режимы просто закрываются. */
export function finishTarget(scene: Scene, target: Targeting) {
  scene.targeting = null
  if (target.type === 'freight') return finishFreight(scene, target.pick)
  if (target.type === 'route' && target.buildings.length > 1) {
    sendCommand(scene, { type: 'route', units: [...scene.selection], stops: target.buildings })
  } else if (target.type === 'serve' && target.buildings.length) {
    sendCommand(scene, { type: 'serve', units: [...scene.selection], buildings: target.buildings })
  }
}

/** Выбирает цель приказа. Для ручной перевозки принимается щелчок любой кнопкой. */
export function chooseTarget(scene: Scene, target: Targeting, point: Point, queue: boolean, button: 'primary' | 'secondary') {
  const { sim, player, selection } = scene
  if (button === 'secondary' && target.type !== 'carry') return finishTarget(scene, target)
  const x = Math.floor(point.x)
  const y = Math.floor(point.y)
  switch (target.type) {
    case 'freight': return pickFreight(scene, target.pick, point)
    case 'aim':
      sendCommand(scene, { type: 'launch', silo: target.silo, x, y })
      scene.targeting = null
      return
    case 'patrol':
      sendCommand(scene, { type: 'patrol', units: [...selection], points: [x, y], append: queue })
      if (!queue) scene.targeting = null
      return
    case 'carry': {
      const { pick } = target
      const store = storeAt(scene, point)
      if (store !== undefined && pick === 'source' && isCarrySource(sim, player, store)) {
        scene.truckMenu = store
      } else if (store !== undefined && pick !== 'source' && store !== pick.from && isCarryTarget(sim, player, store, pick.resource)) {
        sendCommand(scene, { type: 'carry', units: selectedTrucks(scene), from: pick.from, to: store, resource: pick.resource, amount: pick.amount })
      } else if (button === 'primary') {
        scene.feedback?.denied()
        return
      }
      scene.targeting = null
      return
    }
    case 'route':
    case 'serve': {
      const building = target.type === 'serve' ? storeAt(scene, point) : sim.occupancy.at(x, y)
      const allowed = target.type === 'serve' ? canServe : isStop
      if (building === undefined || !allowed(sim, player, building)) return
      const { buildings } = target
      const index = buildings.indexOf(building)
      if (target.type === 'serve' && index >= 0) buildings.splice(index, 1)
      else if (target.type === 'route' && buildings.at(-1) === building) return
      else if (buildings.length < (target.type === 'route' ? ROUTE_LIMIT : SERVE_LIMIT)) buildings.push(building)
      else scene.feedback?.denied()
      return
    }
    case 'pave': {
      const stroke = paveStrokeOf(scene)
      target.from = null
      const command = stroke && pavingCommand(stroke, [...selection], queue)
      if (command) sendCommand(scene, command)
      return
    }
    case 'place':
    case 'deploy': {
      const placement = placementOf(scene)
      if (!placement) return
      if (!placement.allowed) {
        scene.feedback?.denied()
        return
      }
      const { type, x, y } = placement
      if (target.type === 'deploy') {
        sendCommand(scene, { type: 'deploy', unit: target.unit, x, y })
        scene.targeting = null
      } else {
        sendCommand(scene, { type: 'build', building: type, x, y, builders: [...selection], queue })
      }
    }
  }
}
