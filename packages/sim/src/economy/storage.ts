import type { BeamSpec } from '../data/cargo'
import type { Entity, World } from '@kharos/engine/ecs'
import { Beam, Inventory } from '../components'
import { GOODS, type Amounts, type Good } from './resources'

export type { BeamSpec } from '../data/cargo'

type Stock = { items: Amounts; capacity: number; accepts: readonly Good[]; limits: Amounts }

/** Сколько этого груза лежит на складе. */
export const amountOf = (inventory: Stock, resource: Good) => inventory.items[resource] ?? 0

/** Сколько лежит на складе всего, любого груза вместе, вместе с рудой. */
export const loadOf = (inventory: Stock) => GOODS.reduce((sum, resource) => sum + amountOf(inventory, resource), 0)

/** Свободное место по виду груза и общему объёму. При назначении рейса в обоих лимитах учитывают груз в пути. */
export function roomFor(inventory: Stock, resource: Good, incoming?: Amounts) {
  if (inventory.accepts.length && !inventory.accepts.includes(resource)) return 0
  const limit = inventory.limits[resource]
  const left = limit === undefined ? Infinity : limit - amountOf(inventory, resource) - (incoming?.[resource] ?? 0)
  let space = inventory.capacity - loadOf(inventory)
  if (incoming) for (const amount of Object.values(incoming)) space -= amount
  return Math.max(0, Math.min(left, space))
}

/** Источник отдаёт не больше свободного места. После списания повторно проверять склад не нужно. */
export function receive(inventory: Stock, resource: Good, amount: number, withdraw?: (limit: number) => number) {
  const limit = Math.max(0, Math.min(amount, roomFor(inventory, resource)))
  const moved = limit && withdraw ? withdraw(limit) : limit
  if (moved) inventory.items[resource] = amountOf(inventory, resource) + moved
  return moved
}

/** Кладёт на склад до amount груза, сколько поместится. Возвращает, сколько положено. */
export const put = (inventory: Stock, resource: Good, amount: number) => receive(inventory, resource, amount)

/** Забирает со склада до amount груза, сколько есть. Возвращает, сколько забрано. */
export function take(inventory: Stock, resource: Good, amount: number) {
  const moved = Math.max(0, Math.min(amount, amountOf(inventory, resource)))
  if (moved) inventory.items[resource] = amountOf(inventory, resource) - moved
  return moved
}

/** Склад и луч вида здания или юнита: capacity — объём, accepts и limits — что и сколько каждого сюда кладут. */
export interface StorageSpec {
  inventory?: number
  accepts?: readonly Good[]
  limits?: Amounts
  beam?: BeamSpec
}

/** Даёт сущности склад и луч, положенные её виду. */
export function equipStorage(world: World, entity: Entity, spec: StorageSpec) {
  if (spec.inventory) world.add(entity, Inventory({ capacity: spec.inventory, accepts: spec.accepts ?? [], limits: spec.limits ?? {} }))
  if (spec.beam) world.add(entity, Beam({ radius: spec.beam.radius, rate: spec.beam.rate, give: !!spec.beam.give, take: !!spec.beam.take }))
}
