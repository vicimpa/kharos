import type { Component, Entity } from './component'

const PAGE_SIZE = 1024

/** Индекс строки хранит номер плюс один. Страница выделяется при первой записи и освобождается при последнем удалении. */
class RowIndex {
  private readonly pages: (Uint32Array | undefined)[] = []
  private otherIds?: Map<Entity, number>

  get(entity: Entity) {
    // Арифметика сохраняет старшие биты номеров сущностей из снимков.
    const page = Math.floor(entity / PAGE_SIZE)
    const row = this.pages[page]?.[entity - page * PAGE_SIZE]
    return row ? row - 1 : this.otherIds?.get(entity)
  }

  set(entity: Entity, row: number) {
    if (!Number.isSafeInteger(entity)) {
      // World.insert принимает произвольный числовой ключ. Обычные игровые номера целые.
      this.otherIds ??= new Map()
      this.otherIds.set(entity, row)
      return
    }
    const page = Math.floor(entity / PAGE_SIZE)
    const offset = entity - page * PAGE_SIZE
    // Последняя ячейка хранит число занятых строк страницы.
    const slots = this.pages[page] ??= new Uint32Array(PAGE_SIZE + 1)
    if (!slots[offset]) slots[PAGE_SIZE]++
    slots[offset] = row + 1
  }

  delete(entity: Entity) {
    const page = Math.floor(entity / PAGE_SIZE)
    const offset = entity - page * PAGE_SIZE
    const slots = this.pages[page]
    if (!slots?.[offset]) {
      this.otherIds?.delete(entity)
      return
    }
    if (--slots[PAGE_SIZE] === 0) delete this.pages[page]
    else slots[offset] = 0
  }
}

/** Хранилища мира по номеру компонента. */
export type Stores = readonly (Store | undefined)[]

/** Хранилище одного компонента: плотные массивы сущностей и данных плюс индекс «сущность → место». */
export class Store<T extends object = object> {
  readonly entities: Entity[] = []
  readonly data: T[] = []
  private readonly index = new RowIndex()
  /** Меняется только при изменении состава или порядка строк. */
  revision = 0

  constructor(readonly component: Component<T>) {}

  rowOf(entity: Entity) {
    return this.index.get(entity)
  }

  get(entity: Entity): T | undefined {
    const index = this.index.get(entity)
    return index === undefined ? undefined : this.data[index]
  }

  has(entity: Entity) {
    return this.index.get(entity) !== undefined
  }

  insert(entity: Entity, value: T) {
    this.revision++
    this.index.set(entity, this.entities.length)
    this.entities.push(entity)
    this.data.push(value)
  }

  /** Возвращает true только при фактической правке. Отслеживаемое значение заменяется целиком. */
  update(row: number, patch: Partial<T>): boolean {
    const current = this.data[row]
    for (const key in patch) {
      if (patch[key] === current[key]) continue
      if (this.component.tracked) this.data[row] = Object.freeze({ ...current, ...patch })
      else Object.assign(current, patch)
      return true
    }
    return false
  }

  /** Порядок для снимка нужен, только когда он отличается от порядка включённых сущностей. */
  snapshotOrder(rank: ReadonlyMap<Entity, number>) {
    let previous = -1
    for (const entity of this.entities) {
      const index = rank.get(entity)
      if (index === undefined) continue
      if (index < previous) return this.entities.filter(id => rank.has(id))
      previous = index
    }
  }

  /** Восстанавливает очередность без повторной рассылки изменений наблюдателям. */
  restoreOrder(order: number[]) {
    this.revision++
    let nextIndex = 0
    for (const id of order) {
      const entity = id as Entity
      const from = this.index.get(entity)
      // Старый формат мог содержать компонент, который убрала миграция.
      if (from === undefined || from < nextIndex) continue
      if (from !== nextIndex) {
        const other = this.entities[nextIndex]
        const value = this.data[nextIndex]
        this.entities[nextIndex] = entity
        this.data[nextIndex] = this.data[from]
        this.entities[from] = other
        this.data[from] = value
        this.index.set(entity, nextIndex)
        this.index.set(other, from)
      }
      nextIndex++
    }
  }

  /** На место удалённого встаёт последний: массивы остаются плотными. */
  remove(entity: Entity) {
    this.revision++
    const index = this.index.get(entity)!
    const last = this.entities.length - 1
    if (index !== last) {
      const moved = this.entities[last]
      this.entities[index] = moved
      this.data[index] = this.data[last]
      this.index.set(moved, index)
    }
    this.entities.pop()
    this.data.pop()
    this.index.delete(entity)
  }
}
