import type { Entity, WorldView } from '@kharos/engine/ecs'
import { wrap } from '@kharos/sim'
import { Landing } from '@kharos/sim/components'
import { flies, type UnitType } from '@kharos/sim/units'

/** Одна высота для корпуса, тени, фар и пыли. У земли и в конце взлёта движение замедляется. */
export function drawnAltitude(world: WorldView, entity: Entity, type: UnitType) {
  if (!flies(type)) return 0
  const height = world.get(entity, Landing)?.height ?? 1
  return height * height * (3 - 2 * height)
}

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
