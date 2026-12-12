import { expect, test } from 'bun:test'
import { placeBuilding } from '@kharos/sim/base'
import { Hauler, Inventory, Producer, Unit } from '@kharos/sim/components'
import { addCredits, amountOf, grantResearch, topicsBefore } from '@kharos/sim/economy'
import { UNITS } from '@kharos/sim/units'
import { seconds } from '../../fixtures/time'
import { blankWorld } from '../../fixtures/world'

for (const [factory, type, topic, capacity] of [
  ['factory', 'heavyTruck', 'vehicles', 75],
  ['airfield', 'airTransport', 'airTransport', 60],
] as const) {
  test(`${type} доступен только после исследования и выпускается с собственным кузовом`, () => {
    const sim = blankWorld()
    try {
      sim.rules.techTree = true
      const { world } = sim
      addCredits(sim, 1, 2000)
      placeBuilding(world, 'command', -6, 0, 1)
      placeBuilding(world, 'generator', -3, 0, 1)
      const producer = placeBuilding(world, factory, 0, 0, 1)
      const stock = world.get(producer, Inventory)!
      stock.items = { ...UNITS[type].materials }
      const order = () => {
        sim.send(1, { type: 'produce', producer, unit: type })
        sim.advance(sim.time.step)
      }
      grantResearch(sim, 1, [...topicsBefore(topic)])
      order()
      expect(world.get(producer, Producer)!.queue).toEqual([])
      grantResearch(sim, 1, [topic])
      order()
      expect(world.get(producer, Producer)!.queue).toEqual([type])
      seconds(sim, UNITS[type].buildTime + 2)
      expect(amountOf(stock, 'metal')).toBe(0)
      expect(world.get(producer, Producer)!.queue).toEqual([])
      const units = [...world.query(Unit, Inventory, Hauler)]
      expect(units).toHaveLength(1)
      expect(units[0][1].type).toBe(type)
      expect(units[0][2].capacity).toBe(capacity)
    } finally { sim.destroy() }
  })
}
