import type { Component, Entity } from './component'

/** Хранилище одного компонента: плотные массивы сущностей и данных плюс индекс «сущность → место». */
export class ComponentStore<T extends object> {
  readonly entities: Entity[] = []
  readonly data: T[] = []
  private readonly index = new Map<Entity, number>()

  constructor(readonly component: Component<T>) {}

  get(entity: Entity): T | undefined {
    const index = this.index.get(entity)
    return index === undefined ? undefined : this.data[index]
  }

  has(entity: Entity) {
    return this.index.has(entity)
  }

  insert(entity: Entity, value: T) {
    this.index.set(entity, this.entities.length)
    this.entities.push(entity)
    this.data.push(value)
  }

  replace(entity: Entity, value: T) {
    this.data[this.index.get(entity)!] = value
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
