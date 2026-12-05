import type { Entity } from '@kharos/engine/ecs'
import { isOwn } from '@kharos/sim'
import type { BuildingType } from '@kharos/sim/base'
import { Building, Site, Unit } from '@kharos/sim/components'
import type { UnitType } from '@kharos/sim/units'
import type { Scene } from '../scene'

/** Цифры групп в порядке клавиш. */
export const GROUP_DIGITS = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '0'] as const

/** Игрок может выбрать только свои живые юниты, стройплощадки и здания из сохранённой группы. */
export function liveMembers({ groups, sim, player }: Scene, digit: string): Entity[] {
  return groups.get(digit)?.filter(entity => isOwn(sim, player, entity) &&
    (sim.world.has(entity, Unit) || sim.world.has(entity, Building) || sim.world.has(entity, Site))) ?? []
}

/** При равных количествах портрет получает первый вид в порядке группы. */
function mostCommon<T>(counts: Map<T, number>) {
  let winner: T | null = null
  let max = 0
  for (const [type, count] of counts) if (count > max) {
    max = count
    winner = type
  }
  return winner
}

export interface ControlGroup {
  digit: string
  count: number
  unit: UnitType | null
  building: BuildingType | null
  selected: boolean
}

/** Группы игрока для панели: живые свои в каждой и кого в ней больше всех. */
export function groupsOf(scene: Scene): ControlGroup[] {
  const { sim, selection } = scene
  const { world } = sim
  const groups: ControlGroup[] = []
  for (const digit of GROUP_DIGITS) {
    if (!scene.groups.has(digit)) continue
    const members = liveMembers(scene, digit)
    if (!members.length) continue
    const units = new Map<UnitType, number>()
    const buildings = new Map<BuildingType, number>()
    for (const entity of members) {
      const unit = world.get(entity, Unit)?.type
      if (unit) {
        units.set(unit, (units.get(unit) ?? 0) + 1)
      } else {
        const building = world.get(entity, Building)?.type ?? world.get(entity, Site)?.type
        if (building) buildings.set(building, (buildings.get(building) ?? 0) + 1)
      }
    }
    groups.push({
      digit,
      count: members.length,
      unit: mostCommon(units),
      building: units.size ? null : mostCommon(buildings),
      selected: members.length === selection.size && members.every((entity) => selection.has(entity)),
    })
  }
  return groups
}
