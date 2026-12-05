import type { Entity } from '@kharos/engine/ecs'
import { isStore } from '../base/buildings'
import { givenBy } from '../logistics/flows'
import { offersOf } from '../logistics/requests'
import { Inventory } from '../components'
import { dropAtEntity } from '../logistics/drops'
import { put, take } from './inventory'
import { entriesOf, type Amounts, type Good } from './resources'
import type { GameView, Sim } from '../state'
import { gridOf, networkOf } from './zones'

/**
 * Здания, чьи склады отдают на нужды здания: его сеть труб. wide — вся его энергосеть (сети, слитые касанием зон),
 * своя сеть первой.
 */
function sourcesOf(sim: GameView, building: Entity, wide: boolean): readonly Entity[] {
  const own = networkOf(sim, building)?.buildings ?? []
  const grid = wide ? gridOf(sim, building)?.buildings : undefined
  if (!grid || grid.length === own.length) return own
  const mine = new Set(own)
  return [...own, ...grid.filter((entity) => !mine.has(entity))]
}

/**
 * Сколько груза сеть здания может отдать на его нужды сразу: что отдают склады сети по заявкам, без резерва хранилищ.
 * wide — склады всей энергосети здания, см. sourcesOf.
 */
export function networkStock(sim: GameView, building: Entity, resource: Good, wide = false) {
  let amount = 0
  for (const source of sourcesOf(sim, building, wide)) {
    if (offersOf(sim, source).includes(resource)) amount += givenBy(sim, source, resource)
  }
  return amount
}

/** Какого груза сети не хватает для оплаты. Долю единицы склады отдают неровно: недостачу меньше погрешности прощают, как стройке. */
export const missingNetworkGood = (sim: GameView, building: Entity, materials: Amounts, wide = false) =>
  entriesOf(materials).find(([resource, amount]) => networkStock(sim, building, resource, wide) < amount - 1e-6)?.[0]

/** Забирает готовое со складов сети здания (wide — всей энергосети), сначала из хранилищ. */
export function takeFromNetwork(sim: Sim, building: Entity, materials: Amounts, wide = false) {
  const needed = entriesOf(materials)
  if (!needed.length) return
  const sources = [...sourcesOf(sim, building, wide)].sort((a, b) => Number(isStore(sim, b)) - Number(isStore(sim, a)))
  for (const [resource, amount] of needed) {
    let left = amount
    for (const source of sources) {
      if (left <= 1e-9) break
      if (!offersOf(sim, source).includes(resource)) continue
      left -= take(sim.world.get(source, Inventory)!, resource, Math.min(left, givenBy(sim, source, resource)))
    }
  }
}

/** Возвращает готовое в хранилища сети здания (wide — всей энергосети), а чему там нет места — бросает на землю у здания. */
export function returnToNetwork(sim: Sim, building: Entity, materials: Amounts, wide = false) {
  const { world } = sim
  const left: Amounts = {}
  const stores = sourcesOf(sim, building, wide).filter((entity) => isStore(sim, entity))
  for (const [resource, amount] of entriesOf(materials)) {
    let rest = amount
    for (const store of stores) rest -= put(world.get(store, Inventory)!, resource, rest)
    if (rest > 1e-9) left[resource] = rest
  }
  dropAtEntity(sim, building, left)
}
