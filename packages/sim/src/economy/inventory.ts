import type { Entity } from '@kharos/engine/ecs'
import { BUILDINGS } from '../base/buildings'
import { Beam, Building, Drop, Inventory, Position, Site, Trade, Unit } from '../components'
import type { Good } from './resources'
import { amountOf, receive, take } from './storage'
import { approachTarget } from '../units/interaction'
import type { GameView, Sim } from '../state'
import { UNITS } from '../units/unitTypes'

export { amountOf, equipStorage, loadOf, put, roomFor, take } from './storage'

/** Допустимая погрешность при доставке дробных остатков для продажи. */
export const SALE_EPSILON = 1e-9

/** Сколько товара заявки грузовики уже привезли в космопорт: он лежит в его складе. */
export function deliveredTo(sim: GameView, port: Entity) {
  const order = sim.world.get(port, Trade)
  if (order?.buy) return 0
  const inventory = sim.world.get(port, Inventory)
  return order && inventory ? Math.min(order.wanted, amountOf(inventory, order.resource)) : 0
}

/** Центр здания или место юнита. */
export function centerOf(sim: GameView, entity: Entity) {
  const position = sim.world.get(entity, Position)!
  const type = sim.world.get(entity, Building)?.type ?? sim.world.get(entity, Site)?.type
  if (type === undefined) return position
  return { x: position.x + BUILDINGS[type].width / 2, y: position.y + BUILDINGS[type].height / 2 }
}

export const centerDistance = (sim: Sim, a: Entity, b: Entity) => {
  const one = centerOf(sim, a)
  const two = centerOf(sim, b)
  return Math.hypot(one.x - two.x, one.y - two.y)
}

/** Что сущность занимает на карте: основание здания (width, height) или круг юнита (radius) с центром в (x, y). */
function shapeOf(sim: Sim, entity: Entity) {
  const { world } = sim
  const position = world.get(entity, Position)
  if (!position) return undefined
  // Площадка, к которой ещё не приступили, — уже основание будущего здания: к ней подвозят материалы.
  const type = world.get(entity, Building)?.type ?? world.get(entity, Site)?.type
  if (type !== undefined) return { x: position.x, y: position.y, width: BUILDINGS[type].width, height: BUILDINGS[type].height, radius: 0 }
  // Дроп лежит на своём тайле.
  if (world.has(entity, Drop)) return { x: position.x, y: position.y, width: 1, height: 1, radius: 0 }
  const unit = world.get(entity, Unit)
  return { x: position.x, y: position.y, width: 0, height: 0, radius: unit ? UNITS[unit.type].radius : 0 }
}

/** Расстояние между краями двух сущностей в тайлах; вплотную и внахлёст — ноль. */
export function gapBetween(sim: Sim, a: Entity, b: Entity) {
  const one = shapeOf(sim, a)
  const two = shapeOf(sim, b)
  if (!one || !two) return Infinity
  const dx = Math.max(0, one.x - two.x - two.width, two.x - one.x - one.width)
  const dy = Math.max(0, one.y - two.y - two.height, two.y - one.y - one.height)
  return Math.max(0, Math.hypot(dx, dy) - one.radius - two.radius)
}

/**
 * Чей луч перенесёт ресурс со склада from на склад to: луч from, который умеет отдавать, или луч to, который
 * умеет забирать. Если годятся оба — тот, что дальше дотягивается. undefined — такого луча нет ни у кого.
 */
export function beamFor(sim: Sim, from: Entity, to: Entity): Entity | undefined {
  const { world } = sim
  if (!world.has(from, Inventory) || !world.has(to, Inventory)) return undefined
  const giving = world.get(from, Beam)
  const taking = world.get(to, Beam)
  if (!giving?.give) return taking?.take ? to : undefined
  return taking?.take && taking.radius > giving.radius ? to : from
}

/** Дотягивается ли луч, который перенёс бы ресурс со склада from на склад to. */
export function reaches(sim: Sim, from: Entity, to: Entity) {
  const beam = beamFor(sim, from, to)
  return beam !== undefined && gapBetween(sim, from, to) <= sim.world.get(beam, Beam)!.radius
}

/** Для остановки достаточно любого направления обмена. Расстояние до здания у них общее. */
export function reachesStop(sim: Sim, truck: Entity, stop: Entity) {
  const gap = gapBetween(sim, truck, stop)
  const giving = beamFor(sim, truck, stop)
  if (giving !== undefined && gap <= sim.world.get(giving, Beam)!.radius) return true
  const taking = beamFor(sim, stop, truck)
  return taking !== undefined && gap <= sim.world.get(taking, Beam)!.radius
}

/**
 * Переносит лучом до amount ресурса со склада from на склад to, если луч дотягивается. Очереди нет: один луч
 * за тик может работать с любым числом складов, каждый получает до rate в секунду. Возвращает, сколько перенесено.
 */
export function transfer(sim: Sim, from: Entity, to: Entity, resource: Good, amount = Infinity) {
  const { world, time } = sim
  const carrier = beamFor(sim, from, to)
  if (carrier === undefined) return 0
  const beam = world.get(carrier, Beam)!
  const partner = carrier === from ? to : from
  if (gapBetween(sim, from, to) > beam.radius) return 0
  const source = world.get(from, Inventory)!
  const target = world.get(to, Inventory)!
  const moved = receive(target, resource, Math.min(amount, beam.rate * time.step), limit => take(source, resource, limit))
  if (moved <= 0) return 0
  const pulling = carrier === to
  if (!beam.links.some((link) => link.target === partner && link.pulling === pulling)) beam.links.push({ target: partner, pulling, resource })
  return moved
}

/** В начале тика лучи забывают, с кем работали в прошлом: клиент рисует только нынешние. */
export function resetBeams(sim: Sim) {
  sim.world.batch([Beam], (_, beam) => { beam.links.length = 0 })
}

/** Подводит юнит на длину луча к зданию, дропу или другому юниту. */
export function approach(sim: Sim, entity: Entity, building: Entity, radius: number) {
  const target = shapeOf(sim, building)
  const unit = sim.world.get(entity, Unit)
  return !!target && !!unit && building !== entity && approachTarget(sim, entity, target, radius + UNITS[unit.type].radius)
}
