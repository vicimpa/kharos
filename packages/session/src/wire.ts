import type { Component, Entity, WorldView } from '@kharos/engine/ecs'
import {
  Accumulator, Airlift, Boarding, Passenger, Armed, Assembly, Attached, AutoSale, Batch, Beam, Blast, Building, Builds, Busy, Carrier, Chaser,
  Converting, Deploys, Deposit, Dig, Doomed, Drop, Fetch, Flight, Gate, Glare, Hauler, Health, Interceptor, Inventory, Landing,
  Magazine, ManualSupply, Mark, Missile, Off, Orders, Owner, Path, Pave, Player, Position, Producer, Reactor, Repair, Research,
  Collection, SupplyLine, Scan, Shield, Shot, Silo, Site, Tactics, Trade, Transfer, Turret, Unit, Unreachable, Upgrade, Wanted,
} from '@kharos/sim/components'
import type { Remembered, Sighting } from '@kharos/sim/vision'
import { POSITION, quantize, WIRE_PRECISION, type Motion } from './codec'

/** Округление убирает из рассылки дрожь в последних знаках у стоящих юнитов. */
const round = (_key: string, value: unknown) =>
  typeof value === 'number' && !Number.isInteger(value) ? Math.round(value * WIRE_PRECISION) / WIRE_PRECISION : value

/** Сущность, какой она уходит игроку: JSON компонентов по имени и движение — место и поворот, см. codec.ts. */
export interface Wired {
  parts: ReadonlyMap<string, string>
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
  encode: (data: object, tick: number, slot: WireSlot) => string
  /** Есть у сведений, открытых противнику. Для шахты, ракеты, стрелка и строящейся базы ему видна часть данных. */
  foreign?: true | ((json: string, wired: Wired) => string | undefined)
}

/** Запись живёт от добавления компонента до его удаления. Данные и копия открытых полей относятся к одной сущности. */
interface WireSlot {
  part: WirePart
  /** Неотслеживаемые компоненты сохраняют ссылку при set(). Отслеживаемые читаем через WorldView. */
  data?: object
  cached?: { fields: object; json: string }
  /** Крепления относятся к текущему компоненту Carrier. */
  turrets?: ListSnapshot
  /** Строка последней сводки. При замене компонента заменяется и вся запись. */
  json?: string
}

function project<T extends object>(component: Component<T>, select: (data: T, tick: number) => object, foreign: WirePart['foreign']): WirePart {
  // Читается только значение этого же компонента из мира или сохранённой копии здания.
  return { component, encode: (data, tick) => JSON.stringify(select(data as T, tick), round), foreign }
}

/** ECS может менять данные на месте. Сверяем примитивы, вложенные массивы и объекты кодируем каждый раз. */
function encodeFields<T extends object>(source: T, keys: readonly (keyof T)[], slot: WireSlot) {
  if (!keys.length) return '{}'
  const cached = slot.cached
  if (cached) {
    const previous = cached.fields as Partial<T>
    let i = 0
    while (i < keys.length && previous[keys[i]] === source[keys[i]]) i++
    if (i === keys.length) return cached.json
  }
  const visible: Partial<T> = {}
  let nested = false
  for (const key of keys) {
    const value = source[key]
    visible[key] = value
    if (value !== null && typeof value === 'object') nested = true
  }
  const json = JSON.stringify(visible, round)
  slot.cached = nested ? undefined : { fields: visible, json }
  return json
}

/** Поля, открытые всем, кто видит сущность. Новое поле ECS появляется в сети после решения о его видимости. */
function fields<T extends object>(component: Component<T>, ...keys: (keyof T)[]): WirePart {
  return { component, foreign: true, encode: (data, _tick, slot) => encodeFields(data as T, keys, slot) }
}

/** Эти поля сверяются у каждого пассивного здания. Читаем их напрямую, при совпадении возвращаем прежнюю копию. */
function scalarFields<T extends object>(component: Component<T>, select: (data: T, old?: Partial<T>) => Partial<T>): WirePart {
  return {
    component, foreign: true,
    encode(data, _tick, slot) {
      const cached = slot.cached
      const fields = select(data as T, cached?.fields as Partial<T> | undefined)
      if (cached && fields === cached.fields) return cached.json
      const json = JSON.stringify(fields, round)
      slot.cached = { fields, json }
      return json
    },
  }
}

/** Состояние для владельца, союзника и редактора. У ничейного объекта прежняя видимость полных сведений. */
const side = (component: Component): WirePart => ({ component, encode: data => JSON.stringify(data, round) })

interface ListSnapshot {
  values: number[]
  json: string
}

/** Элементы могут меняться на месте. Копию и строку храним у той же сущности, что и остальные сетевые поля. */
function numberList(key: 'points' | 'turrets', values: number[], previous?: ListSnapshot): ListSnapshot {
  if (previous && previous.values.length === values.length) {
    let i = 0
    while (i < values.length && values[i] === previous.values[i]) i++
    if (i === values.length) return previous
  }
  return { values: values.slice(), json: JSON.stringify({ [key]: values }, round) }
}

const armedFields = ['target', 'until'] as const

function missileCourse(json: string): string {
  const { fromX, fromY, toX, toY, born } = JSON.parse(json) as ReturnType<typeof Missile.create>
  const reach = Math.hypot(toX - fromX, toY - fromY) || 1
  return JSON.stringify({ fromX, fromY, toX: fromX + (toX - fromX) / reach, toY: fromY + (toY - fromY) / reach, born, blind: true }, round)
}

/**
 * Порядок задаёт формат пакета. Для каждого нового сохраняемого компонента надо решить, что получит клиент.
 * Путь уходит только своей стороне. Последствие аварии представлено взрывом Blast.
 */
const transmitted: WirePart[] = [
  fields(Position, 'x', 'y'),
  scalarFields(Building, ({ type, phase, level }, old) =>
    old && old.type === type && old.phase === phase && old.level === level ? old : { type, phase, level }),
  scalarFields(Health, ({ value, max, repairable, regen }, old) =>
    old && old.value === value && old.max === max && old.repairable === repairable && old.regen === regen
      ? old : { value, max, repairable, regen }),
  side(Repair),
  fields(Turret, 'type', 'angle'),
  fields(Attached, 'parent', 'along', 'across'),
  {
    component: Carrier, foreign: true,
    encode(data, _tick, slot) {
      const { turrets } = data as ReturnType<typeof Carrier.create>
      slot.turrets = numberList('turrets', turrets, slot.turrets)
      return slot.turrets.json
    },
  },
  scalarFields(Owner, ({ player }, old) => old && old.player === player ? old : { player }),
  fields(Unit, 'type'),
  // Счёт игрока и груз в трубе (Batch) целиком доступны только своей стороне, см. shownBy в vision/entities.ts.
  fields(Player, 'id', 'credits', 'earned', 'rewards', 'away', 'camera', 'research', 'plan', 'progress', 'lab', 'safe', 'allies', 'head', 'offered', 'asked'),
  { ...fields(Producer, 'queue', 'progress', 'rally'), foreign: undefined },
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
  // Срок рейса постоянный. По нему реплика восстанавливает и часы, и курс челнока между пакетами.
  project(Trade, ({ left, resource, wanted, total, buy }, tick) =>
    ({ resource, wanted, total, buy, until: total ? tick + left : 0 }), undefined),
  side(AutoSale),
  project(Transfer, ({ left, to, x, y, credits, goods, total, done }, tick) =>
    ({ to, x, y, credits, goods, total, done, until: tick + left }), undefined),
  // Тики конца перезарядки и рождения эффекта постоянны при меняющемся таймере.
  {
    component: Armed,
    encode(data, tick, slot) {
      const { target, cooldown } = data as ReturnType<typeof Armed.create>
      return encodeFields({ target, until: cooldown > 0 ? tick + cooldown : 0 }, armedFields, slot)
    },
    foreign: json => JSON.stringify({ until: JSON.parse(json).until }),
  },
  project(Shot, ({ weapon, player, source, target, fromX, fromY, toX, toY, life, blocked, air, age }, tick) =>
    ({ weapon, player, source, target, fromX, fromY, toX, toY, life, blocked, air, born: tick - age }), true),
  project(Blast, ({ size, life, lift, age }, tick) => ({ size, life, lift, born: tick - age }), true),
  fields(Pave, 'kind', 'work', 'done', 'remove'),
  fields(Drop, 'kept', 'expires'),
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
  { ...fields(Magazine, 'ammo'), foreign: undefined },
  project(Flight, ({ seconds, phase }) => ({ seconds: Math.ceil(seconds), phase }), undefined),
  side(Wanted),
  side(ManualSupply),
  side(Airlift),
  project(Boarding, ({ plane }) => ({ plane }), undefined),
  project(Passenger, ({ plane, unit }) => ({ plane, unit: { type: unit.type } }), undefined),
  side(Collection),
  side(SupplyLine),
  { ...fields(Landing, 'height', 'rising', 'x', 'y'), foreign: json => {
    // Пока борт держит обычную высоту, сам факт захода на посадку виден только своей стороне.
    const { height } = JSON.parse(json)
    return height === 1 ? undefined : JSON.stringify({ height })
  } },
]

const foreignParts = new Map(transmitted.map(({ component, foreign }) => [component.key, foreign]))
// Положение живой сущности идёт в двоичной записи движения.
const entityParts = transmitted.filter(part => part.component !== Position)

const partOrder = new Map(entityParts.map((part, at) => [part, at]))
const quietParts = new Set<Component>([Building, Health, Owner])

interface WireLayout {
  slots: WireSlot[]
  quiet: boolean
  snapshot?: Wired
  /** Путь сверяется отдельно от компонентов, доступ к нему зависит от стороны получателя. */
  path?: ListSnapshot
  /** За один тик возможны несколько рассылок, например при входе новой вкладки. */
  checked?: symbol
}

const layouts = new WeakMap<WorldView, Map<Entity, WireLayout>>()

/** Состав сетевых полей пересматривается только при добавлении и удалении компонента. */
function layoutsOf(world: WorldView) {
  const saved = layouts.get(world)
  if (saved) return saved
  const byEntity = new Map<Entity, WireLayout>()
  const changed = (layout: WireLayout) => {
    layout.quiet = layout.slots.length === quietParts.size && layout.slots.every(slot => quietParts.has(slot.part.component))
    layout.snapshot = undefined
  }
  for (const [part, order] of partOrder) {
    world.observe([part.component], (entity, value) => {
      let layout = byEntity.get(entity)
      if (!layout) byEntity.set(entity, (layout = { slots: [], quiet: false }))
      const slot = { part, data: part.component.tracked ? undefined : value }
      const next = layout.slots.findIndex(other => partOrder.get(other.part)! > order)
      layout.slots.splice(next === -1 ? layout.slots.length : next, 0, slot)
      changed(layout)
      return () => {
        layout.slots.splice(layout.slots.indexOf(slot), 1)
        if (!layout.slots.length) byEntity.delete(entity)
        else changed(layout)
      }
    })
  }
  layouts.set(world, byEntity)
  return byEntity
}

const noParts: readonly WireSlot[] = []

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
 * Карта частей остаётся у подключений до их следующей сверки. При правке собираем новую,
 * а при одном лишь движении оставляем ту же карту. Смена состава компонентов сбрасывает snapshot.
 */
function projectEntity(world: WorldView, entity: Entity, tick: number, layout?: WireLayout): Wired {
  const previous = layout?.snapshot
  const slots = layout?.slots ?? noParts
  let changed = false
  for (const slot of slots) {
    const { component, encode } = slot.part
    const value = slot.data ?? world.get(entity, component)
    const json = value === undefined ? undefined : encode(value, tick, slot)
    if (slot.json !== json) {
      slot.json = json
      changed = true
    }
  }
  const player = world.get(entity, Owner)?.player
  const path = player === undefined ? undefined : world.get(entity, Path)
  const points = path && numberList('points', path.points, layout?.path)
  if (layout) layout.path = points
  const route = points?.json
  const owner = player ?? world.get(entity, Missile)?.player ?? world.get(entity, Chaser)?.player
  const motion = motionOf(world, entity)
  let result: Wired
  if (previous && !changed && previous.parts.get(Path.key) === route) {
    result = { parts: previous.parts, owner, drop: previous.drop, motion }
    if (previous.foreign) result.foreign = { parts: previous.foreign.parts, motion }
  } else {
    const parts = new Map<string, string>()
    for (const slot of slots) if (slot.json !== undefined) parts.set(slot.part.component.key, slot.json)
    if (route !== undefined) parts.set(Path.key, route)
    result = { parts, owner, drop: world.has(entity, Drop), motion }
  }
  if (layout) layout.snapshot = result
  return result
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
      const stable = layout?.quiet ? quiet(entity) : undefined
      shared = stable ?? projectEntity(world, entity, tick, layout)
      entities.set(entity, shared)
    }
    const view = editor ? shared : seenBy(shared, viewer, friends)
    // У чужой проекции маршрут уже отфильтрован общими правилами.
    if (view !== shared) return view
    if (!shared.parts.has(Path.key) || ownsPath(shared.owner, viewer, friends)) return shared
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
  const frame = Symbol()
  function quiet(entity: Entity, sight?: Sighting): Wired | undefined {
    const layout = layouts.get(entity)
    if (!layout?.quiet) return
    const old = layout.snapshot
    if (old && layout.checked === frame) return old
    // В quietParts нет Attached. У такого здания обзор содержит его собственные координаты и владельца.
    // Путь передаётся отдельно и в состав сетевых полей не входит.
    if (sight?.width === 0 || world.has(entity, Path)) return
    const position = sight ?? world.get(entity, Position)
    if (!position) return
    layout.checked = frame
    if (old?.motion && !old.parts.has(Path.key) && old.owner === (sight?.owner ?? world.get(entity, Owner)?.player) &&
        old.motion[0] === Math.round(position.x * POSITION) && old.motion[1] === Math.round(position.y * POSITION)) {
      let at = 0
      for (; at < layout.slots.length; at++) {
        const slot = layout.slots[at]
        const { component, encode } = slot.part
        if (slot.json !== encode(slot.data ?? world.get(entity, component)!, tick, slot)) break
      }
      if (at === layout.slots.length) return old
    }
    return projectEntity(world, entity, tick, layout)
  }

  return Object.assign(read, { quiet })
}
