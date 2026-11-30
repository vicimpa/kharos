import { wrap } from '@kharos/sim/common'

/** Положение на экране между предыдущим и текущим тиками. */
export function drawnPosition(position: { x: number; y: number }, moving: { prevX: number; prevY: number }, alpha: number) {
  return {
    x: moving.prevX + (position.x - moving.prevX) * alpha,
    y: moving.prevY + (position.y - moving.prevY) * alpha,
  }
}

/** Угол между тиками по короткой дуге, включая переход через границу оборота. */
export function drawnAngle(previous: number, current: number, alpha: number) {
  return previous + wrap(current - previous) * alpha
}
