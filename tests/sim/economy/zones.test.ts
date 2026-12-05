import { expect, test } from 'bun:test'
import { DEFAULT_CONFIG } from '@kharos/engine/terrain'
import { type Sim, createSim } from '@kharos/sim'
import { placeBuilding } from '@kharos/sim/base'
import { addCredits, zonesOf } from '@kharos/sim/economy'
import { throughJson } from '../../fixtures/throughJson'
import { rock } from '../../fixtures/terrain'

const options = { generator: DEFAULT_CONFIG, size: 1024, rules: { techTree: false } }

test('шахта рядом с главным зданием — отдельная сеть, пока их не соединит труба', () => {
  const sim = createSim(options)
  const { x, y } = rock(sim.land, 16, 4)
  placeBuilding(sim.world, 'command', x, y, 1)
  placeBuilding(sim.world, 'mine', x + 10, y, 1)
  expect(zonesOf(sim, 1).length).toBe(2)
  for (let tx = x + 3; tx < x + 10; tx++) placeBuilding(sim.world, 'pipe', tx, y, 1)
  expect(zonesOf(sim, 1).length).toBe(1)
  expect(zonesOf(sim, 1)[0].buildings.length).toBe(2 + 7)
})

test('сеть с главным зданием — первая; стена в сеть не входит', () => {
  const sim = createSim(options)
  const { x, y } = rock(sim.land, 24, 4)
  placeBuilding(sim.world, 'generator', x + 20, y, 1)
  const core = placeBuilding(sim.world, 'command', x, y, 1)
  const wall = placeBuilding(sim.world, 'wall', x + 3, y, 1)
  expect(zonesOf(sim, 1)[0].buildings[0]).toBe(core)
  expect(zonesOf(sim, 1).some((zone) => zone.buildings.includes(wall))).toBe(false)
})

/** Сохранение через JSON, как на сервере. */
const reload = (sim: Sim) => createSim(throughJson(sim.save()))

test('после загрузки сохранения сети те же, и разрыв трубы снова их делит', () => {
  const sim = createSim(options)
  const { x, y } = rock(sim.land, 34, 4)
  placeBuilding(sim.world, 'command', x, y, 1)
  const generator = placeBuilding(sim.world, 'generator', x + 30, y, 1)
  expect(zonesOf(sim, 1).length).toBe(2)
  for (let tx = x + 3; tx < x + 30; tx++) placeBuilding(sim.world, 'pipe', tx, y, 1)
  expect(zonesOf(sim, 1).length).toBe(1)
  const loaded = reload(sim)
  expect(zonesOf(loaded, 1).length).toBe(1)
  expect(zonesOf(loaded, 1)[0].buildings).toContain(generator)
  loaded.world.destroy(loaded.occupancy.at(x + 20, y)!)
  loaded.advance(1 / 20)
  expect(zonesOf(loaded, 1).length).toBe(2)
})

test('стройка с подведённой трубой входит в сеть: ей сеть везёт материалы', () => {
  const sim = createSim(options)
  const { x, y } = rock(sim.land, 16, 4)
  placeBuilding(sim.world, 'command', x, y, 1)
  placeBuilding(sim.world, 'pipe', x + 3, y, 1)
  addCredits(sim, 1, 1000)
  sim.send(1, { type: 'build', building: 'factory', x: x + 4, y, builders: [] })
  sim.advance(1 / 20)
  const [zone] = zonesOf(sim, 1)
  expect(zone.sites.length).toBe(1)
})
