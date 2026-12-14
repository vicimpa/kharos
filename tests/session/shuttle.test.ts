import { DEFAULT_CONFIG } from '@kharos/engine/terrain'
import { createWireFrame } from '@kharos/session/wire'
import { createSim } from '@kharos/sim'
import { placeBuilding } from '@kharos/sim/base'
import { Trade, Transfer } from '@kharos/sim/components'
import { addCredits } from '@kharos/sim/economy'
import { expect, test } from 'bun:test'
import { join, run, testHost } from '../fixtures/match'

test('сроки рейсов постоянны в сети, реплика отсчитывает их и при повторном входе, противнику их не видно', () => {
  const sim = createSim({ size: 96, generator: { ...DEFAULT_CONFIG, blank: true }, fog: false, rules: { techTree: false } })
  try {
    addCredits(sim, 1, 2000)
    addCredits(sim, 2, 2000)
    const sale = placeBuilding(sim.world, 'spaceport', 0, 0, 1)
    const gift = placeBuilding(sim.world, 'spaceport', 5, 0, 1)
    sim.world.add(sale, Trade({ wanted: 5, total: 400, left: 400 }))
    sim.world.add(gift, Transfer({ to: 2, credits: 5, x: 20, y: 30, total: 200, left: 200 }))
    const host = testHost(sim, undefined, { players: { a: 1, b: 2 }, names: {} })
    const a = join(host, 'a'), b = join(host, 'b')
    const payload = () => {
      const frame = createWireFrame(sim.world, sim.time.tick)
      return [frame(sale, 1, [], false).parts.get(Trade.key), frame(gift, 1, [], false).parts.get(Transfer.key)]
    }
    const first = payload()
    expect(first.map(data => JSON.parse(data!).until)).toEqual([400, 200])
    run(host, [a, b], 2)
    expect(payload()).toEqual(first)
    const verify = ({ sim: replica }: typeof a) => {
      expect(replica.world.get(sale, Trade)?.left).toBe(400 - replica.time.tick)
      expect(replica.world.get(gift, Transfer)?.left).toBe(200 - replica.time.tick)
    }
    verify(a)
    expect(b.sim.world.has(sale, Trade)).toBe(false)
    expect(b.sim.world.has(gift, Transfer)).toBe(false)
    a.peer.leave()
    const again = join(host, 'a')
    run(host, [again, b], 1)
    verify(again)
    run(host, [again, b], 8)
    expect(again.sim.world.has(gift, Transfer)).toBe(false)
    expect(again.sim.world.get(sale, Trade)?.left).toBe(400 - again.sim.time.tick)
  } finally { sim.destroy() }
})
