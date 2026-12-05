import type { Component, Entity, WorldView } from '@kharos/engine/ecs'
import {
  Accumulator, Armed, Assembly, Attached, Batch, Beam, Blast, Building, Builds, Busy, Carrier, Chaser,
  Converting, Deploys, Deposit, Dig, Doomed, Drop, Fetch, Gate, Glare, Hauler, Health, Interceptor, Inventory,
  Magazine, Mark, Missile, Off, Orders, Owner, Path, Pave, Player, Position, Producer, Reactor, Repair, Research,
  Scan, Shield, Shot, Silo, Site, Tactics, Trade, Transfer, Turret, Unit, Unreachable, Upgrade, Wanted,
} from '@kharos/sim/components'
import type { Remembered } from '@kharos/sim/vision'
import { POSITION, quantize, WIRE_PRECISION, type Motion } from './codec'

/** Округление убирает из рассылки дрожь в последних знаках у стоящих юнитов. */
const round = (_key: string, value: unknown) =>
  typeof value === 'number' && !Number.isInteger(value) ? Math.round(value * WIRE_PRECISION) / WIRE_PRECISION : value

/** Сущность, какой она уходит игроку: JSON компонентов по имени и движение — место и поворот, см. codec.ts. */
export interface Wired {
  parts: Map<string, string>
  motion?: Motion
  /** Чей это: чужим видны только разрешённые поля. undefined — ничей. */
  owner?: number
  /** Склад ящика с грузом виден всем: это не тайна хозяина. */
  drop?: boolean
  /** Та же сущность глазами чужого игрока: собирается один раз, когда понадобится. */
  foreign?: Wired
}

interface WirePart {
  component: Component
  encode: (data: object, tick: number) => string
  /** Есть у сведений, открытых противнику. Для шахты, ракеты, стрелка и строящейся базы ему видна часть данных. */
  foreign?: true | ((json: string, wired: Wired) => string | undefined)
}

function project<T extends object>(component: Component<T>, select: (data: T, tick: number) => object, foreign: WirePart['foreign']): WirePart {
  // Читается только значение этого же компонента из мира или сохранённой копии здания.
  return { component, encode: (data, tick) => JSON.stringify(select(data as T, tick), round), foreign }
}

/** Поля, открытые всем, кто видит сущность. Новое поле ECS появляется в сети после решения о его видимости. */
function fields<T extends object>(component: Component<T>, ...keys: (keyof T)[]): WirePart {
  const cache = new WeakMap<T, { fields: Partial<T>; json: string }>()
  return {
    component,
    foreign: true,
    encode(data) {
      if (!keys.length) return '{}'
      const source = data as T
      const cached = cache.get(source)
      if (cached && keys.every(key => cached.fields[key] === source[key])) return cached.json
      const visible: Partial<T> = {}
      let nested = false
      for (const key of keys) {
        const value = source[key]
        visible[key] = value
        if (value !== null && typeof value === 'object') nested = true
      }
      const json = JSON.stringify(visible, round)
      // ECS может менять данные на месте. Сверяем примитивы, вложенные массивы и объекты кодируем каждый раз.
      if (!nested) cache.set(source, { fields: visible, json })
      else if (cached) cache.delete(source)
      return json
    },
  }
}

/** Состояние для владельца, союзника и редактора. У ничейного объекта прежняя видимость полных сведений. */
const side = (component: Component): WirePart => ({ component, encode: data => JSON.stringify(data, round) })

function missileCourse(json: string): string {
  const { fromX, fromY, toX, toY, born } = JSON.parse(json) as ReturnType<typeof Missile.create>
  const reach = Math.hypot(toX - fromX, toY - fromY) || 1
  return JSON.stringify({ fromX, fromY, toX: fromX + (toX - fromX) / reach, toY: fromY + (toY - fromY) / reach, born, blind: true }, round)
}

/**
 * Порядок задаёт формат пакета. Для каждого нового сохраняемого компонента надо решить, что получит клиент.
 * Путь уходит отдельно своим через pathOf. Последствие аварии представлено взрывом Blast.
 */
const transmitted: WirePart[] = [
  fields(Position, 'x', 'y'),
  fields(Building, 'type', 'phase', 'level'),
  fields(Health, 'value', 'max', 'repairable', 'regen'),
  side(Repair),
  fields(Turret, 'type', 'angle'),
  fields(Attached, 'parent', 'along', 'across'),
  fields(Carrier, 'turrets'),
  fields(Owner, 'player'),
  fields(Unit, 'type'),
  // Счёт игрока и груз в трубе (Batch) целиком доступны только своей стороне, см. shownBy в vision/entities.ts.
  fields(Player, 'id', 'credits', 'earned', 'rewards', 'away', 'camera', 'research', 'plan', 'progress', 'lab', 'safe', 'allies', 'head', 'offered', 'asked'),
  side(Producer),
  fields(Converting, 'left', 'total'),
  { ...fields(Deploys, 'x', 'y', 'misses'), foreign: (json, wired) => wired.parts.has(Converting.key) ? json : undefined },
  fields(Site, 'type', 'progress', 'demolish', 'undo'),
  side(Builds),
  side(Fetch),
  fields(Deposit, 'mined', 'spent'),
  side(Hauler),
  { ...fields(Inventory, 'items', 'capacity', 'accepts', 'limits', 'reserve'), foreign: (json, wired) => wired.drop ? json : undefined },
  project(Beam, ({ radius, rate, give, take, links }) => ({
    radius, rate, give, take, links: links?.map(({ target, pulling, resource }) => ({ target, pulling, resource })),
  }), true),
  side(Assembly),
  side(Trade),
  side(Transfer),
  // Тики конца перезарядки и рождения эффекта постоянны при меняющемся таймере.
  project(Armed, ({ target, cooldown }, tick) => ({ target, until: cooldown > 0 ? tick + cooldown : 0 }),
    json => JSON.stringify({ until: JSON.parse(json).until })),
  project(Shot, ({ weapon, player, source, target, fromX, fromY, toX, toY, life, blocked, air, age }, tick) =>
    ({ weapon, player, source, target, fromX, fromY, toX, toY, life, blocked, air, born: tick - age }), true),
  project(Blast, ({ size, life, lift, age }, tick) => ({ size, life, lift, born: tick - age }), true),
  fields(Pave, 'kind', 'work', 'done', 'remove'),
  fields(Drop),
  side(Tactics),
  fields(Doomed, 'left', 'scuttled'),
  side(Orders),
  fields(Off),
  fields(Busy),
  fields(Batch, 'from', 'to', 'resource', 'amount', 'sent', 'arrive', 'push', 'path'),
  fields(Upgrade, 'progress', 'scale'),
  fields(Research, 'speed', 'lack'),
  project(Scan, ({ x, y, tick, dark }) => ({ x, y, tick, dark }), undefined),
  fields(Gate, 'open'),
  fields(Shield, 'charge', 'hit', 'down'),
  side(Accumulator),
  project(Reactor, ({ left }) => ({ left: left > 0 ? 1 : 0 }), undefined),
  { ...fields(Silo, 'progress', 'ticks', 'cost', 'ready', 'start', 'toX', 'toY'), foreign: json => JSON.stringify({ start: JSON.parse(json).start }) },
  { ...fields(Missile, 'fromX', 'fromY', 'toX', 'toY', 'born'), foreign: missileCourse },
  side(Interceptor),
  fields(Chaser, 'fromX', 'fromY', 'toX', 'toY', 'lift', 'born', 'arrive', 'player', 'missile'),
  fields(Mark, 'kind', 'until', 'player'),
  fields(Glare, 'radius', 'until'),
  fields(Dig, 'kind', 'cost', 'work', 'peakX', 'peakY'),
  side(Unreachable),
  side(Magazine),
  side(Wanted),
]

const foreignParts = new Map(transmitted.map(({ component, foreign }) => [component.key, foreign]))
// Положение живой сущности идёт в двоичной записи движения.
const entityParts = transmitted.filter(part => part.component !== Position)

const partOrder = new Map(entityParts.map((part, at) => [part, at]))
const quietParts = new Set<Component>([Building, Health, Owner])

interface WireLayout {
  parts: WirePart[]
  /** Неотслеживаемые компоненты сохраняют ссылку при set(). Отслеживаемые читаем через WorldView. */
  data: (object | undefined)[]
  quiet: boolean
  snapshot?: Wired
}

const layouts = new WeakMap<WorldView, Map<Entity, WireLayout>>()

/** Состав сетевых полей пересматривается только при добавлении и удалении компонента. */
function layoutsOf(world: WorldView) {
  const saved = layouts.get(world)
  if (saved) return saved
  const byEntity = new Map<Entity, WireLayout>()
  const changed = (layout: WireLayout) => {
    layout.quiet = layout.parts.length === quietParts.size && layout.parts.every(part => quietParts.has(part.component))
    layout.snapshot = undefined
  }
  for (const [part, order] of partOrder) {
    world.observe([part.component], (entity, value) => {
      let layout = byEntity.get(entity)
      if (!layout) byEntity.set(entity, (layout = { parts: [], data: [], quiet: false }))
      const next = layout.parts.findIndex(other => partOrder.get(other)! > order)
      const at = next === -1 ? layout.parts.length : next
      layout.parts.splice(at, 0, part)
      layout.data.splice(at, 0, part.component.tracked ? undefined : value)
      changed(layout)
      return () => {
        const at = layout.parts.indexOf(part)
        layout.parts.splice(at, 1)
        layout.data.splice(at, 1)
        if (!layout.parts.length) byEntity.delete(entity)
        else changed(layout)
      }
    })
  }
  layouts.set(world, byEntity)
  return byEntity
}

const noParts: readonly WirePart[] = []

/**
 * Владелец и союзники получают полный набор компонентов. У противника виден пуск шахты и курс ракеты.
 * У ничейных объектов видны общие сведения, включая содержимое дропа.
 */
function seenBy(wired: Wired, viewer: number, friends: readonly number[] = []): Wired {
  if (wired.owner === undefined || wired.owner === 0 || wired.owner === viewer || friends.includes(wired.owner)) return wired
  if (!wired.foreign) {
    const parts = new Map<string, string>()
    for (const [key, json] of wired.parts) {
      const allow = foreignParts.get(key)
      const visible = allow === true ? json : allow?.(json, wired)
      if (visible !== undefined) parts.set(key, visible)
    }
    wired.foreign = { parts, motion: wired.motion }
  }
  return wired.foreign
}

/**
 * Сущность, какой она уходит игрокам, кроме пути: хозяину целиком, чужим — через seenBy; пусто — сущности в сети нечего показать. Не зависит от того,
 * кто смотрит: хост собирает её раз за тик и раздаёт всем, кто её видит. Турель на носителе клиент ставит на место
 * сам: её место меняется с каждым шагом носителя.
 */
function projectEntity(world: WorldView, entity: Entity, tick: number, components: readonly WirePart[], data?: WireLayout['data']): Wired {
  const parts = new Map<string, string>()
  for (let at = 0; at < components.length; at++) {
    const { component, encode } = components[at]
    const value = data?.[at] ?? world.get(entity, component)
    if (value !== undefined) parts.set(component.key, encode(value, tick))
  }
  const owner = world.get(entity, Owner)?.player ?? world.get(entity, Missile)?.player ?? world.get(entity, Chaser)?.player
  return { parts, owner, drop: world.has(entity, Drop), motion: motionOf(world, entity) }
}

/** Застывшие публичные поля последнего наблюдения. Активные системы и частные поля остаются в живой проекции. */
export function rememberedWire({ Position, Building, Owner, Health, Site }: Remembered): string {
  return JSON.stringify({ Ghost: {}, Position, Building, Owner, Health, Site }, round)
}

/** Движение сущности, каким оно уходит в сеть; undefined — места у неё нет или клиент находит его сам (турель на носителе). */
function motionOf(world: WorldView, entity: Entity): Motion | undefined {
  if (world.has(entity, Attached) && world.has(entity, Turret)) return undefined
  const position = world.get(entity, Position)
  if (!position) return undefined
  return quantize(position.x, position.y, world.get(entity, Unit)?.facing)
}

const ownsPath = (owner: number | undefined, viewer: number, friends: readonly number[]) =>
  owner === viewer || (owner !== undefined && friends.includes(owner))
const routes = new WeakMap<number[], { points: number[]; json: string }>()

function pathJson({ points }: ReturnType<typeof Path.create>) {
  const known = routes.get(points)
  if (known && known.points.length === points.length && points.every((point, index) => point === known.points[index])) return known.json
  const json = JSON.stringify({ points }, round)
  routes.set(points, { points: points.slice(), json })
  return json
}

/** Чтение одной сущности вне групповой рассылки. */
export function wireOf(world: WorldView, entity: Entity, viewer: number, tick: number, friends: readonly number[] = []): Wired {
  return createWireFrame(world, tick)(entity, viewer, friends, false)
}

/** Одна рассылка неизменяемого тика. Поля сущности и маршрут её стороны сериализуются один раз для всех вкладок. */
export function createWireFrame(world: WorldView, tick: number) {
  const layouts = layoutsOf(world)
  const entities = new Map<Entity, Wired>()
  const withoutRoutes = new Map<Entity, Wired>()
  const read = (entity: Entity, viewer: number, friends: readonly number[], editor: boolean): Wired => {
    let shared = entities.get(entity)
    if (!shared) {
      const layout = layouts.get(entity)
      shared = quiet(entity) ?? projectEntity(world, entity, tick, layout?.parts ?? noParts, layout?.data)
      entities.set(entity, shared)
    }
    const view = editor ? shared : seenBy(shared, viewer, friends)
    // У чужой проекции маршрут уже отфильтрован общими правилами.
    if (view !== shared) return view
    const path = world.get(entity, Path)
    if (!path) return shared
    const owner = world.get(entity, Owner)?.player
    if (owner === undefined) return shared
    if (ownsPath(owner, viewer, friends)) {
      if (!shared.parts.has(Path.key)) shared.parts.set(Path.key, pathJson(path))
      return shared
    }
    // Редактор и зритель ничейного юнита видят его компоненты, кроме маршрута.
    let restricted = withoutRoutes.get(entity)
    if (!restricted) {
      const parts = new Map(shared.parts)
      parts.delete(Path.key)
      restricted = { parts, motion: shared.motion }
      withoutRoutes.set(entity, restricted)
    }
    return restricted
  }

  // Пассивные здания попадают в очередь по изменению сетевого состояния. Данные ECS читаются как обычно, в том числе
  // после правки на месте. Смена состава компонентов возвращает сущность к обычному обходу.
  const quietStates = new Map<Entity, Wired>()
  function quiet(entity: Entity): Wired | undefined {
    const layout = layouts.get(entity)
    if (!layout?.quiet || world.has(entity, Path)) return
    const checked = quietStates.get(entity)
    if (checked) return checked
    const old = layout.snapshot
    const position = world.get(entity, Position)
    if (!position || world.has(entity, Attached)) return
    const owner = world.get(entity, Owner)?.player
    if (old?.motion && old.owner === owner &&
        old.motion[0] === Math.round(position.x * POSITION) && old.motion[1] === Math.round(position.y * POSITION) &&
        layout.parts.every(({ component, encode }, at) => old.parts.get(component.key) === encode(layout.data[at] ?? world.get(entity, component)!, tick))) {
      quietStates.set(entity, old)
      return old
    }
    const next = projectEntity(world, entity, tick, layout.parts, layout.data)
    layout.snapshot = next
    quietStates.set(entity, next)
    return next
  }

  return Object.assign(read, { quiet })
}
