import type { Component, Entity } from '../component'

export type ChangeListener = (entity: Entity) => void

/** Каждая пара «компонент, сущность» попадает в рассылку один раз. Правки из обработчиков ждут следующей рассылки. */
export class Changes {
  private readonly listeners: (Set<ChangeListener> | undefined)[] = []
  private changed = new Map<Component, Set<Entity>>()

  listen(component: Component, listener: ChangeListener) {
    const listeners = (this.listeners[component.id] ??= new Set())
    listeners.add(listener)
    return () => {
      listeners.delete(listener)
    }
  }

  flush() {
    if (!this.changed.size) return
    const changed = this.changed
    this.changed = new Map()
    for (const [component, entities] of changed) {
      const listeners = this.listeners[component.id]
      if (!listeners) continue
      for (const entity of entities) for (const listener of listeners) listener(entity)
    }
  }

  mark(entity: Entity, component: Component) {
    // Без слушателей копить изменения незачем.
    if (!this.listeners[component.id]?.size) return
    let entities = this.changed.get(component)
    if (!entities) this.changed.set(component, (entities = new Set()))
    entities.add(entity)
  }
}
