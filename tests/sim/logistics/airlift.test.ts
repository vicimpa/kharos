import { DEFAULT_CONFIG } from '@kharos/engine/terrain'
import { createSim } from '@kharos/sim'
import { placeBuilding } from '@kharos/sim/base'
import { Airlift, Boarding, Hauler, Health, Inventory, Magazine, Passenger, Position, Unit } from '@kharos/sim/components'
import { armyOf } from '@kharos/sim/economy'
import { airCargoAt, airliftPlan, dropAt, flowsOf } from '@kharos/sim/logistics'
import { apply } from '@kharos/sim/orders'
import { addDeposit } from '@kharos/sim/terrain'
import { spawnUnit } from '@kharos/sim/units'
import { expect, test } from 'bun:test'
import { seconds, TICK, until } from '../../fixtures/time'
import { throughJson } from '../../fixtures/throughJson'

function base() {
  const sim = createSim({ size: 128, generator: { ...DEFAULT_CONFIG, blank: true }, fog: false, rules: { techTree: false } })
  const plane = spawnUnit(sim, 'airTransport', 1, 0, 0)
  const builder = spawnUnit(sim, 'builder', 1, -1, 0)
  const order = { type: 'airlift' as const, plane, units: [builder], x: 30, y: 0 }
  return { sim, plane, builder, order }
}

test('борт забирает двух строителей и сорок металла, после загрузки высаживает их на разных тайлах', () => {
  const { sim, plane, builder, order } = base()
  try {
    const { world } = sim
    const second = spawnUnit(sim, 'builder', 1, 1, 0)
    const from = placeBuilding(world, 'metalYard', -8, 2, 1)
    world.get(from, Inventory)!.items.metal = 50
    const units = [builder, second, plane, second]
    expect(airliftPlan(sim, plane, units)).toMatchObject({ trips: 1, seats: 6, free: 4, cargo: 40, units: [builder, second] })
    const trip = { ...order, units, from, resource: 'metal' as const, amount: 40 }
    expect(apply(sim, 1, { ...trip, amount: 41 })).toBe(false)
    const used = armyOf(sim, 1)
    sim.send(1, trip)
    sim.advance(TICK)
    expect(world.get(plane, Airlift)?.aboard).toEqual([builder, second])
    expect(world.has(builder, Unit)).toBe(false)
    expect(world.has(builder, Position)).toBe(false)
    expect(armyOf(sim, 1)).toBe(used)
    expect(flowsOf(sim).outgoing.get(from)?.metal).toBe(40)
    until(sim, () => world.get(plane, Airlift)?.phase === 'fly', 10)
    expect(world.get(from, Inventory)!.items.metal).toBeCloseTo(10)
    expect(world.get(plane, Inventory)!.items.metal).toBeCloseTo(40)
    const copy = createSim(throughJson(sim.save()))
    try {
      for (const game of [sim, copy]) {
        until(game, () => !game.world.has(plane, Airlift), 15)
        expect(game.world.get(builder, Unit)?.type).toBe('builder')
        expect(game.world.get(second, Unit)?.type).toBe('builder')
        expect(game.world.get(builder, Position)).not.toEqual(game.world.get(second, Position))
        expect(game.world.get(builder, Position)!.x).toBeGreaterThan(26)
        expect(game.world.get(dropAt(game, 30, 0)!, Inventory)?.items.metal).toBeCloseTo(40)
        expect(armyOf(game, 1)).toBe(used)
      }
    } finally { copy.destroy() }
  } finally { sim.destroy() }
})

test('переправа не стартует пустой, повторяет рейсы и ждёт новые группы', () => {
  const { sim, plane, builder, order } = base()
  try {
    sim.send(1, { ...order, repeat: true, units: [] })
    seconds(sim, 3)
    expect(sim.world.get(plane, Position)!.x).toBeCloseTo(0.5)
    const units = [builder]
    for (let n = 0; n < 6; n++) units.push(spawnUnit(sim, 'builder', 1, -3 - n, 2))
    expect(airliftPlan(sim, plane, units).trips).toBe(2)
    sim.send(1, { type: 'embark', plane, units })
    until(sim, () => units.every(id => (sim.world.get(id, Position)?.x ?? 0) > 26), 60)
    seconds(sim, 2)
    expect(sim.world.get(plane, Position)!.x).toBeGreaterThan(28)
    const more = spawnUnit(sim, 'builder', 1, 1, 1)
    sim.send(1, { type: 'embark', plane, units: [more] })
    until(sim, () => (sim.world.get(more, Position)?.x ?? 0) > 26, 30)
    sim.send(1, { type: 'stopAirlift', plane })
    sim.advance(TICK)
    expect(sim.world.has(plane, Airlift)).toBe(false)
  } finally { sim.destroy() }
})

test('борт теряет пассажиров при гибели, очередь освобождается, чужой приказ и двойная посадка отклоняются', () => {
  const { sim, plane, builder, order } = base()
  try {
    const other = spawnUnit(sim, 'airTransport', 1, 0, 3)
    const forbidden = [spawnUnit(sim, 'mcv', 1, 2, 1), spawnUnit(sim, 'builder', 2, 2, 2), spawnUnit(sim, 'truck', 1, 3, 3)]
    sim.world.get(forbidden[2], Inventory)!.items.metal = 1
    expect(apply(sim, 2, order)).toBe(false)
    expect(apply(sim, 1, { ...order, units: forbidden })).toBe(false)
    const waiting = spawnUnit(sim, 'builder', 1, -20, 0)
    expect(apply(sim, 1, { ...order, units: [builder, waiting] })).toBe(true)
    expect(apply(sim, 1, { ...order, plane: other })).toBe(false)
    sim.advance(TICK)
    expect(sim.world.has(builder, Passenger)).toBe(true)
    expect(sim.world.has(waiting, Boarding)).toBe(true)
    sim.world.destroy(plane)
    expect(sim.world.alive(builder)).toBe(false)
    expect(sim.world.has(waiting, Unit)).toBe(true)
    expect(sim.world.has(waiting, Boarding)).toBe(false)
  } finally { sim.destroy() }
})

test('на закрытой площадке борт ждёт, отмена возвращает пассажира домой со здоровьем и очередью', () => {
  const { sim, plane, order } = base()
  try {
    const unit = spawnUnit(sim, 'infantry', 1, 0, 1)
    for (let x = 27; x <= 33; x++) for (let y = -3; y <= 3; y++) placeBuilding(sim.world, 'wall', x, y, 1)
    sim.world.get(unit, Health)!.value = 0.6
    sim.world.get(unit, Magazine)!.ammo = 2
    sim.send(1, { ...order, units: [unit] })
    sim.send(1, { type: 'move', units: [unit], x: -9, y: 0, queue: true })
    until(sim, () => sim.world.get(plane, Airlift)?.phase === 'blocked', 20)
    expect(sim.world.get(unit, Passenger)?.health.value).toBeCloseTo(0.6)
    sim.send(1, { type: 'stopAirlift', plane })
    until(sim, () => !sim.world.has(plane, Airlift), 20)
    expect(sim.world.get(unit, Magazine)!.ammo).toBe(2)
    expect(sim.world.get(unit, Health)!.value).toBeCloseTo(0.6)
    until(sim, () => sim.world.get(unit, Position)!.x < -7, 10)
  } finally { sim.destroy() }
})

test('остановка до посадки сразу освобождает очередь и резерв, повторное назначение проходит', () => {
  const { sim, plane, order } = base()
  try {
    const yard = placeBuilding(sim.world, 'metalYard', 7, 0, 1)
    sim.world.get(yard, Inventory)!.items.metal = 25
    const units = [spawnUnit(sim, 'builder', 1, -6, 0), spawnUnit(sim, 'builder', 1, -9, 0)]
    const trip = { ...order, units, from: yard, resource: 'metal' as const, amount: 25 }
    expect(apply(sim, 1, trip)).toBe(true)
    sim.advance(TICK)
    expect(flowsOf(sim).outgoing.get(yard)?.metal).toBe(25)
    expect(apply(sim, 1, { type: 'stop', units: [plane] })).toBe(true)
    expect(sim.world.count(Boarding)).toBe(0)
    expect(sim.world.has(plane, Airlift)).toBe(false)
    expect(flowsOf(sim).outgoing.get(yard)).toBeUndefined()
    expect(apply(sim, 1, trip)).toBe(true)
    expect(apply(sim, 1, { type: 'stopAirlift', plane })).toBe(true)
    expect(sim.world.count(Boarding)).toBe(0)
  } finally { sim.destroy() }
})

test('недоступный пассажир не задерживает переправу навсегда', () => {
  const { sim, builder, plane, order } = base()
  try {
    const stuck = spawnUnit(sim, 'builder', 1, -8, 0)
    for (let x = -9; x <= -7; x++) for (let y = -1; y <= 1; y++) {
      if (x !== -8 || y !== 0) placeBuilding(sim.world, 'wall', x, y, 1)
    }
    sim.send(1, { ...order, units: [stuck, builder] })
    sim.advance(TICK)
    expect(sim.world.get(plane, Airlift)?.aboard).toEqual([builder])
    until(sim, () => !sim.world.has(plane, Airlift), 50)
    expect(sim.world.get(builder, Position)!.x).toBeGreaterThan(26)
    expect(sim.world.has(stuck, Boarding)).toBe(false)
    expect(sim.world.get(stuck, Position)!.x).toBeLessThan(-6)
  } finally { sim.destroy() }
})

test('два борта работают в одном тике и не высаживают пассажиров друг на друга', () => {
  const { sim, builder, plane, order } = base()
  try {
    const other = spawnUnit(sim, 'airTransport', 1, 0, 4)
    const second = spawnUnit(sim, 'builder', 1, -1, 4)
    for (const x of [Infinity, NaN, 1.1, 999]) {
      expect(apply(sim, 1, { ...order, x })).toBe(false)
      expect(apply(sim, 1, { ...order, y: x })).toBe(false)
    }
    expect(apply(sim, 1, order)).toBe(true)
    expect(apply(sim, 1, { ...order, plane: other, units: [second] })).toBe(true)
    sim.advance(TICK)
    expect(sim.world.get(plane, Airlift)?.aboard).toEqual([builder])
    expect(sim.world.get(other, Airlift)?.aboard).toEqual([second])
    until(sim, () => !sim.world.count(Airlift), 20)
    expect(sim.world.get(builder, Position)).not.toEqual(sim.world.get(second, Position))
    for (const id of [builder, second]) expect(sim.world.get(id, Position)!.x).toBeGreaterThan(26)
  } finally { sim.destroy() }
})

test('вывоз из шахты работает по назначению, на переправе борт и пассажир недоступны для вывоза', () => {
  const { sim, plane, order } = base()
  try {
    const { world } = sim
    addDeposit(sim, { kind: 'metal', x: -8, y: 0, reserve: 1000 })
    const mine = placeBuilding(world, 'mine', -8, 0, 1)
    const station = placeBuilding(world, 'requestStation', 10, 0, 1)
    world.get(mine, Inventory)!.items.metalOre = 30
    const truck = spawnUnit(sim, 'truck', 1, -6, -6)
    const haul = { type: 'haul' as const, units: [plane, truck], mine }
    expect(apply(sim, 1, { type: 'collect', station, mines: [mine] })).toBe(true)
    expect(apply(sim, 1, { ...order, units: [truck] })).toBe(true)
    expect(apply(sim, 1, haul)).toBe(false)
    seconds(sim, 1)
    expect(flowsOf(sim).incoming.has(station)).toBe(false)
    expect(apply(sim, 1, { type: 'stopAirlift', plane })).toBe(true)
    expect(apply(sim, 1, { ...haul, units: [plane] })).toBe(true)
    until(sim, () => !!flowsOf(sim).incoming.get(station)?.metalOre, 5)
    expect(world.get(plane, Hauler)).toMatchObject({ from: mine, to: station })
    until(sim, () => !!world.get(station, Inventory)?.items.metalOre, 25)
  } finally { sim.destroy() }
})

test('один грузовой рейс учитывает обещания второму борту и забирает 60 единиц', () => {
  const { sim, plane, order } = base()
  try {
    const { world } = sim
    const other = spawnUnit(sim, 'airTransport', 1, 0, 4)
    const from = placeBuilding(world, 'metalYard', 6, 0, 1)
    world.get(from, Inventory)!.items.metal = 75
    const flight = { ...order, units: [], resource: 'metal' as const, from, amount: 60 }
    expect(apply(sim, 1, flight)).toBe(true)
    expect(airCargoAt(sim, other, from, 'metal')).toBe(15)
    expect(apply(sim, 1, { ...flight, plane: other, amount: 16 })).toBe(false)
    until(sim, () => !world.has(plane, Airlift), 25)
    expect(world.get(dropAt(sim, 30, 0)!, Inventory)?.items.metal).toBeCloseTo(60)
    expect(world.get(from, Inventory)?.items.metal).toBeCloseTo(15)
  } finally { sim.destroy() }
})

test('заранее загруженный самолёт увозит груз первым, затем возвращается за большой машиной', () => {
  const { sim, plane, order } = base()
  try {
    const { world } = sim
    const truck = spawnUnit(sim, 'heavyTruck', 1, 0, 1)
    world.get(plane, Inventory)!.items.metal = 11
    expect(airliftPlan(sim, plane, [truck])).toMatchObject({ trips: 2, free: 4, units: [truck] })
    expect(apply(sim, 1, { ...order, units: [truck] })).toBe(true)
    until(sim, () => !!dropAt(sim, 30, 0), 15)
    expect(world.has(truck, Boarding)).toBe(true)
    expect(world.get(dropAt(sim, 30, 0)!, Inventory)?.items.metal).toBeCloseTo(11)
    until(sim, () => !world.has(plane, Airlift), 25)
    expect(world.get(truck, Position)!.x).toBeGreaterThan(26)
    expect(world.get(truck, Inventory)!.capacity).toBe(75)
    expect(world.has(truck, Hauler)).toBe(true)
  } finally { sim.destroy() }
})
