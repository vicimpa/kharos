import type { Entity } from '@kharos/engine/ecs'
import { isOwn } from '@kharos/sim'
import { isReady } from '@kharos/sim/base'
import { Airlift, Building, Collection, Hauler, Position, SupplyLine, Unit, Wanted } from '@kharos/sim/components'
import { hasResearch } from '@kharos/sim/economy'
import { airliftPlan, collectionStatus, lineStatus } from '@kharos/sim/logistics'
import { unitSpec } from '@kharos/sim/units'
import type { Scene } from '../scene'

/** Адрес для панели всегда берём из текущей реплики. При утрате пункта не раскрываем координаты. */
function address({ sim, player }: Scene, id: number) {
  const entity = id as Entity
  const p = isReady(sim, player, entity) && sim.world.has(entity, Wanted) && sim.world.get(entity, Position)
  return p ? `(${p.x}, ${p.y})` : null
}

function assignedLine(scene: Scene, truck: Entity) {
  const { sim, player } = scene
  for (const [from, line] of sim.world.query(SupplyLine)) {
    if (!line.trucks.includes(truck) || !isReady(sim, player, from)) continue
    const peers = line.trucks.filter(id => id !== truck && isOwn(sim, player, id as Entity) && sim.world.has(id as Entity, Hauler))
    return {
      from, to: line.to, resource: line.resource, keep: line.keep, target: line.target, peers,
      source: address(scene, from), address: address(scene, line.to), status: lineStatus(sim, from),
    }
  }
  return null
}

function stationOf(scene: Scene, from: Entity) {
  const { sim, player } = scene
  const mines: number[] = []
  for (const [entity, collection] of sim.world.query(Collection)) {
    if (collection.station === from && isReady(sim, player, entity)) mines.push(entity)
  }
  const link = sim.world.get(from, SupplyLine)
  const line = link && {
    to: link.to, resource: link.resource, keep: link.keep, target: link.target,
    trucks: link.trucks.filter(id => isOwn(sim, player, id as Entity) && sim.world.has(id as Entity, Hauler)),
    address: address(scene, link.to), status: lineStatus(sim, from),
  }
  return { from, mines, line }
}

function hasStation({ sim, player }: Scene) {
  if (!hasResearch(sim, player, 'metalOre')) return false
  for (const [station] of sim.world.query(Wanted)) if (isReady(sim, player, station)) return true
  return false
}

function collectionOf(scene: Scene, mines: Entity[]) {
  const { sim } = scene
  const bound = mines.filter(entity => sim.world.has(entity, Collection))
  const first = bound[0]
  if (first === undefined && !hasStation(scene)) return null
  const station = first === undefined ? undefined : sim.world.get(first, Collection)?.station
  const mixed = bound.length !== mines.length || bound.some(mine => sim.world.get(mine, Collection)?.station !== station)
  return { mines, count: bound.length, address: station === undefined || mixed ? null : address(scene, station),
    status: first === undefined || mixed ? undefined : collectionStatus(sim, first) }
}

function planeOf(scene: Scene, plane: Entity, group: Entity[]) {
  const { sim } = scene
  const flight = sim.world.get(plane, Airlift)
  return {
    plane, ...airliftPlan(sim, plane, group),
    flight: flight && {
      phase: flight.phase, repeat: flight.repeat, aboard: flight.aboard.length, waiting: flight.waiting.length,
      destination: `(${flight.x}, ${flight.y})`,
    },
  }
}

/** Настройки показываем для одной станции или борта. Рамка шахт допускает несколько адресов. */
export function freightHud(scene: Scene) {
  const { sim, player, selection } = scene
  const mines: Entity[] = []
  const planes: Entity[] = []
  const group: Entity[] = []
  let station = null
  let assignment = null
  for (const entity of selection) {
    if (!isOwn(sim, player, entity)) continue
    const unit = sim.world.get(entity, Unit)
    if (unit) {
      if (selection.size === 1 && sim.world.has(entity, Hauler) && !sim.world.has(entity, Airlift)) assignment = assignedLine(scene, entity)
      const spec = unitSpec(unit.type)
      if (spec.seats) planes.push(entity)
      if (spec.boardingSize) group.push(entity)
    } else if (isReady(sim, player, entity)) {
      if (sim.world.get(entity, Building)?.type === 'mine') mines.push(entity)
      if (selection.size === 1 && sim.world.has(entity, Wanted)) station = stationOf(scene, entity)
    }
  }
  const plane = planes.length === 1 ? planeOf(scene, planes[0], group) : null
  let embark = null
  if (!planes.length && group.length) {
    for (const [entity, flight] of sim.world.query(Airlift)) {
      if (flight.repeat && isOwn(sim, player, entity)) {
        embark = group
        break
      }
    }
  }
  return { station, assignment, collection: mines.length ? collectionOf(scene, mines) : null, plane, embark }
}
