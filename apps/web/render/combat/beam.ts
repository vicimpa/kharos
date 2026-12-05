import type { Entity, WorldView } from '@kharos/engine/ecs'
import { BUILDINGS, type RepairLink } from '@kharos/sim/base'
import { Beam, Building, Position, Unit } from '@kharos/sim/components'
import type { Good } from '@kharos/sim/economy'
import { UNITS } from '@kharos/sim/units'
import { drawnPosition } from '../interpolation'

const BEAM_INSET = 0.4

interface BeamAnchor {
  x: number
  y: number
  width: number
  height: number
}

function beamAnchor(world: WorldView, entity: Entity, alpha: number): BeamAnchor | undefined {
  const position = world.get(entity, Position)
  if (!position) return undefined
  const unit = world.get(entity, Unit)
  if (unit) return { ...drawnPosition(position, unit, alpha), width: 0, height: 0 }
  const building = world.get(entity, Building)
  if (!building) return { x: position.x, y: position.y, width: 0, height: 0 }
  const { width, height } = BUILDINGS[building.type]
  return { x: position.x, y: position.y, width, height }
}

/** На здании луч заканчивается внутри основания со стороны центра партнёра; у юнита — в интерполированной позиции. */
function beamEnd(anchor: BeamAnchor, partner: BeamAnchor) {
  if (!anchor.width) return anchor
  const insetX = Math.min(BEAM_INSET, anchor.width / 2)
  const insetY = Math.min(BEAM_INSET, anchor.height / 2)
  return {
    x: Math.min(anchor.x + anchor.width - insetX, Math.max(anchor.x + insetX, partner.x + partner.width / 2)),
    y: Math.min(anchor.y + anchor.height - insetY, Math.max(anchor.y + insetY, partner.y + partner.height / 2)),
  }
}

export interface TransportBeam {
  emitter: Entity
  target: Entity
  resource: Good
  fromX: number
  fromY: number
  toX: number
  toY: number
}

/** Общая геометрия для света и груза в одном кадре. Несколько лучей используют одну позицию каждого участника. */
export function transportBeams(world: WorldView, alpha: number): TransportBeam[] {
  const anchors = new Map<Entity, BeamAnchor | undefined>()
  const anchorOf = (entity: Entity) => {
    if (!anchors.has(entity)) anchors.set(entity, beamAnchor(world, entity, alpha))
    return anchors.get(entity)
  }
  const beams: TransportBeam[] = []
  for (const [emitter, beam] of world.query(Beam)) {
    if (!beam.links.length) continue
    const own = anchorOf(emitter)
    if (!own) continue
    for (const link of beam.links) {
      const target = link.target as Entity
      const partner = anchorOf(target)
      if (!partner) continue
      const giving = link.pulling ? partner : own
      const taking = link.pulling ? own : partner
      const from = beamEnd(giving, taking)
      const to = beamEnd(taking, giving)
      beams.push({ emitter, target, resource: link.resource, fromX: from.x, fromY: from.y, toX: to.x, toY: to.y })
    }
  }
  return beams
}

export function repairBeam(world: WorldView, link: RepairLink, alpha: number) {
  let { fromX, fromY, toX, toY } = link
  const target = world.get(link.to, Unit)
  const position = world.get(link.to, Position)
  if (target && position) ({ x: toX, y: toY } = drawnPosition(position, target, alpha))
  const tool = world.get(link.from, Unit)
  const length = Math.hypot(toX - fromX, toY - fromY)
  if (tool && length) {
    const reach = Math.min(UNITS[tool.type].radius, length) / length
    fromX += (toX - fromX) * reach
    fromY += (toY - fromY) * reach
  }
  return { fromX, fromY, toX, toY }
}
