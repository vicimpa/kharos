import { expect, test } from 'bun:test'
import type { Entity } from '@kharos/engine/ecs'
import { placeBuilding } from '@kharos/sim/base'
import { Drop, Inventory, Position, Producer, Unit } from '@kharos/sim/components'
import { addCredits, buildTicks, cancelUnit } from '@kharos/sim/economy'
import { blankWorld } from '../../fixtures/world'

test('готовый наземный юнит ждёт у закрытого выхода, авиация взлетает, после открытия очередь продолжается', () => {
  const sim = blankWorld()
  const core = placeBuilding(sim.world, 'command', 0, 0, 1)
  const producer = sim.world.get(core, Producer)!
  const walls: Entity[] = []
  for (let i = 0; i < 3; i++) {
    for (const [x, y] of [[i, -1], [i, 3], [-1, i], [3, i]]) walls.push(placeBuilding(sim.world, 'wall', x, y, 1))
  }
  producer.queue = ['builder']
  const airfield = placeBuilding(sim.world, 'airfield', 10, 0, 1)
  for (let x = 10; x < 14; x++) for (const y of [-1, 3]) placeBuilding(sim.world, 'wall', x, y, 1)
  for (let y = 0; y < 3; y++) for (const x of [9, 14]) placeBuilding(sim.world, 'wall', x, y, 1)
  const flight = sim.world.get(airfield, Producer)!
  flight.queue = ['drone']
  flight.progress = buildTicks('drone', sim.time.step)
  sim.advance(sim.time.step)
  expect(producer.queue).toEqual(['builder'])
  expect(Array.from(sim.world.query(Unit), ([, unit]) => unit.type)).toEqual(['drone'])
  producer.progress = buildTicks('builder', sim.time.step)
  sim.advance(sim.time.step)
  expect(producer.queue).toEqual(['builder'])
  expect([...sim.world.query(Unit)]).toHaveLength(1)
  sim.world.destroy(walls[0])
  sim.advance(sim.time.step)
  expect(producer.queue).toEqual([])
  expect([...sim.world.query(Unit)]).toHaveLength(2)
  for (const [entity, unit] of sim.world.query(Unit)) if (unit.type === 'builder') expect(sim.world.get(entity, Position)).toMatchObject({ x: 0.5, y: -0.5 })
})

test('после простоя и удаления соседнего производителя очередь снова выпускает юнита', () => {
  const sim = blankWorld()
  try {
    const idle = placeBuilding(sim.world, 'command', -12, 0, 1)
    const core = placeBuilding(sim.world, 'command', 0, 0, 1)
    const producer = sim.world.get(core, Producer)!
    for (let i = 1; i <= 2; i++) {
      sim.advance(sim.time.step)
      if (i === 2) sim.world.destroy(idle)
      producer.queue.push('builder')
      producer.progress = buildTicks('builder', sim.time.step)
      sim.advance(sim.time.step)
      expect(producer.queue).toBeEmpty()
      expect(sim.world.count(Unit)).toBe(i)
    }
  } finally { sim.destroy() }
})

test('отмена начатой машины возвращает переполнение на землю только один раз', () => {
  const sim = blankWorld()
  const factory = placeBuilding(sim.world, 'factory', 0, 0, 1)
  const inventory = sim.world.get(factory, Inventory)!
  inventory.items.metal = 6
  addCredits(sim, 1, 2000)
  sim.send(1, { type: 'produce', producer: factory, unit: 'buggy' })
  sim.advance(sim.time.step)
  expect(inventory.items.metal).toBe(0)
  inventory.items.metal = inventory.capacity - 2
  expect(cancelUnit(sim, 1, factory)).toBe(true)
  expect(cancelUnit(sim, 1, factory)).toBe(false)
  expect(inventory.items.metal).toBe(inventory.capacity)
  expect(Array.from(sim.world.query(Drop, Inventory), ([, , stock]) => stock.items.metal)).toEqual([4])
})
