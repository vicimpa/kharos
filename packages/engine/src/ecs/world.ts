import type { Component, ComponentInput, Entity } from './component'
import { change, changeData, type JournalOp, type ReplayOp } from './journal'
import { Store } from './store'
import { Batches } from './query/batch'
import { queryComponents } from './query/iterator'
import type { DataOf, Row } from './query/select'
import { Changes, type ChangeListener } from './events/changes'
import { Observers, type Cleanup } from './events/observers'
import { capture, copyData, indexComponents, nextAfter, type WorldSnapshot } from './snapshot'

/** Чтение состава и наблюдение за миром без права изменять его структуру. */
export type WorldView = Pick<World,
  'all' | 'size' | 'alive' | 'has' | 'get' | 'count' | 'query' | 'batch' | 'observe' | 'onChange'
>

export class World {
  private nextEntity = 1
  private readonly entities = new Set<Entity>()
  /** Хранилища, наблюдатели и слушатели — по номеру компонента. */
  private readonly stores: (Store | undefined)[] = []
  private readonly batches = new Batches(this.stores)
  private readonly observers = new Observers(this.stores)
  private readonly changes = new Changes()
  /** Обходы и обработчики наблюдателей разделяют одну очередь структурных изменений. */
  private iterating = 0
  private readonly deferred: (() => void)[] = []
  private draining = false
  /** Журнал получает операции в порядке применения. Правку на месте записывает touch(). */
  journal?: (op: JournalOp) => void

  /** Все живые сущности. Только читать: менять — через spawn() и destroy(). */
  get all(): ReadonlySet<Entity> {
    return this.entities
  }

  /** Число живых сущностей. */
  get size() {
    return this.entities.size
  }

  /** Во время обхода удаление компонента встанет в очередь за ранее запрошенными добавлениями. */
  get defersStructuralChanges() {
    return this.iterating > 0
  }

  private register(entity: Entity) {
    if (entity >= this.nextEntity) this.nextEntity = entity + 1
    this.entities.add(entity)
    this.journal?.(['spawn', entity])
  }

  spawn(...inputs: ComponentInput[]): Entity {
    const entity = this.nextEntity as Entity
    this.register(entity)
    for (const input of inputs) this.add(entity, input)
    return entity
  }

  alive(entity: Entity) {
    return this.entities.has(entity)
  }

  /** Уничтожает сущность со всеми компонентами. Во время обхода запроса откладывается до его конца. */
  destroy(entity: Entity) {
    if (this.iterating) {
      this.deferred.push(() => this.destroy(entity))
      return
    }
    if (!this.entities.has(entity)) return
    // Очистки наблюдателей могут менять состав мира. Выполним их приказы после удаления всей сущности.
    this.enter()
    try {
      for (const store of this.stores) if (store?.has(entity)) this.detach(entity, store)
      this.entities.delete(entity)
      this.journal?.(['destroy', entity])
    } finally {
      this.leave()
    }
  }

  /**
   * Добавляет компонент. Если он уже есть, начальные значения применяются как set().
   * Во время обхода запроса откладывается до его конца.
   */
  add<T extends object>(entity: Entity, input: ComponentInput<T>) {
    if (this.iterating) {
      this.deferred.push(() => this.add(entity, input))
      return
    }
    if (!this.entities.has(entity)) return
    const component = typeof input === 'function' ? input : input.component
    const init = typeof input === 'function' ? undefined : input.init

    const store = (this.stores[component.id] ??= new Store(component))
    if (store.has(entity)) {
      if (init) this.set(entity, component, init)
      return
    }
    const data = component.create(init)
    store.insert(entity, data)
    this.journal?.(change('add', entity, component.key, data))
    this.changes.mark(entity, component)

    this.enter()
    try {
      this.observers.added(entity, component)
    } finally {
      this.leave()
    }
  }

  /** Убирает компонент. Во время обхода запроса откладывается до его конца. */
  remove(entity: Entity, component: Component) {
    if (this.iterating) {
      this.deferred.push(() => this.remove(entity, component))
      return
    }
    const store = this.stores[component.id]
    if (!store?.has(entity)) return

    this.enter()
    try {
      this.detach(entity, store)
    } finally {
      this.leave()
    }
  }

  private detach(entity: Entity, store: Store) {
    const { component } = store
    this.observers.removing(entity, component)
    store.remove(entity)
    this.journal?.(['remove', entity, component.key])
    this.changes.mark(entity, component)
  }

  has(entity: Entity, component: Component) {
    return this.stores[component.id]?.has(entity) ?? false
  }

  /**
   * Данные компонента или undefined, если его нет. У отслеживаемого компонента это неизменяемый снимок:
   * после set() его нужно прочитать заново.
   */
  get<T extends object>(entity: Entity, component: Component<T>): T | undefined {
    return this.storeOf(component)?.get(entity)
  }

  /**
   * Меняет поля компонента и сообщает об этом подписчикам onChange(). Если значения те же, ничего не происходит.
   * Единственный способ изменить отслеживаемый компонент. Если компонента нет, добавляет его.
   */
  set<T extends object>(entity: Entity, component: Component<T>, patch: Partial<T>) {
    const store = this.storeOf(component)
    const row = store?.rowOf(entity)
    if (!store || row === undefined) return this.add(entity, component(patch))
    if (!store.update(row, patch)) return
    this.journal?.(change('set', entity, component.key, patch))
    this.changes.mark(entity, component)
  }

  /** Сообщает подписчикам, что данные компонента поменяли на месте, в обход set(). */
  touch(entity: Entity, component: Component) {
    if (!this.has(entity, component)) return
    // Журналу — всё значение: что именно поменяли на месте, мир не знает.
    this.journal?.(change('set', entity, component.key, this.get(entity, component)!))
    this.changes.mark(entity, component)
  }

  /** Сколько сущностей с этим компонентом. */
  count(component: Component) {
    return this.stores[component.id]?.entities.length ?? 0
  }

  /** Строка переиспользуется на каждом шаге. Структурные изменения применяются после последнего обхода. */
  query<C extends Component[]>(...components: C): IterableIterator<Row<C>> {
    return queryComponents(this, components, this.stores)
  }

  /** Проходит совпадения в порядке query и возвращает их число. Для досрочного выхода используйте query. */
  batch<C extends Component[]>(components: readonly [...C], visit: (entity: Entity, ...data: DataOf<C>) => void): number {
    this.enter()
    try {
      return this.batches.run<C>(components, visit)
    } finally {
      this.leave()
    }
  }

  /** Обход начался: до его конца состав сущностей не меняется. */
  enter() {
    this.iterating++
  }

  /** Обход кончился: отложенные изменения применяются, когда кончится последний. */
  leave() {
    if (--this.iterating === 0 && this.deferred.length && !this.draining) this.applyDeferred()
  }

  /** При входе в набор вызывается enter, при выходе или отписке — его очистка. Существующие совпадения входят сразу. */
  observe<C extends Component[]>(components: [...C], enter: (entity: Entity, ...data: DataOf<C>) => Cleanup) {
    return this.observers.watch<C>(components, enter, this.query(...components))
  }

  /** Слушатель читает текущее состояние сущности один раз за flush. Возвращает отписку. */
  onChange(component: Component, listener: ChangeListener) {
    return this.changes.listen(component, listener)
  }

  /** Рассылает изменения, накопленные с предыдущего вызова. */
  flush() {
    this.changes.flush()
  }

  /** Уничтожает все сущности. Подписки и наблюдатели остаются. */
  clear() {
    this.batches.clear()
    for (const entity of [...this.entities]) this.destroy(entity)
  }

  /** Сохраняет выбранные компоненты. Хост через keep исключает скрытые сущности. Пустые строки пропускаются. */
  snapshot(components: Component[], keep?: (entity: Entity) => boolean): WorldSnapshot {
    return capture(this.entities, this.nextEntity, this.stores, components, copyData, keep)
  }

  /** Кодируем весь снимок сразу. Ссылки на живые компоненты остаются внутри синхронного вызова. */
  snapshotJson(components: Component[], keep?: (entity: Entity) => boolean): string {
    return JSON.stringify(capture(this.entities, this.nextEntity, this.stores, components, value => value, keep))
  }

  /** Заменяет мир снимком с сохранением номеров и порядка обхода. Наблюдатели остаются активны. */
  restore(snapshot: WorldSnapshot, components: Component[]) {
    if (this.iterating) throw new Error('Нельзя восстанавливать мир во время обхода запроса')
    // Наблюдатели могут вызвать spawn и при очистке прежнего мира, и при загрузке нового.
    const next = nextAfter(snapshot)
    if (this.nextEntity < next) this.setNext(next)
    this.clear()
    if (!this.entities.size) this.setNext(next)

    const byKey = indexComponents(components)
    for (const [id, data] of snapshot.entities) this.insert(id, data, byKey)
    for (const [key, order] of Object.entries(snapshot.order ?? {})) {
      const component = byKey.get(key)
      if (component && Array.isArray(order)) this.restoreStoreOrder(component, order)
    }
  }

  /** Вставляет одну сущность под исходным номером. Клиент так дополняет реплику данными из памяти. */
  insert(id: number, data: Record<string, object>, components: Component[] | Map<string, Component>) {
    if (this.iterating) throw new Error('Нельзя добавлять сущности во время обхода запроса')
    const entity = id as Entity
    this.register(entity)
    const byKey = components instanceof Map ? components : indexComponents(components)
    for (const key of Object.keys(data)) {
      const component = byKey.get(key)
      if (component) this.add(entity, component(copyData(data[key])))
    }
  }

  /** Зеркало применяет операции журнала в исходном порядке. Незнакомые компоненты пропускаются. */
  replay(op: ReplayOp, components: ReadonlyMap<string, Component>) {
    switch (op[0]) {
      case 'spawn': {
        const entity = op[1] as Entity
        if (!this.alive(entity)) this.register(entity)
        return
      }
      case 'order': {
        const component = components.get(op[1])
        if (component) this.restoreStoreOrder(component, op[2])
        return
      }
      case 'destroy':
        return this.destroy(op[1] as Entity)
      case 'next':
        return this.setNext(op[1])
    }
    const component = components.get(op[2])
    if (!component) return
    const entity = op[1] as Entity
    if (op[0] === 'remove') return this.remove(entity, component)
    const data = changeData(op)
    if (op[0] === 'add') this.add(entity, component(data))
    else this.set(entity, component, data)
  }

  /** Уникальный id выдаётся самому Component<T>; add создаёт под ним только Store<T>. */
  private storeOf<T extends object>(component: Component<T>) {
    return this.stores[component.id] as Store<T> | undefined
  }

  private setNext(next: number) {
    if (next === this.nextEntity) return
    this.nextEntity = next
    this.journal?.(['next', next])
  }

  private restoreStoreOrder(component: Component, order: number[]) {
    if (this.iterating) {
      this.deferred.push(() => this.restoreStoreOrder(component, order))
      return
    }
    const store = this.stores[component.id]
    if (!store) return
    store.restoreOrder(order)
    this.journal?.(['order', component.key, order.slice()])
  }

  private applyDeferred() {
    // Наблюдатели дописывают команды в конец той же очереди. Вложенный leave не начинает новый обход.
    this.draining = true
    try {
      for (const command of this.deferred) command()
    } finally {
      this.deferred.length = 0
      this.draining = false
    }
  }
}
