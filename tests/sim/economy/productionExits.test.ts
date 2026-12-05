import { expect, test } from 'bun:test'
import { DEFAULT_CONFIG, tileKey } from '@kharos/engine/terrain'
import { createSim } from '@kharos/sim'
import { buildingSpec, placeBuilding } from '@kharos/sim/base'
import { Position, Producer, Unit } from '@kharos/sim/components'
import { buildTicks } from '@kharos/sim/economy'
import { spawnUnit } from '@kharos/sim/units'

test('два готовых завода занимают общий выход по очереди, даже если над ним завис дрон', () => {
  const sim = createSim({ generator: { ...DEFAULT_CONFIG, blank: true }, size: 96 })
  const walls = new Set<number>()
  const { width, height } = buildingSpec('factory')
  const factories = [-width, 1].map(x => {
    const y = -1
    const factory = placeBuilding(sim.world, 'factory', x, y, 1)
    const queue = sim.world.get(factory, Producer)!
    queue.queue = ['buggy']
    queue.progress = buildTicks('buggy', sim.time.step)
    const wall = (x: number, y: number) => {
      const key = tileKey(x, y)
      if ((x === 0 && y === 0) || walls.has(key)) return
      walls.add(key)
      placeBuilding(sim.world, 'wall', x, y, 1)
    }
    for (let dx = 0; dx < width; dx++) { wall(x + dx, y - 1); wall(x + dx, y + height) }
    for (let dy = 0; dy < height; dy++) { wall(x - 1, y + dy); wall(x + width, y + dy) }
    return queue
  })
  spawnUnit(sim, 'drone', 1, 0, 0)
  const ground = () => {
    for (const [id, unit] of sim.world.query(Unit)) if (unit.type === 'buggy') return id
    throw new Error('Машина не вышла из завода')
  }
  sim.advance(sim.time.step)
  const first = ground()
  expect(sim.world.get(first, Position)).toEqual({ x: 0.5, y: 0.5 })
  expect(factories.map(p => p.queue.length)).toEqual([0, 1])
  sim.advance(sim.time.step)
  expect(sim.world.count(Unit)).toBe(2)
  // Центр машины пересёк границу ячейки индекса. Через край она всё ещё перекрывает выход.
  sim.world.set(first, Position, { x: -0.1, y: 0.5 })
  sim.advance(sim.time.step)
  expect(factories[1].queue).toEqual(['buggy'])
  sim.world.destroy(first)
  sim.advance(sim.time.step)
  expect(factories[1].queue).toEqual([])
  expect(ground()).not.toBe(first)
  expect(sim.world.count(Unit)).toBe(2)
  sim.destroy()
})
