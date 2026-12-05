import { DEFAULT_CONFIG } from '@kharos/engine/terrain'
import { expect, test } from 'bun:test'
import type { Entity } from '@kharos/engine/ecs'
import { createSim } from '@kharos/sim'
import { Building, Hauler, Owner, Unit } from '@kharos/sim/components'
import { powerStates, stockOf, zonesOf } from '@kharos/sim/economy'
import { spawnSandbox } from '@kharos/sim/scenarios'
import { DEPOSIT_KINDS } from '@kharos/sim/terrain'
import { seconds } from '../fixtures/time'

const options = { generator: DEFAULT_CONFIG, size: 1024 }

test('тестовая карта: готовая база с энергией, добытое по трубам идёт в хранилища', () => {
  const sim = createSim(options)
  expect(spawnSandbox(sim, 1)).toBeDefined()
  const types: string[] = []
  for (const [, building] of sim.world.query(Building, Owner)) types.push(building.type)
  for (const type of ['mine', 'command', 'metalYard', 'spaceport', 'factory', 'barracks', 'generator', 'matter'] as const) expect(types).toContain(type)
  // Всё стоит в одной зоне, и энергии хватает всем.
  expect(zonesOf(sim, 1).length).toBeGreaterThan(0)
  expect([...powerStates(sim).values()].every((state) => state !== 'starved')).toBe(true)

  const units: Entity[] = []
  for (const [entity] of sim.world.query(Unit, Owner)) units.push(entity)
  const trucks = units.filter((entity) => sim.world.has(entity, Hauler))
  expect(trucks.length).toBe(4)
  // Шахта в сети базы: грузовик к ней не привязан, руду несут трубы.
  expect(trucks.filter((entity) => sim.world.get(entity, Hauler)!.mine >= 0).length).toBe(0)
  expect(units.length).toBeGreaterThan(trucks.length + 5)

  // Шахта работает: руда идёт через переработку, и металла в хранилищах становится больше.
  const before = stockOf(sim, 1).items.metal ?? 0
  seconds(sim, 120)
  expect(stockOf(sim, 1).items.metal ?? 0).toBeGreaterThan(before + DEPOSIT_KINDS.metal.rate * 60)
})
