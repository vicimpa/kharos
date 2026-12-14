import type { Entity } from '@kharos/engine/ecs'
import { BUILDINGS } from '../base/buildings'
import { Building, Drop, Inventory, Position, Site, Unit } from '../components'
import { amountOf, loadOf, put, take } from '../economy/inventory'
import { GOODS, entriesOf, type Amounts } from '../economy/resources'
import type { GameView, Sim } from '../state'

/**
 * Дроп — груз, брошенный на землю: что лежало на складе разрушенного или разобранного здания, в кузове погибшей
 * машины, на отменённой стройке. Это склад без здания на одном тайле и без хозяина: подобрать его может любой
 * грузовик, а свободные везут его в хранилище, руду — на переработку (см. logistics/dispatch.ts). Пустой дроп исчезает,
 * а стройка или развёрнутый MCV поверх дропа его уничтожают.
 */

const EPSILON = 1e-9
export const SCRAP_SECONDS = 180

/** Дроп на тайле или undefined. Дропов немного, поэтому простой перебор. */
export function dropAt(sim: GameView, x: number, y: number): Entity | undefined {
  for (const [entity, position] of sim.world.query(Position, Drop)) if (position.x === x && position.y === y) return entity
  return undefined
}

/** Бросает груз на тайл (x, y): к дропу, который уже там лежит, или новым дропом. Пустое не бросают. */
export function dropItems(sim: Sim, x: number, y: number, items: Amounts) {
  return addPile(sim, x, y, items, false)
}

/** Четверть металла корпуса можно вывезти до выветривания. На одном тайле действует общий срок. */
export function dropScrap(sim: Sim, x: number, y: number, metal: number) {
  const scrap = Math.floor(metal / 4)
  if (scrap >= 1) addPile(sim, x, y, { metal: scrap }, true)
}

function addPile(sim: Sim, x: number, y: number, items: Amounts, scrap: boolean) {
  const goods = GOODS.filter((good) => (items[good] ?? 0) > EPSILON)
  if (!goods.length) return undefined
  const { world } = sim
  const tileX = Math.floor(x)
  const tileY = Math.floor(y)
  const drop = dropAt(sim, tileX, tileY) ?? world.spawn(Position({ x: tileX, y: tileY }), Drop, Inventory())
  const inventory = world.get(drop, Inventory)!
  const pile = world.get(drop, Drop)!
  // Сначала увозят обломки. Если до нового пополнения успели забрать и обычный металл,
  // постоянный остаток не может быть больше того, что ещё лежит на земле.
  const metal = amountOf(inventory, 'metal')
  if (scrap) {
    pile.kept = pile.expires ? Math.min(pile.kept, metal) : metal
    pile.expires = sim.time.tick + Math.round(SCRAP_SECONDS / sim.time.step)
  } else if (pile.expires) {
    pile.kept = Math.min(pile.kept, metal) + Math.max(0, items.metal ?? 0)
  }
  for (const good of goods) inventory.items[good] = amountOf(inventory, good) + items[good]!
  // Дроп принимает только то, что на него бросили: места ровно под груз.
  inventory.capacity = loadOf(inventory)
  return drop
}

/** Кладёт оплаченный или возвращаемый груз в склад, излишек остаётся у получателя на земле. */
export function unloadCargo(sim: Sim, entity: Entity, cargo: Amounts) {
  const inventory = sim.world.get(entity, Inventory)
  const spill: Amounts = {}
  for (const [resource, amount] of entriesOf(cargo)) {
    const left = amount - (inventory ? put(inventory, resource, amount) : 0)
    if (left > EPSILON) spill[resource] = left
  }
  if (Object.keys(spill).length) dropAtEntity(sim, entity, spill)
}

/** Бросает весь груз сущности на землю под ней. */
export function dropCargo(sim: Sim, entity: Entity) {
  const inventory = sim.world.get(entity, Inventory)
  if (inventory && !sim.world.has(entity, Drop)) dropAtEntity(sim, entity, inventory.items)
}

/** У здания груз лежит в середине основания, у юнита — под ним. */
export function dropAtEntity(sim: Sim, entity: Entity, items: Amounts) {
  const { world } = sim
  const position = world.get(entity, Position)
  if (!position) return
  const type = world.get(entity, Building)?.type ?? (world.has(entity, Unit) ? undefined : world.get(entity, Site)?.type)
  const { width, height } = type === undefined ? { width: 0, height: 0 } : BUILDINGS[type]
  dropItems(sim, position.x + Math.floor(width / 2), position.y + Math.floor(height / 2), items)
}

/** Уничтожает дропы под основанием, на котором встаёт здание. */
export function clearDrops(sim: Sim, x: number, y: number, width: number, height: number) {
  const gone: Entity[] = []
  for (const [entity, position] of sim.world.query(Position, Drop)) {
    if (position.x >= x && position.x < x + width && position.y >= y && position.y < y + height) gone.push(entity)
  }
  for (const entity of gone) sim.world.destroy(entity)
}

/** Раз в тик: пустые дропы исчезают. */
export function sweepDrops(sim: Sim) {
  const gone: Entity[] = []
  for (const [entity, pile, inventory] of sim.world.query(Drop, Inventory)) {
    if (pile.expires) {
      const scrap = amountOf(inventory, 'metal') - pile.kept
      if (sim.time.tick >= pile.expires || scrap <= EPSILON) {
        if (scrap > 0) take(inventory, 'metal', scrap)
        pile.kept = pile.expires = 0
        inventory.capacity = loadOf(inventory)
      }
    }
    if (loadOf(inventory) <= EPSILON) gone.push(entity)
  }
  for (const entity of gone) sim.world.destroy(entity)
}
