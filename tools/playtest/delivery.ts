import { MOTION_FIELDS, SPAN_MOST } from '@kharos/session/codec'
import type { HostOptions } from '@kharos/session/host'
import type { ViewBox } from '@kharos/session/protocol'

/** Срок движения, который получил клиент, в тиках симуляции. */
function spans() {
  const counts = new Uint32Array(SPAN_MOST + 1)
  let updates = 0
  const percentile = (q: number) => {
    let left = Math.ceil(updates * q)
    if (!left) return 0
    for (let i = 1; i < counts.length; i++) if ((left -= counts[i]) <= 0) return i
    return SPAN_MOST
  }
  return {
    add(span: number) {
      counts[span]++
      updates++
    },
    summary: () => ({ updates, p50: percentile(0.5), p95: percentile(0.95), max: percentile(1) }),
  }
}

/** На всех базах второй отряд идёт по одинаковому маршруту вдали от камеры. Сравниваем его между игроками. */
export function movementDelivery(views: readonly ViewBox[], rear: readonly ReadonlySet<number>[]) {
  const screen = spans()
  const outside = spans()
  const clients = views.map((_, i) => ({
    known: new Map<number, { x: number; y: number }>(),
    stats: {
      player: i + 1, peakVisible: 0, peakQueue: 0, immediate: 0, requiredBytes: 0, checked: 0, late: 0, maxWait: 0,
      screen: 0, outside: 0, rear: 0,
    },
  }))
  // На стенде у каждого игрока одно подключение. Сопоставляем очередь хоста с полученными координатами.
  const report: NonNullable<HostOptions['onReplicationFrame']> = sample => {
    const { stats } = clients[sample.player - 1]
    stats.peakVisible = Math.max(stats.peakVisible, sample.visible)
    stats.peakQueue = Math.max(stats.peakQueue, sample.queued)
    stats.immediate += sample.immediate
    stats.requiredBytes += sample.requiredBytes
    stats.checked += sample.checked
    stats.late += sample.late
    stats.maxWait = Math.max(stats.maxWait, sample.waited)
  }
  let frames = 0
  let records = 0
  function receive(player: number, tick: number, motion: readonly number[], remove: readonly number[]) {
    const client = clients[player - 1]
    const box = views[player - 1]
    if (tick) {
      frames++
      records += motion.length / MOTION_FIELDS
    }
    for (const id of remove) client.known.delete(id)
    for (let i = 0; i < motion.length; i += MOTION_FIELDS) {
      // Поворот есть только у юнита. Появление в обзоре и разворот на месте не считаем перемещением.
      if (Number.isNaN(motion[i + 3])) continue
      const id = motion[i], x = motion[i + 1], y = motion[i + 2]
      const previous = client.known.get(id)
      if (!previous) {
        client.known.set(id, { x, y })
        continue
      }
      if (previous.x === x && previous.y === y) continue
      previous.x = x
      previous.y = y
      if (!tick) continue
      const inside = x >= box.left && x <= box.right && y >= box.top && y <= box.bottom
      const samples = inside ? screen : outside
      samples.add(motion[i + 4])
      if (inside) client.stats.screen++
      else client.stats.outside++
      if (rear[player - 1]?.has(id)) client.stats.rear++
    }
  }
  function summary() {
    const byPlayer = clients.map(client => client.stats)
    const counts = byPlayer.map(stats => stats.rear).sort((a, b) => a - b)
    return {
      frames, records,
      screen: screen.summary(),
      outside: outside.summary(),
      rearByPlayer: rear.length ? { min: counts[0], p50: counts[Math.floor((counts.length - 1) / 2)], max: counts.at(-1) } : undefined,
      byPlayer,
    }
  }
  return { receive, report, summary }
}
