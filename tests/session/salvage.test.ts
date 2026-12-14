import { expect, test } from 'bun:test'
import { DEFAULT_CONFIG } from '@kharos/engine/terrain'
import { createSim } from '@kharos/sim'
import { placeBuilding } from '@kharos/sim/base'
import { Drop, Hauler, Inventory, Unit } from '@kharos/sim/components'
import { addCredits } from '@kharos/sim/economy'
import { dropItems, salvagePlan } from '@kharos/sim/logistics'
import { spawnUnit } from '@kharos/sim/units'
import { join, run, testHost } from '../fixtures/match'

test('хост проверяет видимость района и формат приказа, противнику виден груз на земле, но не задание машины', () => {
  const sim = createSim({ size: 96, fog: true, generator: { ...DEFAULT_CONFIG, blank: true } })
  try {
    const { world } = sim
    for (const player of [1, 2]) addCredits(sim, player, 1000)
    placeBuilding(world, 'metalYard', -18, 0, 1)
    const truck = spawnUnit(sim, 'truck', 1, -14, 0)
    spawnUnit(sim, 'drone', 2, -13, 1)
    spawnUnit(sim, 'drone', 2, 20, 1)
    const pile = dropItems(sim, 20, 0, { metal: 5 })!
    const host = testHost(sim, undefined, { players: { a: 1, b: 2 }, names: {} })
    const a = join(host, 'a')
    const b = join(host, 'b')
    const step = () => run(host, [a, b], 0.5)
    step()
    expect(a.sim.world.has(pile, Drop)).toBe(false)
    expect(b.sim.world.get(pile, Inventory)?.items.metal).toBe(5)
    const order = { type: 'salvage' as const, units: [truck], x: 20, y: 0 }
    a.sim.send(order)
    b.sim.send(order)
    step()
    expect(world.get(truck, Hauler)?.salvage).toBeUndefined()
    spawnUnit(sim, 'drone', 1, 20, 0)
    step()
    expect(salvagePlan(a.sim, 1, [truck], 20, 0).piles).toEqual([pile])
    for (const extra of [{ x: 20.25 }, { y: null }, { drop: pile }, { units: [truck, null] }]) {
      a.peer.receive(JSON.stringify({ type: 'command', command: { ...order, ...extra } }))
    }
    step()
    expect(world.get(truck, Hauler)?.salvage).toBeUndefined()
    a.sim.send(order)
    step()
    expect(a.sim.world.get(truck, Hauler)?.salvage).toEqual({ x: 20, y: 0 })
    expect(b.sim.world.has(truck, Unit)).toBe(true)
    expect(b.sim.world.has(truck, Hauler)).toBe(false)
  } finally { sim.destroy() }
})
