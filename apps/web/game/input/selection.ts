import type { Entity } from '@kharos/engine/ecs'
import { isOwn } from '@kharos/sim'
import { BUILDINGS, type BuildingType, siteAt } from '@kharos/sim/base'
import { Building, Owner, Position, Site, Unit } from '@kharos/sim/components'
import type { UnitType } from '@kharos/sim/units'
import type { CameraMotion } from '../camera/motion'
import type { Point } from '../camera/view'
import type { Scene } from '../scene'
import { liveMembers } from './groups'

const DOUBLE_TAP = 400

export type Modifiers = { shiftKey: boolean; ctrlKey?: boolean; metaKey?: boolean }

export function createSelectionControls(scene: Scene, motion: CameraMotion) {
  const { camera } = scene
  let lastGroup: { digit: string; at: number } | null = null
  let lastClick: { entity: Entity; at: number } | null = null

  const unitsInBox = (left: number, top: number, right: number, bottom: number, type?: UnitType) => {
    const { world } = scene.sim
    const found: Entity[] = []
    for (const [entity, position, unit, owner] of world.query(Position, Unit, Owner)) {
      if (owner.player !== scene.player || (type && unit.type !== type)) continue
      if (position.x >= left && position.x <= right && position.y >= top && position.y <= bottom) found.push(entity)
    }
    return found
  }

  const buildingsInBox = (left: number, top: number, right: number, bottom: number, type?: BuildingType) => {
    const { world } = scene.sim
    const found: Entity[] = []
    for (const [entity, position, owner] of world.query(Position, Owner)) {
      if (owner.player !== scene.player) continue
      const kind = world.get(entity, Building)?.type ?? world.get(entity, Site)?.type
      if (!kind || (type && kind !== type)) continue
      const x = position.x + BUILDINGS[kind].width / 2
      const y = position.y + BUILDINGS[kind].height / 2
      if (x >= left && x <= right && y >= top && y <= bottom) found.push(entity)
    }
    return found
  }
  /** Кого выбирает рамка с углами (fromX, fromY) и (toX, toY): юниты в ней главнее, здания — только если юнитов нет. */
  const boxHits = (fromX: number, fromY: number, toX: number, toY: number) => {
    const left = Math.min(fromX, toX)
    const top = Math.min(fromY, toY)
    const right = Math.max(fromX, toX)
    const bottom = Math.max(fromY, toY)
    if (scene.targeting?.type === 'freight' && scene.targeting.pick.kind === 'gather') return buildingsInBox(left, top, right, bottom, 'mine')
    const units = unitsInBox(left, top, right, bottom)
    return units.length ? units : buildingsInBox(left, top, right, bottom)
  }
  const buildingTypeOf = (entity: Entity) => scene.sim.world.get(entity, Building)?.type ?? scene.sim.world.get(entity, Site)?.type

  // Рамка и Shift дополняют выделение сущностями одного класса — юнитами или зданиями.
  function select(entities: Entity[], add: boolean) {
    const { world } = scene.sim
    if (!add) scene.selection.clear()
    if (!entities.length) return
    const selectingUnits = world.has(entities[0], Unit)
    for (const entity of scene.selection) {
      if (world.has(entity, Unit) !== selectingUnits) scene.selection.delete(entity)
    }
    for (const entity of entities) scene.selection.add(entity)
  }

  const selectAt = (point: Point, event: Modifiers, unit: Entity | undefined) => {
    const { sim, player, selection } = scene
    const x = Math.floor(point.x)
    const y = Math.floor(point.y)
    const entity = unit ?? sim.occupancy.at(x, y) ?? siteAt(sim, x, y)
    if (entity === undefined || !isOwn(sim, player, entity)) {
      lastClick = null
      select([], event.shiftKey)
      return
    }
    const now = performance.now()
    const double = lastClick?.entity === entity && now - lastClick.at < DOUBLE_TAP
    lastClick = { entity, at: now }
    if (double || event.ctrlKey || event.metaKey) {
      const { from, to } = camera.visible
      const alike = unit !== undefined
        ? unitsInBox(from.x, from.y, to.x, to.y, sim.world.get(unit, Unit)!.type)
        : buildingsInBox(from.x, from.y, to.x, to.y, buildingTypeOf(entity))
      select(alike, event.shiftKey)
    } else if (event.shiftKey && selection.has(entity)) selection.delete(entity)
    else select([entity], event.shiftKey)
  }

  const storeGroup = (digit: string, group: Entity[]) => {
    if (group.length) scene.groups.set(digit, group)
    else scene.groups.delete(digit)
  }

  const selectGroup = (digit: string, add: boolean) => {
    const group = liveMembers(scene, digit)
    storeGroup(digit, group)
    if (!group.length) return
    select(group, add)
    const now = performance.now()
    if (lastGroup?.digit === digit && now - lastGroup.at < DOUBLE_TAP) lookAtSelection()
    lastGroup = { digit, at: now }
  }

  const assignGroup = (digit: string) => {
    const own = [...scene.selection].filter((entity) => isOwn(scene.sim, scene.player, entity))
    storeGroup(digit, own)
  }

  const lookAtSelection = () => {
    let x = 0
    let y = 0
    let count = 0
    for (const entity of scene.selection) {
      const position = scene.sim.world.get(entity, Position)
      if (!position) continue
      x += position.x
      y += position.y
      count++
    }
    if (!count) return
    motion.flyTo(x / count, y / count)
  }

  return {
    select, selectAt, boxHits, selectGroup, assignGroup, lookAtSelection,
    reset() {
      lastClick = null
      lastGroup = null
    },
  }
}
