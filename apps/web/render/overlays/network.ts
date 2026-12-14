import type { Entity, WorldView } from '@kharos/engine/ecs'
import { BUILDINGS, isPipe } from '@kharos/sim/base'
import { Building, Owner, Position, Site } from '@kharos/sim/components'
import { networkOf, type Zone } from '@kharos/sim/economy'
import type { Scene } from '../../game/scene'

/** Обводка построек и линии под грузом показывают одну и ту же сеть снабжения. */
export function selectedNetworks({ selection, sim, player }: Pick<Scene, 'selection' | 'sim' | 'player'>) {
  const selected = new Set<Zone>()
  for (const entity of selection) {
    const { world } = sim
    if (!world.has(entity, Building) && !world.has(entity, Site)) continue
    if (world.get(entity, Owner)?.player !== player) continue
    const network = networkOf(sim, entity)
    if (network) selected.add(network)
  }
  return selected
}

interface Marks {
  buildings: Entity[]
  pipes: { x: number; y: number; endX: number; endY: number }[]
}

// При изменении связности симуляция заменяет объект сети целиком.
const cached = new WeakMap<Zone, Marks>()

export function networkMarks(world: WorldView, zone: Zone): Marks {
  const previous = cached.get(zone)
  if (previous) return previous
  const marks: Marks = { buildings: [...zone.sites], pipes: [] }
  for (const id of zone.buildings) {
    if (world.get(id, Building)?.type !== 'pipe') marks.buildings.push(id)
  }
  // Линия заканчивается на стенке здания напротив трубы. Подземные участки
  // уже отмечены пунктиром колодцев, стыки соседних складов линий не требуют.
  for (let i = 0; i < zone.edges.length; i += 3) {
    if (zone.edges[i + 2] !== 1) continue
    const a = zone.edges[i] as Entity, b = zone.edges[i + 1] as Entity
    const first = world.get(a, Building) ?? world.get(a, Site)
    const second = world.get(b, Building) ?? world.get(b, Site)
    if (!first || !second) continue
    const forward = isPipe(first.type)
    if (!forward && !isPipe(second.type)) continue
    const other = forward ? second : first
    const from = world.get(forward ? a : b, Position), to = world.get(forward ? b : a, Position)
    if (!from || !to) continue
    const x = from.x + 0.5, y = from.y + 0.5
    const { width, height } = BUILDINGS[other.type]
    const endX = isPipe(other.type) ? to.x + 0.5 : Math.max(to.x, Math.min(to.x + width, x))
    const endY = isPipe(other.type) ? to.y + 0.5 : Math.max(to.y, Math.min(to.y + height, y))
    marks.pipes.push({ x, y, endX, endY })
  }
  cached.set(zone, marks)
  return marks
}
