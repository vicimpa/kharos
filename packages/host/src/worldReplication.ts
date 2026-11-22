import type { Entity } from '@kharos/ecs'
import type { ServerMessage, ViewBox } from '@kharos/protocol'
import { POSITION, encodeDelta, type Motion, type ShotRecord } from '@kharos/protocol/codec'
import { pathOf, rememberedWire, seenBy, sharedWireOf, type Wired } from '@kharos/protocol/wire'
import { observeBuildings, type Remembered } from '@kharos/sim-ts/buildMemory'
import { alliesOf, shownBy, sightingOf, type Sighting, type Sim } from '@kharos/sim-ts'
import { Armed, Blast, Burst, Doomed, Gate, Glare, Health, Interceptor, Mark, Owner, Path, Player, Scan, Shield, Shot, Silo } from '@kharos/sim-ts/components'
import { TRACE_CELL, type Trace } from '@kharos/sim-ts/traces'
import { createMapReplication, type Recipient, type Send } from './mapReplication'

/** Сколько сущностей подключение сверяет за один заход круга, см. Host.advance. */
const BATCH = 24
/**
 * Какую долю тика хост может занять симуляцией и рассылкой вместе, если не сказано иначе, и сколько мс на очередь
 * рассылки есть всегда, даже когда симуляция съела всё.
 */
const TICK_SHARE = 0.8
const SEND_LEAST = 4
/**
 * Как делится байтовый бюджет подключения на тик. Следам — TRACE_SHARE. Новые выстрелы и взрывы уходят сразу, пока
 * кадр не набрал FLEETING_SHARE: в большом бою на экране их сотни за тик, и без предела они съедали бы канал
 * целиком. Очереди остаётся остальное и не меньше QUEUE_SHARE, сколько бы ни заняло обязательное: иначе юниты
 * на экране стояли бы.
 */
const TRACE_SHARE = 0.15
const FLEETING_SHARE = 0.35
const QUEUE_SHARE = 0.5
/** Во что обходится один след в сообщении traces, в байтах: для бюджета, на глаз. */
const TRACE_BYTES = 100
/** Веса в очереди рассылки, см. begin: на экране игрока, в запасе вокруг экрана, едет, в бою. */
const ON_SCREEN = 8
const NEAR_SCREEN = 3
const MOVING = 2
const FIGHTING = 2
/** Запас вокруг экрана — доля его стороны, но не меньше стольких тайлов: туда камера доедет раньше, чем придёт её новое место. */
const SCREEN_MARGIN = 0.25
const SCREEN_MARGIN_LEAST = 6
/** Сколько тиков после попадания сущность считается «в бою». */
const HOT_TICKS = 20
/**
 * Притихшая сущность — столько сверок подряд не менялась: таких на большой базе десятки тысяч (покрытие, трубы,
 * склады без дела), а меняется за тик пара штук. Она сверяется не каждый тик, а раз в QUIET_TICKS, на экране игрока —
 * раз в QUIET_ON_SCREEN: там игрок ждёт ответа на свои команды; едущая и в бою — как обычно. Ожила — первое изменение
 * придёт с опозданием не больше этого, дальше снова каждый тик.
 */
const QUIET_CHECKS = 10
const QUIET_TICKS = 20
const QUIET_ON_SCREEN = 2
/**
 * Компоненты событий: подолгу не меняются, а потом важно каждое мгновение — вспышка радара гаснет за полторы секунды,
 * ворота пропускают сейчас. Сущность с ними не притихает никогда; их сотни, а не десятки тысяч.
 */
const LIVELY = [Scan, Gate, Silo, Interceptor, Shield, Mark, Glare, Doomed, Burst].map((component) => component.key)
/** Корзин в очереди рассылки: по четыре на каждое удвоение приоритета, см. bucketOf. */
const BUCKETS = 64
/** Во что кадру обходится запись движения, выстрел, обёртка записи set и номер в remove, в байтах: для бюджета, на глаз. */
const MOTION_BYTES = 13
const SHOT_BYTES = 30
const SET_BYTES = 10
const REMOVE_BYTES = 6
const PATH_KEY = JSON.stringify(Path.key)

/**
 * Корзина по приоритету: чем он выше, тем корзина старше. Внутри корзины порядок случайный, поэтому корзины узкие —
 * четверть удвоения; приоритет растёт с возрастом, и отложенное само переходит в корзину старше.
 */
const bucketOf = (priority: number) => {
  if (priority < 4) return priority
  const high = 31 - Math.clz32(priority)
  return Math.min(BUCKETS - 1, high * 4 + ((priority >> (high - 2)) & 3))
}

/** Что подключение знает о сущности: какой она ему ушла и когда хост последний раз сверял её с миром. */
interface Known {
  owner: number
  /** JSON компонентов по имени — как в Wired; путь — отдельно, он свой у каждого игрока. */
  parts: ReadonlyMap<string, string>
  path?: string
  motion?: Motion
  /** Тик последней сверки: возраст в очереди считается от него. */
  checked: number
  /** Проход рассылки, в котором сущность последний раз была в обзоре: не нынешний — её больше не видно. */
  seen: number
  /** Клиент о ней слышал: о пропаже такой ему надо сказать. */
  told: boolean
  /** Сколько сверок подряд она не менялась, см. QUIET_CHECKS. */
  quiet: number
  /**
   * Последний тик, когда её место у подключения было верным: притихшую не сверяют, но что она не сдвинулась, видно
   * каждый тик. От него считается срок движения — тронувшаяся с места едет к новому месту за те тики, что ехала.
   */
  still: number
}
/** Мир, каким его знает подключение. */
type View = Map<number, Known>

/** Что о сущности нужно очереди рассылки — одно на всех игроков, раз за тик. */
interface Brief {
  /** Есть ли у неё место на карте и где оно, в тайлах; у турели на носителе — место носителя. */
  placed: boolean
  x: number
  y: number
  /** В бою: целится, недавно получила попадание или сама выстрел. */
  hot: boolean
  /** Чей это счёт игрока; 0 — это не счёт. */
  account: number
  /** Выстрел или взрыв: живёт несколько тиков. aim — в чьё оно летит; 0 — ни в чьё. */
  fleeting: boolean
  aim: number
}

/** Кадр изменений мира для одного подключения, пока он собирается. */
interface Frame {
  sight?: string
  traces?: Trace[]
  send: Send
  player: number
  god: boolean
  known: View
  pass: number
  /** Союзники игрока: их сущности идут ему целиком, как свои. */
  friends: readonly number[]
  set: string[]
  unset: [number, string[]][]
  remove: number[]
  motions: [number, Motion, number][]
  shots: ShotRecord[]
  /** Очередь необязательного: номера сущностей по корзинам, см. bucketOf; bucket и at — докуда она разобрана. */
  queue: number[][]
  bucket: number
  at: number
  /** Сколько в очереди ещё не сверено. */
  queued: number
  /** Сколько байт кадр уже набрал, примерно, и больше скольких в него не кладётся необязательное. */
  bytes: number
  most: number
}

/** Лимиты на один тик хоста и на байты в секунду для одного подключения. */
export interface SendBudget {
  ms?: number
  bytes?: number
}

/** Всё, что получатель уже знает о сущностях и следах. Полный снимок начинает учёт заново. */
interface SentWorld {
  ghosts: Map<number, Remembered>
  friends: readonly number[]
  sightRevision?: number
  entities: View
  traces: WeakSet<Trace>
  traceCells?: ReadonlySet<number>
}

/** Снимки и дельты одного мира. Права и положение камеры принадлежат сессии, историю доставки ведёт репликация. */
export function createWorldReplication(
  sim: Sim,
  peers: ReadonlySet<Recipient>,
  views: ReadonlyMap<Recipient, ViewBox>,
  budget?: SendBudget,
) {
  const mapLayers = createMapReplication(sim)
  const sent = new WeakMap<Recipient, SentWorld>()
  let stateSize = 0

  /** Рядом ли точка с экраном подключения: на нём или в запасе вокруг, см. SCREEN_MARGIN. Камеры нет — рядом всё. */
  const nearOf = (box: ViewBox | undefined) => {
    if (!box) return () => true
    const marginX = Math.max(SCREEN_MARGIN_LEAST, (box.right - box.left) * SCREEN_MARGIN)
    const marginY = Math.max(SCREEN_MARGIN_LEAST, (box.bottom - box.top) * SCREEN_MARGIN)
    const left = box.left - marginX
    const top = box.top - marginY
    const right = box.right + marginX
    const bottom = box.bottom + marginY
    return (x: number, y: number) => x >= left && x <= right && y >= top && y <= bottom
  }

  /**
   * Следы, которые подключение видит и ещё не получало. Новые проверяются каждый тик. При смене обзора и при
   * повторном обходе отложенного проверяются также старые следы. Полный обход смотрит только
   * ячейки, где игрок видит хоть что-то сейчас или видел при прошлом обходе: в остальных ничего не поменялось.
   * most — сколько следов влезает в бюджет тика: за экраном игрока берётся не больше половины, а что не влезло,
   * найдётся при следующем обходе.
   */
  const traces = (peer: Recipient, sweep: boolean, most: number) => {
    const history = sent.get(peer)!
    const known = history.traces
    const found: Trace[] = []
    const near = nearOf(views.get(peer))
    const editor = peer.mode === 'editor'
    const sees = editor ? () => true : sim.vision.seer(peer.player)
    const check = (trace: Trace) => {
      const seen = sees(trace.x, trace.y)
      if (seen && !known.has(trace)) {
        if (found.length >= (near(trace.x, trace.y) ? most : most / 2)) return
        found.push(trace)
        known.add(trace)
      } else if (!seen) {
        // Ушёл из обзора — клиент его выбросил, а вернётся в обзор — получит снова.
        known.delete(trace)
      }
    }
    // Колею, оставленную на глазах у игрока, клиент кладёт сам: он видит того же юнита, см. traces.ts.
    for (const trace of sim.traces.fresh()) if (trace.kind === 'track' && sees(trace.x, trace.y)) known.add(trace)
    const changed = !editor && sim.options.fog !== false && history.sightRevision !== sim.vision.field(peer.player).changed
    if (!sweep && !changed) {
      for (const trace of sim.traces.fresh()) check(trace)
      return found
    }
    if (editor) {
      for (const trace of sim.traces.all()) check(trace)
      return found
    }
    const cells = sim.vision.seenCells(peer.player, TRACE_CELL)
    for (const cell of cells) for (const trace of sim.traces.inCell(cell)) check(trace)
    for (const cell of history.traceCells ?? []) if (!cells.has(cell)) for (const trace of sim.traces.inCell(cell)) check(trace)
    history.traceCells = cells
    return found
  }

  /**
   * Мир, разобранный один раз на всех подключённых: ids — сущности, остальное — по тому же месту в списке. sightings —
   * кому сущность видна, см. sightingOf; wired — какой она уходит в сеть, кроме пути, см. sharedWireOf; briefs — что
   * о ней нужно очереди, см. Brief. Последние два собираются, только когда до сущности дошли.
   */
  let scanned: { tick: number; ids: Entity[]; sightings: Sighting[]; wired: (Wired | undefined)[]; briefs: (Brief | undefined)[] }
  const scan = () => {
    const { world } = sim
    const ids: Entity[] = []
    const sightings: Sighting[] = []
    for (const entity of world.all) {
      ids.push(entity)
      sightings.push(sightingOf(world, entity))
    }
    scanned = { tick: sim.time.tick, ids, sightings, wired: [], briefs: [] }
  }
  /** Что о сущности нужно очереди. Берётся из её Sighting, где можно: он уже собран, а сущностей тысячи. */
  const briefOf = (at: number) => {
    let brief = scanned.briefs[at]
    if (!brief) {
      const { world } = sim
      const entity = scanned.ids[at]
      const sighting = scanned.sightings[at]
      if (sighting.points) {
        // Выстрел: его место — последняя точка, если оно есть, см. sightingOf.
        const { points } = sighting
        const placed = points.length > 4
        const shot = world.get(entity, Shot)
        brief = { placed, x: placed ? points[4] : points[0], y: placed ? points[5] : points[1], hot: true, account: 0, fleeting: true, aim: shot ? (world.get(shot.target as Entity, Owner)?.player ?? 0) : 0 }
      } else if (sighting.width === 0) {
        // Без места на карте: счёт игрока, поток в трубе, заказ.
        brief = { placed: false, x: 0, y: 0, hot: false, account: world.get(entity, Player)?.id ?? 0, fleeting: false, aim: 0 }
      } else {
        const armed = world.get(entity, Armed)
        const hit = world.get(entity, Health)?.hit ?? -1
        const fleeting = world.has(entity, Blast)
        brief = { placed: true, x: sighting.x, y: sighting.y, hot: fleeting || (armed !== undefined && armed.target >= 0) || (hit >= 0 && scanned.tick - hit < HOT_TICKS), account: 0, fleeting, aim: 0 }
      }
      scanned.briefs[at] = brief
    }
    return brief
  }

  /**
   * Что игрок видит: места сущностей в scanned. Вкладки одного игрока смотрят на одно и то же. В редакторе (god) —
   * весь мир, со складами и целями чужих: администратор правит всё. В кэше такой список — под номером -player.
   */
  const visible = (player: number, friends: readonly number[], cache?: Map<number, number[]>, god = false) => {
    const slot = god ? -player : player
    let found = cache?.get(slot)
    if (found === undefined) {
      found = []
      const { sightings } = scanned
      const sees = sim.vision.seer(player)
      for (let at = 0; at < sightings.length; at++) if (god || shownBy(player, sees, sightings[at], friends)) found.push(at)
      cache?.set(slot, found)
    }
    return found
  }

  let passes = 0
  /** Рассылка последнего тика, см. Host.sending. */
  const sending = { waited: 0, deferred: 0 }

  /**
   * Сверяет сущность (at — её место в scanned) с тем, что подключение о ней знает, и кладёт разницу в кадр:
   * сравнивается JSON компонентов, так что неподвижное здание в сеть не уходит. Текст собирается из готовых кусков
   * JSON, чтобы не сериализовать всё второй раз. Общее для всех собирается раз — у первого, кто до сущности дошёл;
   * путь — свой у каждого.
   */
  const check = (frame: Frame, at: number) => {
    const { known, player } = frame
    const { tick } = scanned
    const id = scanned.ids[at]
    const entity = id
    const shared = (scanned.wired[at] ??= sharedWireOf(sim.world, entity, tick))
    // Союзнику — как хозяину: склады, очереди и цели, см. allies.ts.
    const { parts, motion } = frame.god ? shared : seenBy(shared, player, frame.friends)
    const path = pathOf(sim.world, entity, player, frame.friends)
    const old = known.get(id)
    let set = ''
    let shot = false
    for (const [key, json] of parts) {
      if (old?.parts.get(key) === json) continue
      // Выстрел идёт двоичной записью, см. codec.ts: в бою их сотни за тик.
      if (key === Shot.key) shot = true
      else set += `${set && ','}${JSON.stringify(key)}:${json}`
    }
    if (shot) {
      const data = sim.world.get(entity, Shot)!
      frame.shots.push([id, data, tick - data.age])
      frame.bytes += SHOT_BYTES
    }
    if (path !== undefined && path !== old?.path) set += `${set && ','}${PATH_KEY}:${path}`
    // Новая сущность получает движение, даже если ничего, кроме него, у неё нет: так клиент узнаёт о ней.
    const moved = motion !== undefined && (!old?.motion || motion[0] !== old.motion[0] || motion[1] !== old.motion[1] || motion[2] !== old.motion[2])
    if (set) {
      frame.set.push(`[${id},{${set}}]`)
      frame.bytes += set.length + SET_BYTES
    }
    if (moved) {
      // Срок — сколько тиков подключение не знало, где сущность: столько клиент и ведёт её к новому месту.
      frame.motions.push([id, motion, old ? tick - old.still : 1])
      frame.bytes += MOTION_BYTES
    }
    if (!old) {
      // Сущность, которой в сети нечего показать, клиенту не называется — но помнится, чтобы не собирать её каждый тик.
      known.set(id, { owner: scanned.sightings[at].owner, parts, path, motion, checked: tick, seen: frame.pass, told: !!set || moved || shot, quiet: 0, still: tick })
      return
    }
    let dropped: string[] | undefined
    for (const key of old.parts.keys()) if (!parts.has(key)) (dropped ??= []).push(key)
    if (old.path !== undefined && path === undefined) (dropped ??= []).push(Path.key)
    if (dropped) frame.unset.push([id, dropped])
    // Притихшая ждёт сверки нарочно: залежавшейся она не считается.
    if (old.quiet < QUIET_CHECKS && tick - old.checked > sending.waited) sending.waited = tick - old.checked
    old.quiet = set || moved || shot || dropped || LIVELY.some((key) => parts.has(key)) ? 0 : old.quiet + 1
    old.parts = parts
    old.owner = scanned.sightings[at].owner
    old.path = path
    old.motion = motion
    old.checked = tick
    old.still = tick
    old.told ||= !!set || moved || shot
  }

  /**
   * Начинает кадр подключения. Обязательное кладётся сразу: сущности, которых подключение ещё не знает (появилось,
   * вошло в обзор, выстрел), те, которых больше не видно (гибель, ушло из обзора), и счёт самого игрока. Остальное
   * видимое только встаёт в очередь по приоритету — возраст × вес — и сверяется, пока хватает бюджета, см. advance.
   * Возраст — сколько тиков сущность не сверялась: отложенная тяжелеет с каждым тиком, и навсегда не застревает
   * никто. Вес: на экране игрока — ON_SCREEN, в запасе вокруг него — NEAR_SCREEN (камеру клиент присылает сам, см.
   * views; не прислал — все равны); едет — ×MOVING; в бою — ×FIGHTING. Очередь — корзины по приоритету, см.
   * bucketOf: полная сортировка стоила бы дороже самой рассылки.
   *
   * Выстрелы и взрывы — обязательное с оговорками: в большом бою их сотни за тик, а живут они несколько тиков. За
   * экраном игрок их не видит и не слышит — такие встают в очередь; на экране уходят сразу, пока кадр не набрал
   * fleeting байт, дальше — тоже в очередь, первыми. До кого бюджет не дошёл, тот просто не приходит. Выстрел
   * по своим считается как выстрел на экране, где бы ни был: по ним клиент узнаёт, что его атакуют, см. alerts.ts.
   */
  const begin = (peer: Recipient, cache?: Map<number, number[]>, fleeting = Infinity): Frame => {
    const { tick, ids, sightings } = scanned
    const { send, player } = peer
    const god = peer.mode === 'editor'
    const history = sent.get(peer)!
    const known = history.entities
    const frame: Frame = { send, player, god, known, pass: ++passes, friends: alliesOf(sim, player), set: [], unset: [], remove: [], motions: [], shots: [], queue: [], bucket: BUCKETS - 1, at: 0, queued: 0, bytes: 0, most: Infinity }
    const box = views.get(peer)
    if (!god && sim.options.fog !== false) {
      const patch = sim.vision.sightSince(player, history.sightRevision)
      if (patch) {
        frame.sight = JSON.stringify(patch)
        frame.bytes += frame.sight.length
        history.sightRevision = sim.vision.field(player).changed
      }
    }
    const near = nearOf(box)
    const enqueue = (at: number, priority: number) => {
      ;(frame.queue[bucketOf(priority)] ??= []).push(at)
      frame.queued++
    }
    for (const at of visible(player, frame.friends, cache, god)) {
      const old = known.get(ids[at])
      if (!old) {
        const brief = briefOf(at)
        if (brief.fleeting) {
          let away = brief.aim !== player && !(brief.placed && near(brief.x, brief.y))
          const points = sightings[at].points ?? []
          for (let i = 0; away && i + 1 < points.length; i += 2) away = !near(points[i], points[i + 1])
          if (away || frame.bytes >= fleeting) {
            enqueue(at, away ? FIGHTING : FIGHTING * ON_SCREEN * MOVING * 2)
            continue
          }
        }
        check(frame, at)
        continue
      }
      old.seen = frame.pass
      // Новые права действуют в этом кадре, даже если у тихой сущности ещё не подошла очередь.
      const owner = sightings[at].owner
      if (old.owner !== owner || history.friends.includes(owner) !== frame.friends.includes(owner)) {
        check(frame, at)
        continue
      }
      const age = tick - old.checked
      // Сверена в этом же тике: мир подключению ушёл сразу при входе.
      if (age <= 0) continue
      const brief = briefOf(at)
      // Счёт союзника — как свой, см. allies.ts: игроку видно, сколько у того кредитов и что он исследует.
      if (brief.account === player || frame.friends.includes(brief.account)) {
        check(frame, at)
        continue
      }
      let weight = 1
      if (box) {
        const { x, y } = brief
        // Что без места на карте — потоки в трубах — идёт как ближнее.
        if (!brief.placed) weight = NEAR_SCREEN
        else if (x >= box.left && x <= box.right && y >= box.top && y <= box.bottom) weight = ON_SCREEN
        else if (near(x, y)) weight = NEAR_SCREEN
      }
      // Едет — место не то, что подключение знает; поворот на месте не в счёт.
      const moving = !!old.motion && (Math.round(brief.x * POSITION) !== old.motion[0] || Math.round(brief.y * POSITION) !== old.motion[1])
      if (moving) weight *= MOVING
      else old.still = tick
      if (brief.hot) weight *= FIGHTING
      else if (!moving && old.quiet >= QUIET_CHECKS && age < (weight === ON_SCREEN ? QUIET_ON_SCREEN : QUIET_TICKS)) continue
      enqueue(at, age * weight)
    }
    for (const [id, old] of known) {
      if (old.seen === frame.pass) continue
      known.delete(id)
      if (!old.told) continue
      frame.remove.push(id)
      frame.bytes += REMOVE_BYTES
    }
    history.friends = frame.friends
    const observed = god ? undefined : sim.buildMemory.known.get(player)
    for (const id of history.ghosts.keys()) {
      if (known.has(id) || !observed?.has(id)) {
        frame.remove.push(id)
        frame.bytes += REMOVE_BYTES
        history.ghosts.delete(id)
      }
    }
    if (observed) for (const [id, data] of observed) {
      if (known.has(id) || history.ghosts.get(id) === data) continue
      // Между двумя пакетами могли пройти несколько тиков с новым наблюдением и повторной потерей обзора.
      if (history.ghosts.has(id)) {
        frame.remove.push(id)
        frame.bytes += REMOVE_BYTES
      }
      const record = `[${id},${rememberedWire(data)}]`
      frame.set.push(record)
      frame.bytes += record.length + SET_BYTES
      history.ghosts.set(id, data)
    }
    return frame
  }

  /** Сверяет до count сущностей из верха очереди кадра. */
  const take = (frame: Frame, count: number) => {
    while (count > 0 && frame.queued > 0) {
      const list = frame.queue[frame.bucket]
      if (!list || frame.at >= list.length) {
        frame.bucket--
        frame.at = 0
        continue
      }
      check(frame, list[frame.at++])
      frame.queued--
      count--
    }
  }

  /** Кадр, каким он уходит подключению. */
  const finish = ({ motions, shots, set, unset, remove, sight, traces }: Frame) => {
    const changes = [`"set":[${set.join(',')}]`, `"unset":${JSON.stringify(unset)}`, `"remove":${JSON.stringify(remove)}`]
    if (sight) changes.push(`"sight":${sight}`)
    if (traces?.length) changes.push(`"traces":${JSON.stringify(traces)}`)
    return encodeDelta(sim.time.tick, motions, shots, `{${changes.join(',')}}`)
  }

  /** Первый пакет задаёт параметры мира, затем приходят карта и полный набор видимых сущностей. */
  const snapshot = (peer: Recipient, id?: string, keep = false, cache?: Map<number, number[]>) => {
    const { send, player } = peer
    const editor = peer.mode === 'editor'
    send(JSON.stringify({
      type: 'welcome', player, options: editor ? { ...sim.options, fog: false } : sim.options,
      step: sim.time.step, id, ...(editor && { editor: true }), ...(keep && { keep: true }),
    } satisfies ServerMessage))
    mapLayers.snapshot(peer)
    if (!editor) observeBuildings(sim, player)
    sent.set(peer, { entities: new Map(), ghosts: new Map(), friends: [], traces: new WeakSet() })
    if (!cache) scan()
    const frame = begin(peer, cache)
    const most = (budget?.bytes ?? Infinity) * sim.time.step
    frame.traces = traces(peer, true, Math.ceil((most * TRACE_SHARE) / TRACE_BYTES))
    send(finish(frame))
  }

  return {
    snapshot,
    replace(next: Sim) {
      sim = next
      mapLayers.replace(next)
      const cache = new Map<number, number[]>()
      scan()
      for (const peer of peers) snapshot(peer, undefined, false, cache)
    },
    leave(peer: Recipient) {
      mapLayers.leave(peer)
      sent.delete(peer)
    },
    sendExplored: mapLayers.sendExplored,
    /** Изменения карты могут прийти от редактора и между тиками симуляции. */
    advanceMap() {
      mapLayers.advance(peers)
    },
    get stateSize() {
      return stateSize
    },
    sending,
    advanceEntities(ticks: number, began: number, sweep: boolean) {
      const cache = new Map<number, number[]>()
      const frames: Frame[] = []
      stateSize = 0
      /** Сколько байт на подключение в этом тике, см. HostOptions.budget. */
      const most = (budget?.bytes ?? Infinity) * sim.time.step * ticks
      scan()
      for (const peer of peers) {
        const found = traces(peer, sweep, Math.ceil((most * TRACE_SHARE) / TRACE_BYTES))
        const frame = begin(peer, cache, most * FLEETING_SHARE)
        frame.traces = found
        frame.most = Math.max(most * (1 - TRACE_SHARE), frame.bytes + most * QUEUE_SHARE)
        frames.push(frame)
      }
      // Обязательное уже в кадрах; остальное — по кругу, пока есть время и байты.
      const deadline = Math.max(began + (budget?.ms ?? sim.time.step * 1000 * TICK_SHARE), performance.now() + SEND_LEAST)
      sending.waited = 1
      let waiting = frames
      do {
        for (const frame of waiting) take(frame, BATCH)
        waiting = waiting.filter((frame) => frame.queued > 0 && frame.bytes < frame.most)
      } while (waiting.length && performance.now() < deadline)
      sending.deferred = 0
      for (const frame of frames) {
        sending.deferred += frame.queued
        const bytes = finish(frame)
        stateSize = Math.max(stateSize, bytes.length)
        frame.send(bytes)
      }
    },
  }
}
