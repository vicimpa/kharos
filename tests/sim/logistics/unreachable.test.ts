import { expect, test } from 'bun:test'
import type { Entity } from '@kharos/engine/ecs'
import { DEFAULT_CONFIG } from '@kharos/engine/terrain'
import { NONE, type Sim, createSim } from '@kharos/sim'
import { placeBuilding } from '@kharos/sim/base'
import { Beam, Drop, Hauler, Inventory, Repair, Site, Unreachable } from '@kharos/sim/components'
import { amountOf } from '@kharos/sim/economy'
import { unreachable } from '@kharos/sim/logistics'
import { spawnUnit } from '@kharos/sim/units'
import { throughJson } from '../../fixtures/throughJson'
import { TICK } from '../../fixtures/time'

/** Пустая ровная карта. */
const blank = () => createSim({ generator: { ...DEFAULT_CONFIG, blank: true }, size: 256 })

/** Кольцо стен вокруг прямоугольника (x, y, width, height) на расстоянии gap: внутрь технике не въехать. */
function ring(sim: Sim, x: number, y: number, width: number, height: number, gap: number) {
  for (let i = x - gap - 1; i <= x + width + gap; i++) {
    placeBuilding(sim.world, 'wall', i, y - gap - 1, 1)
    placeBuilding(sim.world, 'wall', i, y + height + gap, 1)
  }
  for (let j = y - gap; j < y + height + gap; j++) {
    placeBuilding(sim.world, 'wall', x - gap - 1, j, 1)
    placeBuilding(sim.world, 'wall', x + width + gap, j, 1)
  }
}

/** Грузовик с рудой металла в кузове, который везёт её на переработку to. */
function loaded(sim: Sim, x: number, y: number, to: Entity) {
  const truck = spawnUnit(sim, 'truck', 1, x, y)
  sim.world.get(truck, Inventory)!.items.metalOre = 20
  Object.assign(sim.world.get(truck, Hauler)!, { from: NONE, to, resource: 'metalOre', amount: 20, full: true })
  return truck
}

const run = (sim: Sim, seconds: number) => {
  for (let i = 0; i < seconds / TICK; i++) sim.advance(TICK)
}

test('к обнесённой стеной переработке не подъехать: грузовик бросает рейс, руда ложится на землю, завод отмечен', () => {
  const sim = blank()
  const smelter = placeBuilding(sim.world, 'smelter', 0, 0, 1)
  ring(sim, 0, 0, 3, 3, 2)
  const truck = loaded(sim, -20, 1, smelter)
  run(sim, 20)
  const hauler = sim.world.get(truck, Hauler)!
  expect(unreachable(sim, smelter)).toBe(true)
  expect(hauler.to).toBe(NONE)
  expect(hauler.trapped).toBe(false)
  expect(amountOf(sim.world.get(truck, Inventory)!, 'metalOre')).toBe(0)
  const drops = Array.from(sim.world.query(Drop, Inventory), ([, , inventory]) => amountOf(inventory, 'metalOre'))
  expect(drops).toEqual([20])
})

test('руда с недоступного завода едет на другой, куда подъехать можно', () => {
  const sim = blank()
  const walled = placeBuilding(sim.world, 'smelter', 0, 0, 1)
  ring(sim, 0, 0, 3, 3, 2)
  const open = placeBuilding(sim.world, 'smelter', -40, 0, 1)
  // Ближе к грузовику — обнесённый: на него руду и повезут первым делом.
  const truck = loaded(sim, -12, 1, walled)
  run(sim, 60)
  expect(unreachable(sim, walled)).toBe(true)
  expect(unreachable(sim, open)).toBe(false)
  expect(amountOf(sim.world.get(truck, Inventory)!, 'metalOre')).toBe(0)
  expect(amountOf(sim.world.get(open, Inventory)!, 'metalOre')).toBeGreaterThan(0)
  expect([...sim.world.query(Drop)].length).toBe(0)
})

test('запертый грузовик отмечается сам, а здание, к которому он ехал, — нет; груз остаётся в кузове', () => {
  const sim = blank()
  const smelter = placeBuilding(sim.world, 'smelter', 30, 0, 1)
  const truck = loaded(sim, 0, 0, smelter)
  ring(sim, 0, 0, 1, 1, 1)
  run(sim, 20)
  const hauler = sim.world.get(truck, Hauler)!
  expect(hauler.trapped).toBe(true)
  expect(sim.world.has(smelter, Unreachable)).toBe(false)
  expect(amountOf(sim.world.get(truck, Inventory)!, 'metalOre')).toBe(20)
})

/** Ближний карман у западной стены открыт с севера. С юга есть подъезд с той же длиной луча. */
function westPocket(sim: Sim) {
  for (let y = -24; y <= 2; y++) placeBuilding(sim.world, 'wall', -2, y, 1)
  placeBuilding(sim.world, 'wall', -1, 2, 1)
}

test('грузовик начинает разгрузку с доступной стороны, когда ближайший по прямой тайл требует объезда', () => {
  const sim = blank()
  const smelter = placeBuilding(sim.world, 'smelter', 0, 0, 1)
  westPocket(sim)
  const truck = loaded(sim, -6, 0, smelter)

  run(sim, 3)

  expect(amountOf(sim.world.get(truck, Inventory)!, 'metalOre')).toBeLessThan(20)
})

test('после загрузки грузовик выбирает новый подъезд, если прежний перегородили', () => {
  const sim = blank()
  const smelter = placeBuilding(sim.world, 'smelter', 0, 0, 1)
  const truck = loaded(sim, -6, 0, smelter)
  sim.world.set(truck, Beam, { radius: 1.25 })
  sim.advance(TICK)

  const restored = createSim(throughJson(sim.save()))
  westPocket(restored)
  run(restored, 4)

  expect(amountOf(restored.world.get(truck, Inventory)!, 'metalOre')).toBeLessThan(20)
})

test('строитель начинает разбор с доступной стороны здания за стеной', () => {
  const sim = blank()
  const smelter = placeBuilding(sim.world, 'smelter', 0, 0, 1)
  const builder = spawnUnit(sim, 'builder', 1, -6, 0)
  sim.world.set(builder, Repair, { radius: 2 })
  westPocket(sim)

  sim.send(1, { type: 'demolish', building: smelter, builders: [builder] })
  sim.advance(TICK)
  const progress = sim.world.get(smelter, Site)!.progress
  run(sim, 3)

  expect(sim.world.get(smelter, Site)?.progress ?? 0).toBeLessThan(progress)
})

test('новый приказ на разбор останавливает строителя, который уже достаёт до здания', () => {
  const sim = blank()
  const smelter = placeBuilding(sim.world, 'smelter', 0, 0, 1)
  const builder = spawnUnit(sim, 'builder', 1, -3, 0)
  sim.send(1, { type: 'move', units: [builder], x: -18, y: 0 })
  sim.advance(TICK)

  sim.send(1, { type: 'demolish', building: smelter, builders: [builder] })
  sim.advance(TICK)
  const progress = sim.world.get(smelter, Site)!.progress
  run(sim, 0.5)

  expect(sim.world.get(smelter, Site)?.progress ?? 0).toBeLessThan(progress)
})
