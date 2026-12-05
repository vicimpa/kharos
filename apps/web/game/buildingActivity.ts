import type { Entity, WorldView } from '@kharos/engine/ecs'
import { Building } from '@kharos/sim/components'

/** Сколько секунд работы ещё слышно и видно после последнего изменения склада или прогресса. */
const WORK_HOLD = 0.6

/** Один экземпляр на потребителя: экран и звук опрашивают здания в разном ритме. */
export class BuildingActivity {
  private readonly samples = new Map<Entity, { value: number; until: number }>()

  working(entity: Entity, value: number, time: number) {
    const sample = this.samples.get(entity) ?? { value, until: 0 }
    if (Math.abs(value - sample.value) > 1e-9) sample.until = time + WORK_HOLD
    sample.value = value
    this.samples.set(entity, sample)
    return time < sample.until
  }

  forgetMissing(world: WorldView) {
    for (const entity of this.samples.keys()) if (!world.has(entity, Building)) this.samples.delete(entity)
  }
}
