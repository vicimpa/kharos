import { expect, test } from 'bun:test'
import { DEFAULT_CONFIG } from '@kharos/engine/terrain'
import { createSim } from '@kharos/sim'
import { placeBuilding } from '@kharos/sim/base'
import { Beam, Hauler, Inventory, Orders, Position } from '@kharos/sim/components'
import { amountOf, put } from '@kharos/sim/economy'
import { setOwner } from '@kharos/sim/editor'
import { flowsOf } from '@kharos/sim/logistics'
import { apply } from '@kharos/sim/orders'
import { spawnUnit } from '@kharos/sim/units'
import { throughJson } from '../../fixtures/throughJson'
import { rock } from '../../fixtures/terrain'
import { ticks } from '../../fixtures/time'

const options = { generator: DEFAULT_CONFIG, size: 1024, rules: { techTree: false } }

/** Два склада металла поодаль, без труб, и два грузовика между ними. */
function setup() {
  const sim = createSim(options)
  const { x, y } = rock(sim.land, 30, 10)
  const from = placeBuilding(sim.world, 'metalYard', x, y + 3, 1)
  const to = placeBuilding(sim.world, 'metalYard', x + 18, y + 3, 1)
  put(sim.world.get(from, Inventory)!, 'metal', 100)
  const trucks = [spawnUnit(sim, 'truck', 1, x + 10, y + 1), spawnUnit(sim, 'truck', 1, x + 10, y + 8)]
  return { sim, from, to, trucks }
}

test('ручной приказ: грузовики перевозят заданное рейсами — в любой склад, где груз помещается, — и снова свободны', () => {
  const { sim, from, to, trucks } = setup()
  // Склад склада не заказывает: металл между ними возят только по приказу.
  expect(apply(sim, 1, { type: 'carry', units: trucks, from, to, resource: 'metal', amount: 60 })).toBe(true)
  ticks(sim, 2)
  // Что везут, видят заявки: того же не повезёт другой.
  expect(flowsOf(sim).incoming.get(to)?.metal).toBeGreaterThan(0)
  ticks(sim, 3000)
  expect(amountOf(sim.world.get(to, Inventory)!, 'metal')).toBeCloseTo(60, 3)
  expect(amountOf(sim.world.get(from, Inventory)!, 'metal')).toBeCloseTo(40, 3)
  for (const truck of trucks) {
    expect(sim.world.get(truck, Hauler)!.order).toBeNull()
    expect(amountOf(sim.world.get(truck, Inventory)!, 'metal')).toBeCloseTo(0, 3)
  }
})

test('приказ кончается, когда источник опустел; переживает сохранение; негодный не принимается', () => {
  const { sim, from, to, trucks } = setup()
  sim.world.get(from, Inventory)!.items.metal = 15
  expect(apply(sim, 1, { type: 'carry', units: [trucks[0]], from, to, resource: 'metal', amount: 500 })).toBe(true)
  ticks(sim, 5)
  const copy = createSim(throughJson(sim.save()))
  expect(copy.world.get(trucks[0], Hauler)!.order).toEqual(sim.world.get(trucks[0], Hauler)!.order)
  ticks(sim, 3000)
  expect(amountOf(sim.world.get(to, Inventory)!, 'metal')).toBeCloseTo(15, 3)
  expect(sim.world.get(trucks[0], Hauler)!.order).toBeNull()
  // Чужим не приказать, в себя не перевезти, груз, которому некуда, — тоже.
  expect(apply(sim, 2, { type: 'carry', units: trucks, from, to, resource: 'metal', amount: 5 })).toBe(false)
  expect(apply(sim, 1, { type: 'carry', units: trucks, from, to: from, resource: 'metal', amount: 5 })).toBe(false)
  expect(apply(sim, 1, { type: 'carry', units: trucks, from: to, to: from, resource: 'metalOre', amount: 5 })).toBe(false)
})

test('приказ из кузова: грузовик выгружает то, что везёт, туда, куда сказали', () => {
  const { sim, to, trucks } = setup()
  put(sim.world.get(trucks[0], Inventory)!, 'metal', 12)
  expect(apply(sim, 1, { type: 'carry', units: [trucks[0]], from: -1, to, resource: 'metal', amount: 12 })).toBe(true)
  ticks(sim, 2000)
  expect(amountOf(sim.world.get(to, Inventory)!, 'metal')).toBeCloseTo(12, 3)
  expect(sim.world.get(trucks[0], Hauler)!.order).toBeNull()
})

test('после загрузки приказ движения в очереди ждёт окончания ручной перевозки', () => {
  const { sim, from, to, trucks: [truck] } = setup()
  const { x, y } = sim.world.get(from, Position)!
  sim.send(1, { type: 'carry', units: [truck], from, to, resource: 'metal', amount: 35 })
  sim.send(1, { type: 'move', units: [truck], x: x + 5, y: y + 5, queue: true })
  ticks(sim, 2)
  const copy = createSim(throughJson(sim.save()))
  ticks(copy, 3000)
  expect(amountOf(copy.world.get(to, Inventory)!, 'metal')).toBeCloseTo(35)
  expect(copy.world.get(truck, Orders)!.list).toBeEmpty()
  const at = copy.world.get(truck, Position)!
  expect(Math.hypot(at.x - x - 5, at.y - y - 5)).toBeLessThan(2)
})

test('после смены владельца склада ручной рейс прекращает забирать и отдавать ему груз', () => {
  for (const changed of ['from', 'to'] as const) {
    const { sim, from, to, trucks: [truck] } = setup()
    expect(apply(sim, 1, { type: 'carry', units: [truck], from, to, resource: 'metal', amount: 12 })).toBe(true)
    setOwner(sim, changed === 'from' ? from : to, 2)
    ticks(sim, 2000)
    expect(amountOf(sim.world.get(from, Inventory)!, 'metal')).toBeCloseTo(100)
    expect(amountOf(sim.world.get(to, Inventory)!, 'metal')).toBe(0)
    expect(sim.world.get(truck, Hauler)!.order).toBeNull()
  }
})

test('при перевозке части кузова склад резервирует заказанное количество', () => {
  const { sim, to, trucks: [truck] } = setup()
  put(sim.world.get(truck, Inventory)!, 'metal', 15)
  expect(apply(sim, 1, { type: 'carry', units: [truck], from: -1, to, resource: 'metal', amount: 4 })).toBe(true)
  expect(flowsOf(sim).incoming.get(to)?.metal).toBe(4)
})

test('при одновременной разгрузке двух кузовов склад принимает только свободный остаток', () => {
  const { sim, to, trucks } = setup()
  try {
    sim.world.add(to, Beam({ radius: 40, give: false, take: true, rate: 20 }))
    const stock = sim.world.get(to, Inventory)!
    stock.limits = { metal: 0.25 }
    for (const truck of trucks) put(sim.world.get(truck, Inventory)!, 'metal', 4)
    expect(apply(sim, 1, { type: 'carry', units: trucks, from: -1, to, resource: 'metal', amount: 8 })).toBe(true)
    ticks(sim, 1)
    expect(amountOf(stock, 'metal')).toBe(0.25)
    expect(trucks.map(truck => amountOf(sim.world.get(truck, Inventory)!, 'metal')).sort()).toEqual([3.75, 4])
  } finally {
    sim.destroy()
  }
})

test('ручная разгрузка подъезжает на длину луча, который может принять груз', () => {
  const { sim, to, trucks: [truck] } = setup()
  sim.world.add(to, Beam({ radius: 40, give: true, take: false }))
  put(sim.world.get(truck, Inventory)!, 'metal', 4)
  sim.send(1, { type: 'carry', units: [truck], from: -1, to, resource: 'metal', amount: 4 })
  ticks(sim, 2)

  expect(sim.world.get(truck, Hauler)?.order).not.toBeNull()
  ticks(sim, 400)
  expect(amountOf(sim.world.get(to, Inventory)!, 'metal')).toBeCloseTo(4)
})

test('после потери цели грузовик не возвращает груз бывшему складу, который сменил владельца', () => {
  const sim = createSim({ ...options, generator: { ...DEFAULT_CONFIG, blank: true }, size: 128 })
  placeBuilding(sim.world, 'command', 0, 0, 1)
  const truck = spawnUnit(sim, 'truck', 1, 6, 3)
  const source = placeBuilding(sim.world, 'ammoBunker', 5, 0, 1)
  const target = placeBuilding(sim.world, 'turret', 18, 0, 1)
  const stock = sim.world.get(source, Inventory)!
  put(stock, 'ammo', 10)
  for (let tick = 0; tick < 300 && !sim.world.get(truck, Hauler)?.full; tick++) ticks(sim, 1)
  expect(amountOf(sim.world.get(truck, Inventory)!, 'ammo')).toBe(10)
  setOwner(sim, source, 2)
  sim.world.destroy(target)
  ticks(sim, 250)
  expect(amountOf(stock, 'ammo')).toBe(0)
  sim.destroy()
})
