import type { Entity } from '@kharos/engine/ecs'
import { BUILDINGS } from '../base/buildingTypes'
import { ownUnits } from '../common'
import { orderBuild, orderWalls, workIn } from '../base/construction'
import { orderDigs } from '../terrain/earthworks'
import { isBusyBuilder, queueOrder } from './queue'
import { orderPave, removePave } from '../terrain/paving'
import { orderPipes, orderWells } from '../logistics/piping'
import type { Command } from './command'
import type { Sim } from '../state'
import { assignBuilders } from '../base/worksites'

type TileCommand = Extract<Command, { tiles: number[] }>

// Площадка оплачивается сразу. Занятые строители получают работу в очередь.
export function issueTileOrder(sim: Sim, player: number, command: TileCommand): boolean {
  const { tiles } = command
  if (!Array.isArray(tiles) || !Array.isArray(command.builders)) return false
  const builders = ownUnits(sim, player, command.builders)
  const { busy, free } = splitBuilders(sim, builders, command.queue)
  if (!placeTiles(sim, player, command, free, builders)) return false
  const work = busy.length ? workIn(sim, player, tiles) : undefined
  if (work !== undefined) queueOrder(sim, player, { type: 'assist', units: busy, site: work, queue: true })
  return true
}

function splitBuilders(sim: Sim, builders: Entity[], queueAll = false) {
  const busy: Entity[] = []
  const free: Entity[] = []
  for (const entity of builders) {
    if (queueAll || isBusyBuilder(sim, entity)) busy.push(entity)
    else free.push(entity)
  }
  return { busy, free }
}

function placeTiles(sim: Sim, player: number, command: TileCommand, free: Entity[], builders: Entity[]) {
  const { tiles } = command
  switch (command.type) {
    case 'pave': return orderPave(sim, player, command.kind, tiles, free) > 0
    case 'pipes': return orderPipes(sim, player, tiles, free) > 0
    case 'walls': return orderWalls(sim, player, tiles, free, command.gate === true ? 'gate' : 'wall') > 0
    case 'wells': return orderWells(sim, player, tiles, free)
    case 'unpave': return removePave(sim, player, tiles, builders, free)
    case 'dig': {
      const first = orderDigs(sim, player, command.kind, tiles)
      if (first === undefined) return false
      assignBuilders(sim, player, first, free)
      return true
    }
  }
}

export function issueBuildOrder(sim: Sim, player: number, command: Extract<Command, { type: 'build' }>) {
  if (!Object.hasOwn(BUILDINGS, command.building) || !Array.isArray(command.builders)) return false
  const { busy, free } = splitBuilders(sim, command.builders as Entity[])
  const site = orderBuild(sim, player, command.building, command.x, command.y, free)
  if (site === undefined) return false
  if (busy.length) queueOrder(sim, player, { type: 'assist', units: busy, site, queue: true })
  return true
}
