import type { Component, Entity } from './component'
import type { Stores } from './store'

/** Снимок мира в виде, пригодном для JSON: сущности с данными их компонентов по именам. */
export interface WorldSnapshot {
  /** Номер, который получит следующая новая сущность. */
  next: number
  entities: [id: number, components: Record<string, object>][]
  /** Порядок обхода тех хранилищ, где он отличается от порядка сущностей в снимке. */
  order?: Record<string, number[]>
}

/** Копия данных компонента. Данные сохраняемых компонентов обязаны переживать JSON. */
export const copyData = <T>(value: T): T => JSON.parse(JSON.stringify(value))

export function capture(
  all: ReadonlySet<Entity>, next: number, stores: Stores,
  components: Component[], read: (value: object) => object, keep?: (entity: Entity) => boolean,
): WorldSnapshot {
  const entities: WorldSnapshot['entities'] = []
  const rank = new Map<Entity, number>()
  for (const entity of all) {
    if (keep && !keep(entity)) continue
    const data: [string, object][] = []
    for (const component of components) {
      const value = stores[component.id]?.get(entity)
      if (value !== undefined) data.push([component.key, read(value)])
    }
    if (!data.length) continue
    rank.set(entity, entities.length)
    // fromEntries создаёт обычный объект JSON даже для ключа __proto__.
    entities.push([entity, Object.fromEntries(data)])
  }
  const orders: [string, number[]][] = []
  for (const component of components) {
    const order = stores[component.id]?.snapshotOrder(rank)
    if (order) orders.push([component.key, order])
  }
  const snapshot: WorldSnapshot = { next, entities }
  if (orders.length) snapshot.order = Object.fromEntries(orders)
  return snapshot
}

export function indexComponents(components: Component[]) {
  return new Map(components.map(component => [component.key, component]))
}

/** Старый снимок может не содержать next или занижать его. */
export function nextAfter(snapshot: WorldSnapshot) {
  let next = Number.isSafeInteger(snapshot.next) ? Math.max(1, snapshot.next) : 1
  for (const [id] of snapshot.entities) next = Math.max(next, id + 1)
  return next
}
