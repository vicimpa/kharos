import type { Component, Entity } from './component'
import type { ComponentStore } from './componentStore'
import type { Row, World } from './world'

export function queryComponents<C extends Component[]>(
  world: World, components: C, available: readonly (ComponentStore<object> | undefined)[],
): IterableIterator<Row<C>> {
  const stores: ComponentStore<object>[] = []
  for (const component of components) {
    const store = available[component.id]
    if (!store) return EMPTY
    stores.push(store)
  }
  if (!stores.length) return EMPTY
  let driver = stores[0]
  for (const store of stores) if (store.entities.length < driver.entities.length) driver = store
  return new Query<Row<C>>(world, stores, driver)
}

const EMPTY: IterableIterator<never> = {
  next: () => ({ done: true, value: undefined }),
  [Symbol.iterator]() {
    return this
  },
}

/** Обход запроса. Массив строки и объект результата одни на весь обход. */
class Query<R extends unknown[]> implements IterableIterator<R> {
  private at = 0
  private started = false
  private done = false
  private readonly row: R
  private readonly result: IteratorResult<R> & { value: R }
  private readonly data: unknown[]
  private readonly entities: Entity[]

  constructor(
    private readonly world: World,
    private readonly stores: ComponentStore<object>[],
    private readonly driver: ComponentStore<object>,
  ) {
    this.row = new Array(stores.length + 1) as unknown as R
    this.result = { done: false, value: this.row }
    this.entities = driver.entities
    this.data = driver.data
  }

  [Symbol.iterator]() {
    return this
  }

  next(): IteratorResult<R> {
    const { entities, data, stores, driver, row } = this
    // Как у генератора: обход начинается с первого шага, а не когда запрос создан.
    if (!this.started && !this.done) {
      this.started = true
      this.world.enter()
    }
    next: while (!this.done && this.at < entities.length) {
      const i = this.at++
      const entity = entities[i]
      row[0] = entity
      for (let j = 0; j < stores.length; j++) {
        const store = stores[j]
        const value = store === driver ? data[i] : store.get(entity)
        if (value === undefined) continue next
        row[j + 1] = value
      }
      return this.result
    }
    return this.finish()
  }

  /** Обход прерван (break, return, исключение): тоже конец. */
  return(): IteratorResult<R> {
    return this.finish()
  }

  private finish(): IteratorResult<R> {
    if (!this.done) {
      this.done = true
      if (this.started) this.world.leave()
    }
    return { done: true, value: undefined }
  }
}
