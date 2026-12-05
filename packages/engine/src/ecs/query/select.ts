import type { Component, Entity } from '../component'
import type { Store, Stores } from '../store'

/** Данные компонентов запроса, в том же порядке. */
export type DataOf<C extends Component[]> = { [K in keyof C]: C[K] extends Component<infer T> ? T : never }

/** Строка запроса: сущность и данные её компонентов. */
export type Row<C extends Component[]> = [Entity, ...DataOf<C>]

export function selectStores(components: readonly Component[], available: Stores) {
  const stores: Store[] = []
  for (const component of components) {
    const store = available[component.id]
    if (!store) return
    stores.push(store)
  }
  if (stores.length) return stores
}

/** При равном размере порядок обхода задаёт первый компонент запроса. */
export function smallestStore(stores: Store[]) {
  let driver = stores[0]
  for (let i = 1; i < stores.length; i++) {
    if (stores[i].entities.length < driver.entities.length) driver = stores[i]
  }
  return driver
}
