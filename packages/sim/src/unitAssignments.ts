import type { Entity } from '@kharos/engine/ecs'
import { Builds, Converting, Deploys, Fetch, Path } from './components'
import { cancelDeploy } from './conversion'
import { releaseHauler } from './haulers'
import type { Sim } from './sim'
import { clearTactics } from './tactics'
import { stopAttack } from './turrets'

/** Освобождает юнит от текущей работы и её резервов. Груз остаётся в кузове. */
export function leaveAssignment(sim: Sim, entity: Entity) {
  sim.world.remove(entity, Builds)
  sim.world.remove(entity, Fetch)
  releaseHauler(sim, entity)
  stopAttack(sim, entity)
  clearTactics(sim, entity)
}

/** Останавливает текущее задание. Последующие приказы принадлежат очереди и снимаются отдельно. */
export function stopUnit(sim: Sim, player: number, entity: Entity) {
  const { world } = sim
  world.remove(entity, Path)
  leaveAssignment(sim, entity)
  if (world.has(entity, Deploys) || world.has(entity, Converting)) cancelDeploy(sim, player, entity)
}
