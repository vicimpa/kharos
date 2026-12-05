import { BUILDINGS } from '@kharos/sim/base'
import { missileLift } from '@kharos/sim/combat'

/** Доли пуска шахты, в которые заканчивается открытие створок, появляется пар и поднимается ракета. */
export const SILO_DOORS_OPEN = 0.35
export const SILO_STEAM = 0.45
export const SILO_RISE = 0.6

export function launchProgress(start: number, clock: number, step: number) {
  return start < 0 ? -1 : (clock - start) / Math.round(BUILDINGS.silo.warhead!.launch / step)
}

/** Ракета, какой её знает клиент: см. Missile в components.ts. */
interface Flight {
  fromX: number
  fromY: number
  toX: number
  toY: number
  born: number
  blind: boolean
}

/**
 * Где ракета в момент clock (тик с долей), в тайлах: над какой точкой земли (x, y), как высоко (lift) и куда она летит
 * (headingX, headingY — единичный вектор). Хост её места не шлёт: она летит по прямой с известной скоростью, и клиент
 * ведёт её сам. Своя ракета останавливается в точке удара; у чужой (blind) точки удара нет — она летит, пока хост её
 * не уберёт.
 */
export function missileAt(missile: Flight, clock: number, step: number) {
  const { speed } = BUILDINGS.silo.warhead!
  const reach = Math.hypot(missile.toX - missile.fromX, missile.toY - missile.fromY) || 1
  const headingX = (missile.toX - missile.fromX) / reach
  const headingY = (missile.toY - missile.fromY) / reach
  const age = Math.max(0, (clock - missile.born) * step)
  const flown = missile.blind ? speed * age : Math.min(reach, speed * age)
  return {
    x: missile.fromX + headingX * flown,
    y: missile.fromY + headingY * flown,
    lift: missileLift(age, missile.blind ? Infinity : reach - flown),
    headingX,
    headingY,
  }
}

/** Ракета-перехватчик, какой её знает клиент: см. Chaser в components.ts. */
interface Chase {
  fromX: number
  fromY: number
  toX: number
  toY: number
  lift: number
  born: number
  arrive: number
}

/**
 * Где ракета-перехватчик в момент clock: как missileAt. Со станка она уходит круто вверх и к встрече выравнивается
 * на высоте ракеты: так её след читается как запуск с земли, а не как выстрел вдоль неё.
 */
export function chaserAt(chaser: Chase, clock: number) {
  const share = Math.min(1, Math.max(0, (clock - chaser.born) / Math.max(1, chaser.arrive - chaser.born)))
  return {
    x: chaser.fromX + (chaser.toX - chaser.fromX) * share,
    y: chaser.fromY + (chaser.toY - chaser.fromY) * share,
    lift: chaser.lift * (1 - (1 - share) ** 2),
  }
}

// Высота зависит от оставшегося пути, поскольку самонаводящаяся ракета может сменить курс.
const ROCKET_ARC = 0.3

export function rocketLift(shot: Pick<Flight, 'fromX' | 'fromY' | 'toX' | 'toY'>, x: number, y: number) {
  const flown = Math.hypot(x - shot.fromX, y - shot.fromY)
  const left = Math.hypot(shot.toX - x, shot.toY - y)
  const reach = flown + left
  return reach ? Math.sin(Math.PI * (flown / reach)) * reach * ROCKET_ARC : 0
}
