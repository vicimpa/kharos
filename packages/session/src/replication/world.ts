import type { ServerMessage, ViewBox } from '../protocol'
import { POSITION, encodeDelta, type Motion, type ShotRecord } from '../codec'
import { rememberedWire } from '../wire'
import type { Sim } from '@kharos/sim'
import { Burst, Doomed, Gate, Glare, Interceptor, Mark, Position, Scan, Shield, Shot, Silo } from '@kharos/sim/components'
import { alliesOf } from '@kharos/sim/players'
import type { Trace } from '@kharos/sim/terrain'
import { type Remembered, observeBuildings } from '@kharos/sim/vision'
import { EntityHistory } from './history'
import { createMapReplication, type Recipient, type Send } from './map'
import { createTraceHistory } from './traces'
import { scanWorld, type WorldScan } from './scan'

/** Среднее число сверок за круг и шаг проверки байтового лимита одного подключения. */
const BATCH = 24
/** Половина доли гарантирована каждой непустой очереди, вторая делится по числу объектов. */
const GUARANTEED = BATCH / 2
const MAX_BATCH = BATCH * 2
/** Обычный срок начала следующего круга от начала тика. */
const TICK_SHARE = 0.8
/** При позднем старте сетевой очереди даём ей до 6 мс. Последнюю десятую тика оставляем на круг и отправку. */
const NETWORK_QUEUE_MS = 6
const NETWORK_TICK_LIMIT = 0.9
/** Для локальной партии и явно заданного бюджета сохраняем минимум времени на очередь. */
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
const MAX_WEIGHT = ON_SCREEN * MOVING * FIGHTING
/** Запас вокруг экрана — доля его стороны, но не меньше стольких тайлов: туда камера доедет раньше, чем придёт её новое место. */
const SCREEN_MARGIN = 0.25
const SCREEN_MARGIN_LEAST = 6
/**
 * Притихшая сущность — столько сверок подряд не менялась: таких на большой базе десятки тысяч (покрытие, трубы,
 * склады без дела), а меняется за тик пара штук. Она сверяется не каждый тик, а раз в QUIET_TICKS, на экране игрока —
 * раз в QUIET_ON_SCREEN. Если объект движется или участвует в бою, он попадает в очередь каждый тик.
 * Сама сверка может подождать, когда исчерпан бюджет рассылки.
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

/**
 * Корзина по приоритету: чем он выше, тем корзина старше. Внутри корзины порядок случайный, поэтому корзины узкие —
 * четверть удвоения; приоритет растёт с возрастом, и отложенное само переходит в корзину старше.
 */
const bucketOf = (priority: number) => {
  if (priority < 4) return priority
  const high = 31 - Math.clz32(priority)
  return Math.min(BUCKETS - 1, high * 4 + ((priority >> (high - 2)) & 3))
}

/** Кадр изменений мира для одного подключения, пока он собирается. */
interface Frame {
  scanned: WorldScan
  sight?: string
  traces?: Trace[]
  send: Send
  player: number
  editor: boolean
  history: SentWorld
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
  /** Видимые объекты, размер очереди и оценка байтов до разбора. */
  visible: number
  immediate: number
  pending: number
  requiredBytes: number
  waited: number
  late: number
  /** Сколько байт кадр уже набрал, примерно, и больше скольких в него не кладётся необязательное. */
  bytes: number
  most: number
}

/** Лимиты на один тик хоста и на байты в секунду для одного подключения. */
export interface SendBudget {
  ms?: number
  bytes?: number
  /** Для воспроизводимой проверки перегрузки. Первый круг выполняется всегда. */
  rounds?: number
}

/** Границы этапов обычной рассылки. Снимки при входе и замене мира в замер не входят. */
export type ReplicationPhase = 'start' | 'map' | 'scan' | 'traces' | 'visible' | 'prepare' | 'queue' | 'encode' | 'send'
export type ReplicationMark = (name: ReplicationPhase, queue?: {
  deadline: number
  rounds: number
  /** От начала вызова хоста до готовности всех очередей. */
  beforeQueueMs: number
  /** Обязательный круг по всем подключениям, включая распределение долей. */
  firstRoundMs: number
}) => void

/** Нагрузка одного подключения за тик. В статистику не попадают снимки при входе и замене мира. */
export type FrameReport = (sample: {
  player: number
  visible: number
  /** Сверки до первого круга, в том числе без изменений. В checked входят только сверки из очереди. */
  immediate: number
  requiredBytes: number
  queued: number
  checked: number
  waited: number
  late: number
}) => void

/** Всё, что получатель уже знает о сущностях и следах. Полный снимок начинает учёт заново. */
interface SentWorld {
  /** На прошлом тике очередь могла продолжать отправку, но круги закончились. */
  waiting: boolean
  ghosts: Map<number, Remembered>
  friends: readonly number[]
  sightRevision?: number
  entities: EntityHistory
  traces: ReturnType<typeof createTraceHistory>
}

/** Снимки и дельты одного мира. Права и положение камеры принадлежат сессии, историю доставки ведёт репликация. */
export function createWorldReplication(
  sim: Sim,
  peers: ReadonlySet<Recipient>,
  views: ReadonlyMap<Recipient, ViewBox>,
  local: boolean,
  budget?: SendBudget,
  phase?: ReplicationMark,
  report?: FrameReport,
) {
  const mapLayers = createMapReplication(sim)
  const sent = new WeakMap<Recipient, SentWorld>()
  let stateSize = 0

  const queueLimit = (began: number, ready: number) => {
    const stepMs = sim.time.step * 1000
    const usual = began + (budget?.ms ?? stepMs * TICK_SHARE)
    if (local || budget?.ms !== undefined) return Math.max(usual, ready + SEND_LEAST)
    return Math.min(began + stepMs * NETWORK_TICK_LIMIT, Math.max(usual, ready + NETWORK_QUEUE_MS))
  }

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

  const traces = (peer: Recipient, sweep: boolean, most: number) => {
    const history = sent.get(peer)!
    return history.traces(sim, peer, history.sightRevision, sweep, Math.ceil((most * TRACE_SHARE) / TRACE_BYTES), nearOf(views.get(peer)))
  }

  let passes = 0
  /** Рассылка последнего тика, см. Host.sending. */
  const sending = { waited: 0, deferred: 0, checked: 0, motions: 0 }

  /**
   * Сверяет сущность (at — её место в scanned) с тем, что подключение о ней знает, и кладёт разницу в кадр:
   * сравнивается JSON компонентов, так что неподвижное здание в сеть не уходит. Текст собирается из готовых кусков
   * JSON, чтобы не сериализовать всё второй раз. Форму сущности и видимость её полей определяет протокол.
   */
  const check = (frame: Frame, at: number) => {
    // Длина исходной очереди фиксируется после подготовки и не убывает при разборе.
    if (!frame.pending) frame.immediate++
    const { history, player, scanned } = frame
    const known = history.entities
    const { tick } = scanned
    const id = scanned.ids[at]
    const { parts, motion } = scanned.wire(id, player, frame.friends, frame.editor)
    const stable = scanned.wire.quiet(id)
    const old = known.get(id)
    const sameParts = old?.parts === parts
    let set = ''
    let shot = false
    if (!sameParts) for (const [key, json] of parts) {
      if (old?.parts.get(key) === json) continue
      // Выстрел идёт двоичной записью, см. codec.ts: в бою их сотни за тик.
      if (key === Shot.key) shot = true
      else set += `${set && ','}${JSON.stringify(key)}:${json}`
    }
    if (shot) {
      const data = sim.world.get(id, Shot)!
      frame.shots.push([id, data, tick - data.age])
      frame.bytes += SHOT_BYTES
    }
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
      known.add({ id, owner: scanned.sightings[at].owner, parts, motion, stable, checked: tick, seen: frame.pass, told: !!set || moved || shot, quiet: 0, still: tick })
      return
    }
    let dropped: string[] | undefined
    if (!sameParts) for (const key of old.parts.keys()) if (!parts.has(key)) (dropped ??= []).push(key)
    // Позиция передаётся отдельно от parts. При посадке в транспорт она исчезает с карты.
    if (old.motion && !motion) (dropped ??= []).push(Position.key)
    if (dropped) frame.unset.push([id, dropped])
    // Учитываем только очередь после обязательных изменений. Притихшая ждёт сверки нарочно.
    if (frame.pending && old.quiet < QUIET_CHECKS) {
      const age = tick - old.checked
      if (age > frame.waited) frame.waited = age
      if (age > QUIET_TICKS) frame.late++
    }
    // Событие не даёт сущности притихнуть. Если поля те же и она уже притихла, искать его снова незачем.
    const active = set || moved || shot || dropped || ((!old.quiet || !sameParts) && LIVELY.some((key) => parts.has(key)))
    old.quiet = active ? 0 : old.quiet + 1
    old.parts = parts
    old.owner = scanned.sightings[at].owner
    old.motion = motion
    old.stable = stable
    old.checked = tick
    old.still = tick
    old.told ||= !!set || moved || shot
  }

  /**
   * Начинает кадр подключения. Обязательное кладётся сразу: сущности, которых подключение ещё не знает (появилось,
   * вошло в обзор, выстрел), те, которых больше не видно (гибель, ушло из обзора), и счёт самого игрока. Остальное
   * видимое встаёт в очередь и сверяется, пока хватает бюджета, см. advance. За каждый тик после последней
   * сверки приоритет растёт на вес сущности, а после долгого ожидания — на MAX_WEIGHT.
   * На экране игрока вес равен ON_SCREEN, в запасе вокруг него — NEAR_SCREEN (камеру клиент присылает сам, см.
   * views; не прислал — все равны); едет — ×MOVING; в бою — ×FIGHTING. Очередь — корзины по приоритету, см.
   * bucketOf: полная сортировка стоила бы дороже самой рассылки.
   *
   * Выстрелы и взрывы — обязательное с оговорками: в большом бою их сотни за тик, а живут они несколько тиков. За
   * экраном игрок их не видит и не слышит — такие встают в очередь; на экране уходят сразу, пока кадр не набрал
   * fleeting байт, дальше — тоже в очередь, первыми. До кого бюджет не дошёл, тот просто не приходит. Выстрел
   * по своим считается как выстрел на экране, где бы ни был: по ним клиент узнаёт, что его атакуют, см. alerts.ts.
   */
  const begin = (peer: Recipient, scanned: WorldScan, fleeting = Infinity, mark?: typeof phase): Frame => {
    const { tick, ids, sightings, briefOf, visible } = scanned
    const { send, player } = peer
    const editor = peer.mode === 'editor'
    const history = sent.get(peer)!
    const known = history.entities
    const frame: Frame = {
      scanned, send, player, editor, history, pass: ++passes, friends: alliesOf(sim, player),
      set: [], unset: [], remove: [], motions: [], shots: [], queue: [], bucket: BUCKETS - 1, at: 0,
      queued: 0, bytes: 0, most: Infinity, visible: 0, immediate: 0, pending: 0, requiredBytes: 0, waited: 1, late: 0,
    }
    const indices = visible(player, frame.friends, editor)
    frame.visible = indices.length
    mark?.('visible')
    const box = views.get(peer)
    if (!editor && sim.options.fog !== false) {
      const patch = sim.vision.sightSince(player, history.sightRevision)
      if (patch) {
        frame.sight = JSON.stringify(patch)
        frame.bytes += frame.sight.length
        history.sightRevision = sim.vision.field(player).changed
      }
    }
    const near = nearOf(box)
    // Если времени на прошлую очередь не хватило, поднимаем приоритет движения вдвое раньше.
    // При исчерпании канала сохраняем обычное преимущество объектов на экране.
    const motionWait = history.waiting ? QUIET_TICKS / MOVING : QUIET_TICKS
    const enqueue = (at: number, priority: number) => {
      ;(frame.queue[bucketOf(priority)] ??= []).push(at)
      frame.queued++
    }
    // У игрока без счёта alliesOf каждый раз возвращает новый пустой список.
    const checkAlliance = history.friends !== frame.friends && (history.friends.length > 0 || frame.friends.length > 0)
    // В списке видимых каждая сущность встречается один раз. Новые записи в счётчик не входят.
    let unseen = known.size
    for (const at of indices) {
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
      unseen--
      old.seen = frame.pass
      // Новые права действуют в этом кадре, даже если у тихой сущности ещё не подошла очередь.
      const owner = sightings[at].owner
      if (old.owner !== owner || (checkAlliance && history.friends.includes(owner) !== frame.friends.includes(owner))) {
        check(frame, at)
        continue
      }
      const age = tick - old.checked
      // Сверена в этом же тике: мир подключению ушёл сразу при входе.
      if (age <= 0) continue
      if (old.stable && scanned.wire.quiet(ids[at], sightings[at]) === old.stable) {
        old.checked = old.still = tick
        continue
      }
      const brief = briefOf(at)
      // Счёт союзника — как свой, см. allies.ts: игроку видно, сколько у того кредитов и что он исследует.
      if (brief.account === player || (brief.account !== 0 && frame.friends.includes(brief.account))) {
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
      // Посадка и высадка меняют само наличие позиции. Поворот на месте движением не считается.
      const moving = brief.vertical || (old.motion
        ? !brief.placed || Math.round(brief.x * POSITION) !== old.motion[0] || Math.round(brief.y * POSITION) !== old.motion[1]
        : brief.placed)
      if (moving) weight *= MOVING
      else old.still = tick
      if (brief.hot) weight *= FIGHTING
      else if (!moving && old.quiet >= QUIET_CHECKS && age < (weight === ON_SCREEN ? QUIET_ON_SCREEN : QUIET_TICKS)) continue
      // Заждавшийся объект за экраном набирает приоритет так же быстро, как
      // движущийся участник боя на экране. Накопленное преимущество сохраняется.
      const overdue = Math.max(0, age - (moving ? motionWait : QUIET_TICKS))
      enqueue(at, age * weight + overdue * (MAX_WEIGHT - weight))
    }
    if (unseen) {
      known.removeUnseen(frame.pass, frame.remove)
      frame.bytes += frame.remove.length * REMOVE_BYTES
    }
    history.friends = frame.friends
    const observed = editor ? undefined : sim.buildMemory.known.get(player)
    for (const id of history.ghosts.keys()) {
      if (known.get(id) || !observed?.has(id)) {
        frame.remove.push(id)
        frame.bytes += REMOVE_BYTES
        history.ghosts.delete(id)
      }
    }
    observed?.forEach((data, id) => {
      if (known.get(id) || history.ghosts.get(id) === data) return
      // Между двумя пакетами могли пройти несколько тиков с новым наблюдением и повторной потерей обзора.
      if (history.ghosts.has(id)) {
        frame.remove.push(id)
        frame.bytes += REMOVE_BYTES
      }
      const record = `[${id},${rememberedWire(data)}]`
      frame.set.push(record)
      frame.bytes += record.length + SET_BYTES
      history.ghosts.set(id, data)
    })
    return frame
  }

  /** Сверяет до count сущностей. Возвращает, осталась ли работа на следующий круг. */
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
      // Лимит байтов проверяется на прежних границах независимо от того, как круг поделён между вкладками.
      if (frame.bytes >= frame.most && (frame.pending - frame.queued) % BATCH === 0) return false
      count--
    }
    return frame.queued > 0
  }

  /** Кадр, каким он уходит подключению. */
  const finish = ({ motions, shots, set, unset, remove, sight, traces }: Frame) => {
    const changes = [`"set":[${set.join(',')}]`, `"unset":${JSON.stringify(unset)}`, `"remove":${JSON.stringify(remove)}`]
    if (sight) changes.push(`"sight":${sight}`)
    if (traces?.length) changes.push(`"traces":${JSON.stringify(traces)}`)
    return encodeDelta(sim.time.tick, motions, shots, `{${changes.join(',')}}`)
  }

  /** Первый пакет задаёт параметры мира, затем приходят карта и полный набор видимых сущностей. */
  const snapshot = (peer: Recipient, id?: string, keep = false, scanned?: WorldScan) => {
    const { send, player } = peer
    const editor = peer.mode === 'editor'
    send(JSON.stringify({
      type: 'welcome', player, options: editor ? { ...sim.options, fog: false } : sim.options,
      step: sim.time.step, id, ...(editor && { editor: true }), ...(keep && { keep: true }),
    } satisfies ServerMessage))
    mapLayers.snapshot(peer)
    if (!editor) observeBuildings(sim, player)
    sent.set(peer, { waiting: false, entities: new EntityHistory(), ghosts: new Map(), friends: [], traces: createTraceHistory() })
    const frame = begin(peer, scanned ?? scanWorld(sim))
    const most = (budget?.bytes ?? Infinity) * sim.time.step
    frame.traces = traces(peer, true, most)
    send(finish(frame))
  }

  return {
    snapshot,
    replace(next: Sim) {
      sim = next
      mapLayers.replace(next)
      const scanned = scanWorld(sim, peers.size)
      for (const peer of peers) snapshot(peer, undefined, false, scanned)
    },
    leave(peer: Recipient) {
      mapLayers.leave(peer)
      sent.delete(peer)
    },
    sendExplored: mapLayers.sendExplored,
    /** Изменения карты могут прийти от редактора и между тиками симуляции. */
    advanceMap() {
      phase?.('start')
      mapLayers.advance(peers)
      phase?.('map')
    },
    get stateSize() {
      return stateSize
    },
    sending,
    advanceEntities(ticks: number, began: number, sweep: boolean, queueDeadline = Infinity) {
      phase?.('start')
      const frames: Frame[] = []
      stateSize = 0
      sending.checked = sending.motions = 0
      /** Сколько байт на подключение в этом тике, см. HostOptions.budget. */
      const most = (budget?.bytes ?? Infinity) * sim.time.step * ticks
      const scanned = scanWorld(sim, peers.size)
      phase?.('scan')
      for (const peer of peers) {
        const found = traces(peer, sweep, most)
        phase?.('traces')
        const frame = begin(peer, scanned, most * FLEETING_SHARE, phase)
        frame.traces = found
        frame.most = Math.max(most * (1 - TRACE_SHARE), frame.bytes + most * QUEUE_SHARE)
        frame.pending = frame.queued
        frame.requiredBytes = frame.bytes
        sending.checked += frame.queued
        frames.push(frame)
        phase?.('prepare')
      }
      // Первый круг выполняется даже при истёкшем сроке. Сервер может сократить время до автосохранения.
      const ready = performance.now()
      const deadline = Math.min(queueLimit(began, ready), queueDeadline)
      sending.waited = 1
      let waiting = frames
      let rounds = 0
      let firstRoundMs = 0
      // В начале тика sending.checked содержит сумму очередей. Доля подключения остаётся
      // постоянной до отправки кадра, одна большая очередь не может забрать весь круг.
      const share = sending.checked ? (BATCH - GUARANTEED) * frames.length / sending.checked : 0
      do {
        rounds++
        waiting = waiting.filter(frame => {
          const count = Math.min(MAX_BATCH, GUARANTEED + Math.round(share * frame.pending))
          frame.history.waiting = take(frame, count)
          return frame.history.waiting
        })
        if (phase && rounds === 1) firstRoundMs = performance.now() - ready
      } while (waiting.length && rounds < (budget?.rounds ?? Infinity) && performance.now() < deadline)
      phase?.('queue', { deadline, rounds, beforeQueueMs: ready - began, firstRoundMs })
      sending.deferred = 0
      for (const frame of frames) {
        sending.deferred += frame.queued
        sending.checked -= frame.queued
        sending.waited = Math.max(sending.waited, frame.waited)
        sending.motions += frame.motions.length
        const bytes = finish(frame)
        phase?.('encode')
        stateSize = Math.max(stateSize, bytes.length)
        frame.send(bytes)
        phase?.('send')
        report?.({
          player: frame.player, visible: frame.visible, immediate: frame.immediate, requiredBytes: frame.requiredBytes,
          queued: frame.pending, checked: frame.pending - frame.queued, waited: frame.waited, late: frame.late,
        })
      }
    },
  }
}
