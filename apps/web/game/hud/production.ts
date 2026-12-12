import { exactOf, round } from './format'
import type { Entity } from '@kharos/engine/ecs'
import { CORE, canPack, canSendDeploy, isDeployBlocked } from '@kharos/sim/base'
import { Building, Converting, Deploys, Producer, Site, Unit } from '@kharos/sim/components'
import {
  QUEUE_LIMIT, armyOf, buildTicks, missingRequirements, missingResearch, overLimit, producibleBy,
} from '@kharos/sim/economy'
import { UNITS, unitSpec } from '@kharos/sim/units'
import type { Scene } from '../scene'
import type { HudState } from './state'

/** У однотипных производителей новый заказ идёт в кратчайшую очередь, а на панели видна самая длинная. */
export function productionOf({ sim, player, targeting }: Scene, producers: Entity[], credits: number): Pick<HudState, 'conversion' | 'production'> {
  const { world } = sim
  let entity = producers[0]
  if (entity === undefined) return { conversion: null, production: null }
  const type = world.get(entity, Building)?.type
  let busiest = entity
  let shortest = world.get(entity, Producer)!
  let longest = shortest
  for (let i = 1; i < producers.length; i++) {
    const other = producers[i]
    if (!type || world.get(other, Building)?.type !== type) return { conversion: null, production: null }
    const producer = world.get(other, Producer)!
    if (producer.queue.length < shortest.queue.length) {
      shortest = producer
      entity = other
    }
    if (producer.queue.length > longest.queue.length) {
      longest = producer
      busiest = other
    }
  }
  const converting = world.get(entity, Converting)
  const isUnit = world.has(entity, Unit)
  const conversion: HudState['conversion'] = producers.length === 1 && (isUnit || type === CORE) ? {
    kind: isUnit ? 'deploy' : 'pack',
    command: isUnit ? { type: 'deploy', unit: entity } : { type: 'pack', building: entity },
    possible: isUnit ? canSendDeploy(sim, player, entity) : canPack(sim, player, entity),
    progress: converting ? round(1 - converting.left / converting.total) : null,
    blocked: isDeployBlocked(sim, entity),
    choosing: targeting?.type === 'deploy' && targeting.unit === entity,
    traveling: !converting && world.has(entity, Deploys),
    cancel: isUnit && (converting || world.has(entity, Deploys)) ? { type: 'cancelDeploy', unit: entity } : null,
  } : null
  const [first] = longest.queue
  const needed = first ? buildTicks(first, sim.time.step) : 0
  const army = sim.rules.armyLimit > 0 ? { used: armyOf(sim, player), limit: sim.rules.armyLimit } : null
  const production: HudState['production'] = {
    producer: entity,
    busiest,
    count: producers.length,
    queue: [...longest.queue],
    progress: first ? round(Math.min(1, longest.progress / needed)) : 0,
    exitBlocked: !!first && longest.progress >= needed && world.has(busiest, Building) && !world.has(busiest, Converting) && !world.has(busiest, Site),
    full: shortest.queue.length >= QUEUE_LIMIT,
    building: !isUnit,
    rally: longest.rally.length > 0,
    // После исследования новый заказ занимает свою ячейку, клавиши прежних заказов остаются на месте.
    options: producibleBy(sim, entity).flatMap((unit, index) => missingResearch(sim, player, unit) ? [] : [{
      index,
      unit,
      cost: UNITS[unit].cost,
      affordable: credits >= UNITS[unit].cost,
      materials: exactOf(unitSpec(unit).materials ?? {}),
      missing: missingRequirements(sim, player, unit),
      capped: overLimit(sim, player, unit, army?.used),
    }]),
    army,
  }
  return { conversion, production }
}
