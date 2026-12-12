import type { Entity, World } from '@kharos/engine/ecs'
import { Airlift, Armed, Beam, Boarding, Hauler, Health, Inventory, Magazine, Passenger, Path, Position, Repair, Tactics, Unit } from '../components'
import type { Sim } from '../state'
import { canStand } from '../units/passability'
import { airborne, onFoot, unitSpec } from '../units/unitTypes'

/** При потере борта очередь освобождается, находившиеся на борту исчезают вместе с ним. */
export function watchFlights(world: World) {
  world.observe([Airlift], (plane, flight) => () => {
    for (const id of flight.waiting) {
      const entity = id as Entity
      if (world.get(entity, Boarding)?.plane !== plane) continue
      world.remove(entity, Boarding)
      world.remove(entity, Path)
    }
    for (const id of flight.aboard) {
      const entity = id as Entity
      if (world.get(entity, Passenger)?.plane === plane) world.destroy(entity)
    }
  })
}

/** Изолируем пассажира от наземных систем и обзора. Номер сущности и её очередь не меняются. */
export function board(world: World, plane: Entity, entity: Entity) {
  world.add(entity, Passenger({
    plane,
    unit: world.get(entity, Unit)!,
    health: world.get(entity, Health)!,
    repair: world.get(entity, Repair),
    armed: world.get(entity, Armed),
    magazine: world.get(entity, Magazine),
    inventory: world.get(entity, Inventory),
    beam: world.get(entity, Beam),
    hauler: world.get(entity, Hauler),
    tactics: world.get(entity, Tactics),
  }))
  for (const component of [Boarding, Path, Unit, Position, Health, Repair, Armed, Magazine, Inventory, Beam, Hauler, Tactics]) {
    world.remove(entity, component)
  }
}

interface Place { x: number; y: number; radius: number }

/** Ищем площадку для всей группы, не меняя мир, пока не найдётся последнее место. */
export function land(sim: Sim, aboard: number[], x: number, y: number) {
  if (!aboard.length) return true
  const { world } = sim
  const taken: Place[] = []
  const radius = 3
  for (const [id, at, unit] of world.query(Position, Unit)) {
    if (Math.abs(at.x - x) > radius + 3 || Math.abs(at.y - y) > radius + 3 || airborne(sim, id, unit.type)) continue
    taken.push({ x: at.x, y: at.y, radius: unitSpec(unit.type).radius })
  }
  const places: { entity: Entity; at: Place; passenger: ReturnType<typeof Passenger.create> }[] = []
  for (const id of aboard) {
    const entity = id as Entity
    const passenger = world.get(entity, Passenger)
    if (!passenger) continue
    const type = passenger.unit.type
    const size = unitSpec(type).radius
    let at: Place | undefined
    for (let ring = 0; ring <= radius && !at; ring++) {
      for (let dy = -ring; dy <= ring && !at; dy++) {
        for (let dx = -ring; dx <= ring; dx++) {
          if (Math.max(Math.abs(dx), Math.abs(dy)) !== ring || !canStand(sim, false, x + dx, y + dy, onFoot(type))) continue
          const cx = x + dx + 0.5
          const cy = y + dy + 0.5
          if (taken.some(p => Math.hypot(p.x - cx, p.y - cy) < size + p.radius)) continue
          at = { x: cx, y: cy, radius: size }
          break
        }
      }
    }
    if (!at) return false
    taken.push(at)
    places.push({ entity, at, passenger })
  }
  for (const { entity, at, passenger } of places) {
    const { unit, health, repair, armed, magazine, inventory, beam, hauler, tactics } = passenger
    world.remove(entity, Passenger)
    world.add(entity, Position({ x: at.x, y: at.y }))
    world.add(entity, Unit({ ...unit, prevX: at.x, prevY: at.y }))
    world.add(entity, Health(health))
    if (repair) world.add(entity, Repair(repair))
    if (armed) world.add(entity, Armed(armed))
    if (magazine) world.add(entity, Magazine(magazine))
    if (inventory) world.add(entity, Inventory(inventory))
    if (beam) world.add(entity, Beam({ ...beam, links: [] }))
    if (hauler) world.add(entity, Hauler(hauler))
    if (tactics) world.add(entity, Tactics(tactics))
  }
  aboard.length = 0
  return true
}
