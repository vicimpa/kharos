import type { Entity } from '@kharos/engine/ecs'
import { wrap } from '@kharos/sim'
import { activeRepairs } from '@kharos/sim/base'
import {
  Accumulator, Batch, Beam, Building, Chaser, Converting, Ghost, Missile, Owner, Position, Reactor, Shield, Silo,
  Turret,
} from '@kharos/sim/components'
import { type PowerState, isBurning } from '@kharos/sim/economy'
import type { Audio } from '../../audio/mixer'
import type { LoopName } from '../../audio/bank/catalog'
import { HEARING, nearness, sideOf, soundCenter, type SoundOutput, type SoundScene } from './hearing'
import { SILO_DOORS_OPEN, SILO_RISE, SILO_STEAM, chaserAt, launchProgress, missileAt } from '../missiles'

/** Громкость петель при «полном» звучании. */
const LEVELS: readonly [LoopName, number][] = [
  ['flow', 0.12], ['overload', 0.4], ['construct', 0.28], ['weld', 0.16], ['tractor', 0.1], ['servo', 0.12],
  ['reactor', 0.3], ['dome', 0.06], ['hydraulic', 0.3], ['steam', 0.4], ['rocket', 0.6], ['charge', 0.05],
]
/** Сколько вблизи звучащих набирают полную громкость петли: 1 − e^(−сумма/SATURATE). */
const SATURATE = 2
/** Медленнее этого, в радианах за тик, башня не жужжит. */
const SERVO_MIN = 0.01

export function createSoundLoops(scene: SoundScene, audio: Pick<Audio, 'loop'>, { notice }: SoundOutput) {
  const sum = new Map<LoopName, number>()
  const side = new Map<LoopName, number>()
  let overloaded = false
  const centerOf = (entity: Entity) => soundCenter(scene.sim, entity)

  const add = (name: LoopName, x: number, y: number, weight = 1) => {
    const near = nearness(scene, x, y, HEARING) * weight
    if (near <= 0) return
    sum.set(name, (sum.get(name) ?? 0) + near)
    side.set(name, (side.get(name) ?? 0) + near * sideOf(scene, x))
  }

  return (clock: number, fresh: boolean, states: ReadonlyMap<Entity, PowerState>, sites: ReadonlyMap<Entity, { until: number }>) => {
    const { sim, player } = scene
    const { world, time } = sim
    sum.clear()
    side.clear()

    // Перегруз: трещат перегруженные станции; своя сеть только что перегрузилась — сигнал.
    let overload = false
    for (const [entity, state] of states) {
      if (state !== 'overload' || !world.has(entity, Position) || world.has(entity, Ghost)) continue
      const { x, y } = centerOf(entity)
      add('overload', x, y)
      if (world.get(entity, Owner)?.player === player) overload = true
    }
    if (!fresh && overload && !overloaded) notice('brownout')
    overloaded = overload

    for (const [entity] of world.query(Reactor, Position)) {
      if (!isBurning(sim, entity)) continue
      const { x, y } = centerOf(entity)
      add('reactor', x, y)
    }
    for (const [entity, accumulator] of world.query(Accumulator, Position)) {
      if (Math.abs(accumulator.flow) < 1e-9) continue
      const { x, y } = centerOf(entity)
      add('charge', x, y)
    }
    for (const [entity, site] of sites) {
      if (clock < site.until && world.has(entity, Building)) {
        const { x, y } = centerOf(entity)
        add('construct', x, y)
      }
    }
    for (const link of activeRepairs(sim)) add('weld', link.toX, link.toY)
    for (const [, beam, position] of world.query(Beam, Position)) if (beam.links.length) add('tractor', position.x, position.y)
    for (const [, turret, position] of world.query(Turret, Position)) {
      if (Math.abs(wrap(turret.angle - turret.prevAngle)) > SERVO_MIN) add('servo', position.x, position.y)
    }
    for (const [entity, shield] of world.query(Shield, Position)) {
      if (shield.charge <= 0) continue
      const { x, y } = centerOf(entity)
      add('dome', x, y)
    }
    for (const [entity, silo] of world.query(Silo, Position)) {
      if (silo.start < 0) continue
      const share = launchProgress(silo.start, time.tick + time.alpha, time.step)
      const { x, y } = centerOf(entity)
      if (share < SILO_DOORS_OPEN) add('hydraulic', x, y)
      if (share >= SILO_STEAM) add('steam', x, y, (share - SILO_STEAM) / (1 - SILO_STEAM))
      if (share >= SILO_RISE) add('rocket', x, y, ((share - SILO_RISE) / (1 - SILO_RISE)) ** 2)
    }
    for (const [entity] of world.query(Converting, Position)) {
      const { x, y } = centerOf(entity)
      add('hydraulic', x, y, 0.6)
    }
    // Трубы: груз в пути звучит там, докуда дотёк.
    for (const [, batch] of world.query(Batch)) {
      const share = (time.tick + time.alpha - batch.sent) / Math.max(1, batch.arrive - batch.sent)
      if (share < 0 || share > 1) continue
      const points = batch.path.filter((node) => world.has(node as Entity, Position)).map((node) => centerOf(node as Entity))
      if (!points.length) continue
      const at = points[Math.min(points.length - 1, Math.floor(share * points.length))]
      add('flow', at.x, at.y)
    }
    for (const [, missile] of world.query(Missile)) {
      const at = missileAt(missile, time.tick + time.alpha, time.step)
      add('rocket', at.x, at.y)
    }
    for (const [, chaser] of world.query(Chaser)) {
      const at = chaserAt(chaser, time.tick + time.alpha)
      add('rocket', at.x, at.y, 0.5)
    }

    for (const [name, level] of LEVELS) {
      const total = sum.get(name) ?? 0
      audio.loop(name, level * (1 - Math.exp(-total / SATURATE)), total ? (side.get(name) ?? 0) / total : 0)
    }
  }
}
