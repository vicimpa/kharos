import { expect, test } from 'bun:test'
import { DEFAULT_CONFIG } from '@kharos/engine/terrain'
import { createSim } from '@kharos/sim'
import { Airlift, Boarding, Passenger, Position, Unit } from '@kharos/sim/components'
import { addCredits, armyOf } from '@kharos/sim/economy'
import { exitAlliance, offerAlliance } from '@kharos/sim/players'
import { spawnUnit } from '@kharos/sim/units'
import { TICK } from '../fixtures/time'
import { testHost, join } from '../fixtures/match'

test('пассажиры и маршрут видны своей стороне в полёте, после повторного входа и до расторжения союза', () => {
  const sim = createSim({ generator: { ...DEFAULT_CONFIG, blank: true }, size: 128 })
  try {
    const plane = spawnUnit(sim, 'airTransport', 1, 0, 0)
    const builder = spawnUnit(sim, 'builder', 1, -1, 0)
    const waiting = spawnUnit(sim, 'builder', 1, -6, 0)
    spawnUnit(sim, 'builder', 3, 0, 1)
    for (const player of [1, 2, 3]) addCredits(sim, player, 1000)
    offerAlliance(sim, 1, 2)
    offerAlliance(sim, 2, 1)
    const host = testHost(sim, undefined, { players: { a: 1, b: 2, c: 3 }, names: {} })
    let owner = join(host, 'a')
    const ally = join(host, 'b')
    const stranger = join(host, 'c')
    const step = () => {
      host.advance(TICK)
      for (const client of [owner, ally, stranger]) client.sim.advance(TICK)
    }
    const trip = { type: 'airlift' as const, plane, units: [builder, waiting], x: 30, y: 0 }
    ally.sim.send(trip)
    owner.peer.receive(JSON.stringify({ type: 'command', command: { ...trip, amount: '25' } }))
    step()
    expect(sim.world.has(plane, Airlift)).toBe(false)
    expect(stranger.sim.world.has(plane, Unit)).toBe(true)
    const used = armyOf(owner.sim, 1)
    owner.sim.send(trip)
    step()
    for (const client of [owner, ally]) {
      expect(client.sim.world.get(plane, Airlift)?.aboard).toEqual([builder])
      expect(client.sim.world.has(builder, Unit)).toBe(false)
      expect(client.sim.world.has(builder, Position)).toBe(false)
      expect(client.sim.world.get(builder, Passenger)?.unit.type).toBe('builder')
      expect(client.sim.world.get(waiting, Boarding)?.plane).toBe(plane)
      expect(armyOf(client.sim, 1)).toBe(used)
    }
    expect(stranger.sim.world.has(plane, Airlift)).toBe(false)
    expect(stranger.sim.world.has(waiting, Boarding)).toBe(false)
    expect(stranger.sim.world.has(builder, Passenger)).toBe(false)
    expect(stranger.sim.world.has(builder, Unit)).toBe(false)
    exitAlliance(sim, 2)
    step()
    expect(ally.sim.world.has(plane, Airlift)).toBe(false)
    expect(ally.sim.world.has(builder, Passenger)).toBe(false)
    owner.peer.leave()
    owner = join(host, owner.id)
    owner.sim.advance(0)
    expect(owner.sim.world.get(builder, Passenger)?.unit.type).toBe('builder')
    expect(owner.sim.world.get(plane, Airlift)?.waiting).toEqual([waiting])
    for (let t = 0; t < 300 && sim.world.has(plane, Airlift); t++) step()
    expect(owner.sim.world.has(builder, Passenger)).toBe(false)
    expect(owner.sim.world.get(builder, Position)!.x).toBeGreaterThan(26)
    expect(owner.sim.world.get(builder, Unit)?.type).toBe('builder')
    expect(stranger.sim.world.has(builder, Unit)).toBe(false)
  } finally { sim.destroy() }
})
