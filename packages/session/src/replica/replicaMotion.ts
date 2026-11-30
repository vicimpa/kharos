import type { Entity, World } from '@kharos/engine/ecs'
import { Position, Unit } from '@kharos/sim/components'
import { wrap } from '@kharos/sim/common'

/** Хост сообщает, сколько тиков накопилось между позициями. Копия догоняет цель максимум за секунду. */
const GLIDE_MOST = 20

interface Pose { x: number; y: number; facing: number }
interface Glide extends Pose {
  at: number
  end: number
  /** Начало отрезка, если цель сменилась между двумя отрисованными кадрами. */
  from?: Pose
}

function sample(glide: Glide, tick: number, position: { x: number; y: number }, facing: number, out: Pose): Pose {
  const from = glide.from ?? position
  const angle = glide.from?.facing ?? facing
  const share = Math.min(1, (tick - glide.at) / (glide.end - glide.at))
  out.x = from.x + (glide.x - from.x) * share
  out.y = from.y + (glide.y - from.y) * share
  out.facing = angle
  if (!Number.isNaN(glide.facing)) out.facing = share >= 1 ? glide.facing : wrap(angle + wrap(glide.facing - angle) * share)
  return out
}

/** Цели редких сетевых обновлений. Положение публикуется в ECS к отрисовке или замене компонента. */
export function createReplicaMotion(world: World) {
  const glides = new Map<Entity, Glide>()
  const drawn: Pose = { x: 0, y: 0, facing: 0 }

  function publish(entity: Entity, glide: Glide, tick: number) {
    if (tick === glide.at && !glide.from) return
    const position = world.get(entity, Position)
    const unit = world.get(entity, Unit)
    if (position && unit) {
      const { x, y, facing } = sample(glide, tick, position, unit.facing, drawn)
      world.set(entity, Position, { x, y })
      if (facing !== unit.facing) world.set(entity, Unit, { facing })
    }
    if (!position || !unit || tick >= glide.end) glides.delete(entity)
    else {
      glide.at = tick
      glide.from = undefined
    }
  }

  return {
    move(entity: Entity, x: number, y: number, facing: number, span: number, since: number) {
      const position = world.get(entity, Position)
      const unit = world.get(entity, Unit)
      const previous = glides.get(entity)
      if (span > 1 && position && unit) {
        let from = previous?.from
        if (previous && since > previous.at) from = sample(previous, since, position, unit.facing, from ?? { x: 0, y: 0, facing: 0 })
        glides.set(entity, { x, y, facing, at: since, end: since + Math.min(span, GLIDE_MOST), from })
        return
      }
      if (previous) {
        if (Number.isNaN(facing)) publish(entity, previous, since)
        glides.delete(entity)
      }
      if (position) world.set(entity, Position, { x, y })
      else world.add(entity, Position({ x, y }))
      if (unit && !Number.isNaN(facing)) world.set(entity, Unit, { facing })
    },
    beforePatch(entity: Entity, tick: number) {
      const glide = glides.get(entity)
      if (glide) publish(entity, glide, tick)
    },
    finish(tick: number) {
      for (const [entity, glide] of glides) publish(entity, glide, tick)
    },
    forget(entity: Entity) { glides.delete(entity) },
    clear() { glides.clear() },
  }
}
