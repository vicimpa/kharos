import type { Entity } from '@kharos/engine/ecs'
import { Boarding, Builds, Converting, Deploys, Fetch, Path } from '../components'
import { cancelDeploy } from '../base/conversion'
import { releaseHauler } from '../logistics/haulers'
import type { Sim } from '../state'
import { clearTactics } from '../units/tactics'
import { stopAttack } from '../combat/turrets'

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
  if (world.has(entity, Boarding)) world.remove(entity, Boarding)
  world.remove(entity, Path)
  leaveAssignment(sim, entity)
  if (world.has(entity, Deploys) || world.has(entity, Converting)) cancelDeploy(sim, player, entity)
}
