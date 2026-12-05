import type { Component, Entity } from '../component'
import type { Store, Stores } from '../store'
import { selectStores, smallestStore, type DataOf } from './select'

type Visit = (entity: Entity, ...data: object[]) => void

/** Один кэш на мир. Для одного компонента строки уже лежат подряд. */
export class Batches {
  private readonly cache = new Map<string, Batch>()

  constructor(private readonly stores: Stores) {}

  clear() {
    this.cache.clear()
  }

  run<C extends Component[]>(components: readonly [...C], visit: (entity: Entity, ...data: DataOf<C>) => void) {
    if (!components.length) return 0
    // Хранилища выбраны ровно в порядке C, внутренние циклы получают данные в том же порядке.
    const apply = visit as Visit
    if (components.length === 1) {
      const store = this.stores[components[0].id]
      if (!store) return 0
      const { entities, data } = store
      for (let i = 0; i < entities.length; i++) apply(entities[i], data[i])
      return entities.length
    }
    let key = ''
    for (const component of components) key += ',' + component.id
    let batch = this.cache.get(key)
    if (!batch) {
      const stores = selectStores(components, this.stores)
      if (!stores) return 0
      batch = new Batch(stores)
      this.cache.set(key, batch)
    }
    return batch.run(apply)
  }
}

/** Плотная таблица номеров строк в порядке компонентов запроса. Объекты читаются
 * на месте: set может заменить отслеживаемый компонент даже посреди прохода. */
class Batch {
  private readonly revisions: number[] = []
  private rows = new Uint32Array(0)
  private end = 0

  constructor(private readonly stores: Store[]) {}

  private prepare() {
    const { stores } = this
    const driver = smallestStore(stores)
    const width = stores.length
    const size = driver.entities.length * width
    if (this.rows.length < size) this.rows = new Uint32Array(Math.max(size, this.rows.length * 2))
    const rows = this.rows
    let end = 0
    next: for (let i = 0; i < driver.entities.length; i++) {
      const entity = driver.entities[i]
      for (let j = 0; j < width; j++) {
        const store = stores[j]
        const row = store === driver ? i : store.rowOf(entity)
        if (row === undefined) continue next
        rows[end + j] = row
      }
      end += width
    }
    this.end = end
    for (let j = 0; j < width; j++) this.revisions[j] = stores[j].revision
  }

  run(visit: Visit) {
    const { stores } = this
    for (let j = 0; j < stores.length; j++) {
      if (this.revisions[j] !== stores[j].revision) {
        this.prepare()
        break
      }
    }

    // Число аргументов постоянно во всём цикле. Без сборки кортежа и spread на каждой строке.
    const { rows, end } = this
    const { entities, data: a } = stores[0]
    const b = stores[1].data
    if (stores.length === 2) {
      for (let i = 0; i < end; i += 2) visit(entities[rows[i]], a[rows[i]], b[rows[i + 1]])
    } else if (stores.length === 3) {
      const c = stores[2].data
      for (let i = 0; i < end; i += 3) visit(entities[rows[i]], a[rows[i]], b[rows[i + 1]], c[rows[i + 2]])
    } else if (stores.length === 4) {
      const c = stores[2].data
      const d = stores[3].data
      for (let i = 0; i < end; i += 4) visit(entities[rows[i]], a[rows[i]], b[rows[i + 1]], c[rows[i + 2]], d[rows[i + 3]])
    } else {
      const data: object[] = []
      for (let i = 0; i < end; i += stores.length) {
        for (let j = 0; j < stores.length; j++) data[j] = stores[j].data[rows[i + j]]
        visit(entities[rows[i]], ...data)
      }
    }
    return end / stores.length
  }
}
