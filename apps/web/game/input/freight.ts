import type { Entity } from '@kharos/engine/ecs'
import { NONE, isOwn } from '@kharos/sim'
import { isReady } from '@kharos/sim/base'
import { Airlift, Building, Collection, Hauler, SupplyLine, Unit, Wanted } from '@kharos/sim/components'
import { airCargoAt, airliftPlan, canLinkSupply, isCarrySource, salvagePlan } from '@kharos/sim/logistics'
import { sendCommand, type FreightPick, type Scene, type Targeting } from '../scene'
import type { Point } from '../camera/view'
import { unitUnder } from './orders'

export const pickingGroup = (target: Targeting | null) =>
  target?.type === 'freight' && 'picked' in target.pick

export const hasFinishButton = (target: Targeting | null) =>
  target?.type === 'route' || target?.type === 'serve' || pickingGroup(target)

export function canPickFreight({ selection, sim, player }: Pick<Scene, 'selection' | 'sim' | 'player'>, pick: FreightPick) {
  const selected = (id: number) => selection.has(id as Entity) && isOwn(sim, player, id as Entity)
  switch (pick.kind) {
    case 'gather': return selected(pick.station)
    case 'deliverOre': return pick.mines.some(selected)
    case 'supplyTo': return selected(pick.from)
    case 'assignLine': return selected(pick.from) && sim.world.has(pick.from as Entity, SupplyLine)
    case 'salvage':
    case 'embark': return pick.units.some(selected)
    default: return selected(pick.plane) && !sim.world.has(pick.plane as Entity, Airlift)
  }
}

type GroupPick = Extract<FreightPick, { picked: number[] }>

/** Щелчок переключает отметку. Рамка только добавляет объекты и оставляет станцию выделенной. */
export function addFreightTargets({ sim, player }: Scene, pick: GroupPick, hits: Entity[], toggle = false) {
  let found = false
  for (const entity of hits) {
    if (pick.kind === 'gather') {
      if (sim.world.get(entity, Building)?.type !== 'mine' || !isReady(sim, player, entity)) continue
    } else if (!sim.world.has(entity, Hauler) || !isOwn(sim, player, entity) || sim.world.has(entity, Airlift)) continue
    const index = pick.picked.indexOf(entity)
    if (index < 0) pick.picked.push(entity)
    else if (toggle) pick.picked.splice(index, 1)
    found = true
  }
  return found
}

export function finishFreight(scene: Scene, pick: FreightPick) {
  const { sim, player } = scene
  if (pick.kind === 'gather') {
    const remove: number[] = []
    const add = pick.picked.filter(id => isReady(sim, player, id as Entity) && sim.world.get(id as Entity, Collection)?.station !== pick.station)
    for (const [mine, collection] of sim.world.query(Collection)) {
      if (collection.station === pick.station && !pick.picked.includes(mine) && isOwn(sim, player, mine)) remove.push(mine)
    }
    if (remove.length) sendCommand(scene, { type: 'collect', mines: remove, station: NONE })
    if (add.length) sendCommand(scene, { type: 'collect', mines: add, station: pick.station })
  } else if (pick.kind === 'assignLine') {
    const { from } = pick
    const line = sim.world.get(from as Entity, SupplyLine)
    if (!line) return
    const { to, resource, keep, target } = line
    const trucks = pick.picked.filter(id => isOwn(sim, player, id as Entity))
    sendCommand(scene, { type: 'linkSupply', from, to, resource: resource ?? undefined, keep, target, trucks })
  }
}

/** Цель на карте проверяем до отправки. Отказ оставляет режим открытым для повторного выбора. */
export function pickFreight(scene: Scene, pick: FreightPick, point: Point) {
  const { sim, player } = scene
  const x = Math.floor(point.x), y = Math.floor(point.y)
  const building = sim.occupancy.at(x, y)
  switch (pick.kind) {
    case 'gather':
    case 'assignLine': {
      const entity = pick.kind === 'gather' ? building : unitUnder(scene, point.x, point.y)
      if (entity === undefined || !addFreightTargets(scene, pick, [entity], true)) scene.feedback?.denied()
      return
    }
    case 'deliverOre':
      if (building === undefined || !sim.world.has(building, Wanted) || !isReady(sim, player, building)) return scene.feedback?.denied()
      sendCommand(scene, { type: 'collect', mines: pick.mines.filter(id => isReady(sim, player, id as Entity)), station: building })
      break
    case 'supplyTo': {
      const from = pick.from as Entity
      const line = sim.world.get(from, SupplyLine)
      const resource = pick.resource ?? line?.resource ?? undefined
      if (building === undefined || !canLinkSupply(sim, player, from, building, resource)) return scene.feedback?.denied()
      sendCommand(scene, { type: 'linkSupply', from, to: building, resource,
        keep: line?.keep, target: line?.target, trucks: line ? [...line.trucks] : [] })
      break
    }
    case 'salvage': {
      const units = pick.units.filter(id => scene.selection.has(id as Entity))
      if (!salvagePlan(sim, player, units, x, y).piles.length) return scene.feedback?.denied()
      sendCommand(scene, { type: 'salvage', units, x, y })
      break
    }
    case 'airSource':
      if (building === undefined || !isReady(sim, player, building) || !isCarrySource(sim, player, building)) return scene.feedback?.denied()
      scene.truckMenu = building
      break
    case 'embark': {
      const plane = unitUnder(scene, point.x, point.y)
      if (plane === undefined || !sim.world.get(plane, Airlift)?.repeat) return scene.feedback?.denied()
      const { units } = airliftPlan(sim, plane, pick.units)
      if (!units.length) return scene.feedback?.denied()
      sendCommand(scene, { type: 'embark', plane, units })
      break
    }
    case 'flyTo':
    case 'shuttle': {
      const { plane, units, cargo } = pick
      const plan = airliftPlan(sim, plane as Entity, units)
      if (!sim.world.has(plane as Entity, Unit) || plan.units.length !== units.length) return scene.feedback?.denied()
      if (cargo && (cargo.amount > plan.cargo || cargo.amount > airCargoAt(sim, plane as Entity, cargo.from as Entity, cargo.resource))) return scene.feedback?.denied()
      sendCommand(scene, { type: 'airlift', plane, units: plan.units, x, y, repeat: pick.kind === 'shuttle', ...cargo })
      break
    }
  }
  scene.targeting = null
}
