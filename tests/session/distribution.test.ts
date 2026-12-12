import { expect, test } from 'bun:test'
import { DEFAULT_CONFIG } from '@kharos/engine/terrain'
import { createSim } from '@kharos/sim'
import { placeBuilding } from '@kharos/sim/base'
import { Collection, SupplyLine } from '@kharos/sim/components'
import { addCredits } from '@kharos/sim/economy'
import { exitAlliance, offerAlliance } from '@kharos/sim/players'
import { testHost, join } from '../fixtures/match'
import { TICK } from '../fixtures/time'

test('хост принимает только свои назначения, союз видит адреса до выхода, повторный вход сохраняет их', () => {
  const sim = createSim({ generator: { ...DEFAULT_CONFIG, blank: true }, size: 128, fog: false })
  try {
    const mine = placeBuilding(sim.world, 'mine', 0, 0, 1)
    const from = placeBuilding(sim.world, 'requestStation', 8, 0, 1)
    const to = placeBuilding(sim.world, 'requestStation', 20, 0, 1)
    for (const player of [1, 2, 3]) addCredits(sim, player, 1000)
    offerAlliance(sim, 1, 2)
    offerAlliance(sim, 2, 1)
    const host = testHost(sim, undefined, { players: { a: 1, b: 2, c: 3 }, names: {} })
    const owner = join(host, 'a')
    const ally = join(host, 'b')
    const stranger = join(host, 'c')
    const step = () => {
      host.advance(TICK)
      for (const client of [owner, ally, stranger]) client.sim.advance(TICK)
    }
    const link = { type: 'linkSupply', from, to, resource: 'metalOre', keep: 10, target: 60 } as const
    ally.sim.send(link)
    stranger.sim.send({ type: 'collect', mines: [mine], station: from })
    for (const extra of [{ trucks: 'x' }, { resource: 'invalid' }, { keep: -1 }, { extra: 'unexpected' }]) {
      owner.peer.receive(JSON.stringify({ type: 'command', command: { ...link, ...extra } }))
    }
    step()
    expect(sim.world.has(mine, Collection)).toBe(false)
    expect(sim.world.has(from, SupplyLine)).toBe(false)
    owner.sim.send({ type: 'collect', mines: [mine], station: from })
    owner.sim.send(link)
    step()
    for (const game of [sim, owner.sim, ally.sim]) {
      expect(game.world.get(mine, Collection)?.station).toBe(from)
      expect(game.world.get(from, SupplyLine)).toMatchObject({ to, keep: 10, target: 60 })
    }
    expect(stranger.sim.world.has(mine, Collection)).toBe(false)
    expect(stranger.sim.world.has(from, SupplyLine)).toBe(false)
    exitAlliance(sim, 2)
    step()
    expect(ally.sim.world.has(mine, Collection)).toBe(false)
    expect(ally.sim.world.has(from, SupplyLine)).toBe(false)
    owner.peer.leave()
    const again = join(host, owner.id)
    again.sim.advance(0)
    expect(again.sim.world.get(mine, Collection)?.station).toBe(from)
    expect(again.sim.world.get(from, SupplyLine)?.to).toBe(to)
    again.sim.send({ type: 'linkSupply', from, to: -1 })
    again.sim.send({ type: 'collect', mines: [mine], station: -1 })
    host.advance(TICK)
    again.sim.advance(TICK)
    expect(again.sim.world.has(mine, Collection)).toBe(false)
    expect(again.sim.world.has(from, SupplyLine)).toBe(false)
  } finally { sim.destroy() }
})
