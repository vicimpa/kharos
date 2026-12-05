import type { Entity } from '@kharos/engine/ecs'
import { canHitLayer } from '../combat/fight'
import { Converting, Hauler, Repair, Unit } from '../components'
import type { Command } from './command'
import type { Sim } from '../state'
import { canFight } from '../combat/turrets'
import { flies } from '../units/unitTypes'

/** Один приказ смешанной группе получают только его исполнители. У остальных сохраняются путь и очередь. */
export function recipientFilter(sim: Sim, command: Command): ((entity: Entity) => boolean) | undefined {
  switch (command.type) {
    case 'attack': {
      const target = sim.world.get(command.target as Entity, Unit)
      const air = !!target && flies(target.type)
      return entity => canHitLayer(sim, entity, air)
    }
    case 'assist':
      return entity => entity !== command.site && sim.world.has(entity, Repair) && !sim.world.has(entity, Converting)
    case 'build': case 'upgrade': case 'demolish': case 'pave': case 'pipes': case 'walls': case 'wells': case 'unpave': case 'dig':
      return entity => sim.world.has(entity, Repair) && !sim.world.has(entity, Converting)
    case 'haul': case 'pickup': case 'supply': case 'route': case 'serve': case 'carry':
      return entity => sim.world.has(entity, Hauler)
    case 'patrol':
      return entity => canFight(sim, entity)
  }
}

export function filterRecipients(sim: Sim, command: Command): Command | undefined {
  const accepts = recipientFilter(sim, command)
  if ('units' in command) {
    if (!Array.isArray(command.units)) return
    const units = accepts ? (command.units as Entity[]).filter(accepts) : command.units
    if (!units.length) return
    if (units.length !== command.units.length) return { ...command, units }
  } else if ('builders' in command && accepts) {
    if (!Array.isArray(command.builders)) return
    return { ...command, builders: (command.builders as Entity[]).filter(accepts) }
  }
  return command
}
