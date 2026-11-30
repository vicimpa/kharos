import type { Component, Entity } from './component'
import type { ComponentStore } from './componentStore'
import type { DataOf, Row } from './query'

/** То, что возвращает наблюдатель: необязательная функция очистки. */
export type Cleanup = void | (() => void)

interface Observer {
  components: Component[]
  enter: (entity: Entity, ...data: object[]) => Cleanup
  /** Сущности, для которых наблюдатель сейчас запущен, и их очистка. */
  active: Map<Entity, Cleanup>
}

/** Наблюдатели за составом сущностей. Очистка выполняется до удаления компонента. */
export class ComponentObservers {
  private readonly byComponent: (Observer[] | undefined)[] = []

  constructor(private readonly stores: readonly (ComponentStore<object> | undefined)[]) {}

  watch<C extends Component[]>(components: C, enter: (entity: Entity, ...data: DataOf<C>) => Cleanup, existing: Iterable<Row<C>>) {
    const observer: Observer = { components, enter: enter as Observer['enter'], active: new Map() }
    for (const component of components) (this.byComponent[component.id] ??= []).push(observer)
    for (const row of existing) observer.active.set(row[0], observer.enter(...row))

    return () => {
      for (const component of components) {
        this.byComponent[component.id] = this.byComponent[component.id]?.filter(other => other !== observer)
      }
      const cleanups = [...observer.active.values()]
      observer.active.clear()
      for (const cleanup of cleanups) cleanup?.()
    }
  }

  added(entity: Entity, component: Component) {
    const observers = this.byComponent[component.id]
    if (!observers) return
    next: for (const observer of observers) {
      if (observer.active.has(entity)) continue
      const data: object[] = []
      for (const needed of observer.components) {
        const value = this.stores[needed.id]?.get(entity)
        if (value === undefined) continue next
        data.push(value)
      }
      observer.active.set(entity, observer.enter(entity, ...data))
    }
  }

  removing(entity: Entity, component: Component) {
    const observers = this.byComponent[component.id]
    if (!observers) return
    for (const observer of observers) {
      const cleanup = observer.active.get(entity)
      observer.active.delete(entity)
      cleanup?.()
    }
  }
}
