import type { Time, WorldView } from '@kharos/engine/ecs'
import { TURN, wrap } from '@kharos/sim'
import { Building, Ghost, Position, Site, Trade, Transfer } from '@kharos/sim/components'

export type ShuttleOrder = ReturnType<typeof Trade.create | typeof Transfer.create>
type Clock = Pick<Time, 'tick' | 'alpha' | 'step'>
type Point = { x: number; y: number }

// Секунды от вызова до касания, отрыва и закрытия червоточины. Даже на третьем уровне
// между вылетом и посадкой у союзника остаётся время за пределами карты.
const TOUCH = 2.85
const LAUNCH = TOUCH + 1.15
const END = LAUNCH + TOUCH
const RUN = 0.72
const CROSS = 2.4
const ALTITUDE = 0.64
const AIR_SIZE = 2.56
// Сопла в долях кадра. Одними координатами пользуются факелы и шлейф.
export const JET_BACK = 10 / 32
export const JET_SIDE = 7 / 32
const PAD_X = 22 / 16
const PAD_Y = 24 / 16
const STRAIGHT = -Math.PI / 2
const smooth = (t: number) => t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t)

/** Одинаковые для всех зрителей направления, даже если первый кадр пришёл посреди рейса. */
function fraction(seed: number) {
  let bits = Math.imul(seed ^ (seed >>> 16), 0x7feb352d)
  bits = Math.imul(bits ^ (bits >>> 15), 0x846ca68b)
  return ((bits ^ (bits >>> 16)) >>> 0) / 4294967296
}

function courseOf(port: number, order: ShuttleOrder, time: Clock, inbound: boolean, destination: boolean) {
  const start = time.tick + order.left - order.total
  const seed = Math.imul(port, 0x9e3779b1) ^ start
  // Точки разнесены минимум на шестую часть круга. Радиус каждого перехода выбирается отдельно.
  const entry = fraction(seed) * TURN
  const angle = destination ? fraction(seed + 4) * TURN : inbound ? entry : entry + TURN * (1 + 4 * fraction(seed + 1)) / 6
  const range = 6 + 2.5 * fraction(seed + (destination ? 5 : inbound ? 2 : 3))
  return { angle, range, dx: Math.cos(angle), dy: Math.sin(angle) }
}

function pickup(order: ShuttleOrder) {
  return order.total > 0 && order.left > 0 && !('buy' in order ? order.buy : order.done)
}

// Для корпуса и следа достаточно активных заказов. Пустые площадки не обходим.
export function* shuttleOrders(world: WorldView) {
  for (const component of [Trade, Transfer] as const) {
    for (const row of world.query(component, Position)) {
      const [id, order] = row
      if (!pickup(order) || world.has(id, Site) || world.has(id, Ghost) || world.get(id, Building)?.type !== 'spaceport') continue
      yield row
    }
  }
}

/** Один расчёт для рисунка и звука. Порт вызывает челнок только к готовой отправке.
 * У подарка сохраняется отдельный заход у штаба получателя в конце рейса. */
export function shuttlePose(port: number, at: Point, order: ShuttleOrder, time: Clock) {
  if (!pickup(order)) return
  const age = (order.total - order.left + time.alpha) * time.step
  const left = (order.left - time.alpha) * time.step
  const destination = 'to' in order && left <= TOUCH ? order : undefined
  if (left <= 0 || (!destination && age >= END)) return
  const seconds = destination ? TOUCH - left : age
  const inbound = seconds < TOUCH
  const docked = !inbound && seconds < LAUNCH
  const t = inbound ? TOUCH - seconds : Math.max(0, seconds - LAUNCH)
  const { angle, range, dx, dy } = courseOf(port, order, time, inbound, !!destination)
  const padX = destination ? destination.x + 0.5 : at.x + PAD_X
  const padY = destination ? destination.y + 0.5 : at.y + PAD_Y
  const course = angle + (inbound ? Math.PI : 0)
  const lift = smooth(t / 0.92)
  // Начало разгона после вертикального подъёма. При заходе та же кривая гасит скорость до нуля.
  const run = Math.max(0, (t - RUN) / (CROSS - RUN))
  const distance = range * Math.min(run, 1.04) ** 2
  const facing = STRAIGHT + wrap(course - STRAIGHT) * smooth((t - 0.22) / 1.05)
  const opening = smooth((t - 1.55) / 0.64) * (1 - smooth((t - CROSS) / (TOUCH - CROSS)))
  const flash = smooth(1 - Math.abs(t - CROSS) / 0.24)
  const alpha = 1 - smooth((t - CROSS + 0.07) / 0.12)
  const thrust = lift * (0.25 + 0.75 * Math.min(1, run))
  const cue = seconds < 0.48 ? 'warpIn' : inbound ? 'shipBrake'
    : seconds < TOUCH + 0.26 ? 'shipLand' : docked ? 'shipLoad'
    : t < 0.92 ? 'shipLaunch' : t < 2.2 ? 'shipBoost' : 'warpOut'
  return {
    x: padX + dx * distance, y: padY + dy * distance - lift * ALTITUDE,
    height: lift * ALTITUDE, size: 2 + lift * (AIR_SIZE - 2),
    gateX: padX + dx * range, gateY: padY + dy * range - ALTITUDE,
    facing, course, lift, alpha, thrust, opening, flash, seconds, inbound, docked, cue,
    loading: docked ? (seconds - TOUCH) / (LAUNCH - TOUCH) : 0,
  } as const
}

const TRAIL_LIFE = 2.15

/** Время прохождения каждого участка получаем из той же параболы, что и разгон.
 * Поэтому оба следа продолжают рассеиваться после прыжка и восстанавливаются при загрузке. */
export function shuttleWake(port: number, at: Point, order: ShuttleOrder, time: Clock,
  emit: (x: number, y: number, age: number, opacity: number, index: number) => void) {
  if (!pickup(order)) return
  const t = (order.total - order.left + time.alpha) * time.step - LAUNCH
  if (t <= RUN || t >= CROSS + TRAIL_LIFE) return
  const { dx, dy, range } = courseOf(port, order, time, false, false)
  const back = JET_BACK * AIR_SIZE
  for (let i = 0; back + i * 0.24 <= range; i++) {
    const distance = back + i * 0.24
    const age = t - RUN - (CROSS - RUN) * Math.sqrt(distance / range)
    if (age <= 0) break
    if (age >= TRAIL_LIFE) continue
    const opacity = smooth(age / 0.16) * (1 - smooth(age / TRAIL_LIFE)) * (0.25 + 0.44 * distance / range)
    for (const side of [-1, 1]) {
      const across = side * (JET_SIDE * AIR_SIZE + age * 0.08) + Math.sin(i * 2.4 + side) * age * 0.105
      emit(at.x + PAD_X + dx * (distance - back) - dy * across,
        at.y + PAD_Y - ALTITUDE + dy * (distance - back) + dx * across, age, opacity, i + side + 1)
    }
  }
}
