import { expect, test } from 'bun:test'
import { createSim } from '@kharos/sim'
import { placeBuilding } from '@kharos/sim/base'
import { Airlift, Flight, Hauler, Inventory, Landing, Off, Passenger, Path, Player, Position, Producer, Tactics } from '@kharos/sim/components'
import { amountOf, put } from '@kharos/sim/economy'
import { requestsOf } from '@kharos/sim/logistics'
import { spawnUnit, UNITS } from '@kharos/sim/units'
import { seconds, TICK, until } from '../../fixtures/time'
import { throughJson } from '../../fixtures/throughJson'
import { blankWorld } from '../../fixtures/world'

test('лёгкие борта делят мощность, после посадки запас не убывает', () => {
  const sim = blankWorld()
  try {
    const { world } = sim
    placeBuilding(world, 'generator', -2, 0, 1)
    const pad = placeBuilding(world, 'charger', 0, 0, 1)
    const units = [spawnUnit(sim, 'drone', 1, 0, -1), spawnUnit(sim, 'drone', 1, 1, -1)]
    for (const id of units) world.get(id, Flight)!.seconds = 10
    seconds(sim, 3)
    for (const id of units) expect(world.get(id, Flight)!.seconds).toBeCloseTo(25)
    world.add(pad, Off())
    seconds(sim, 3)
    for (const id of units) expect(world.get(id, Flight)!.seconds).toBeCloseTo(25)
    const plane = spawnUnit(sim, 'airTruck', 1, 20, 0)
    seconds(sim, 3)
    const flight = world.get(plane, Flight)!
    expect(flight.seconds).toBeCloseTo(UNITS.airTruck.flight!.seconds - 3)
    sim.send(1, { type: 'land', units: [plane], landed: true })
    until(sim, () => world.get(plane, Landing)?.height === 0)
    const parked = flight.seconds
    seconds(sim, 10)
    expect(flight.seconds).toBe(parked)
  } finally { sim.destroy() }
})

test('автовозврат переживает загрузку и возобновляет патруль, расход равен доле бака', () => {
  const sim = blankWorld()
  try {
    const { world } = sim
    const pad = placeBuilding(world, 'fuelPad', 0, 0, 1)
    placeBuilding(world, 'generator', -2, 0, 1)
    const plane = spawnUnit(sim, 'gunship', 1, 25, 0)
    put(world.get(pad, Inventory)!, 'kerosene', 6)
    world.get(plane, Flight)!.seconds = 12
    sim.send(1, { type: 'patrol', units: [plane], points: [35, 0] })
    seconds(sim, 2)
    expect(world.get(plane, Flight)!.phase).toBe('returning')
    const copy = createSim(throughJson(sim.save()))
    try {
      for (const game of [sim, copy]) {
        const flight = game.world.get(plane, Flight)!
        until(game, () => flight.phase === 'servicing', 10)
        const left = flight.seconds
        const tank = game.world.get(pad, Inventory)!
        const stock = amountOf(tank, 'kerosene')
        until(game, () => flight.phase === 'flying', 10)
        expect(stock - amountOf(tank, 'kerosene')).toBeCloseTo((1 - left / 100) * UNITS.gunship.materials!.kerosene!)
        expect(game.world.get(plane, Tactics)!.patrol).toContain(35)
        until(game, () => game.world.get(plane, Position)!.x > 20, 10)
      }
      expect(copy.world.get(plane, Position)).toEqual(world.get(plane, Position))
    } finally { copy.destroy() }
  } finally { sim.destroy() }
})

test('чужая станция недоступна, после потери последней своей приказом пустой борт не сдвинуть', () => {
  const sim = blankWorld()
  try {
    const { world } = sim
    const plane = spawnUnit(sim, 'bomber', 1, 20, 0)
    const flight = world.get(plane, Flight)!
    flight.seconds = 2
    const enemy = placeBuilding(world, 'fuelPad', 19, 0, 2)
    put(world.get(enemy, Inventory)!, 'kerosene', 20)
    const pad = placeBuilding(world, 'fuelPad', 0, 0, 1)
    seconds(sim, 1)
    expect(flight.station).toBe(pad)
    world.destroy(pad)
    seconds(sim, 3)
    const x = world.get(plane, Position)!.x
    sim.send(1, { type: 'move', units: [plane], x: 30, y: 0 })
    seconds(sim, 2)
    expect(world.has(plane, Path)).toBe(false)
    expect(world.get(plane, Position)!.x).toBe(x)
    expect(flight.phase).toBe('waiting')
    expect(amountOf(world.get(enemy, Inventory)!, 'kerosene')).toBe(20)
    placeBuilding(world, 'generator', -2, 0, 1)
    const other = placeBuilding(world, 'fuelPad', 0, 0, 1)
    expect(requestsOf(sim, 1).some(r => r.resource === 'kerosene' && r.to === other)).toBe(true)
    put(world.get(other, Inventory)!, 'kerosene', 1)
    until(sim, () => flight.seconds > 0, 20)
    seconds(sim, 2)
    expect(flight.seconds).toBeCloseTo(12)
    put(world.get(other, Inventory)!, 'kerosene', 7)
    until(sim, () => flight.phase === 'flying', 10)
    expect(flight.seconds).toBe(UNITS.bomber.flight!.seconds)
    sim.advance(TICK)
    expect(amountOf(world.get(other, Inventory)!, 'kerosene')).toBeCloseTo(0)
  } finally { sim.destroy() }
})

test('в полёте на заправку можно изменить точку назначения или снять её остановкой', () => {
  const sim = blankWorld()
  try {
    const { world } = sim
    placeBuilding(world, 'generator', -2, 0, 1)
    placeBuilding(world, 'charger', 0, 0, 1)
    const a = spawnUnit(sim, 'drone', 1, 25, 0)
    const b = spawnUnit(sim, 'drone', 1, 25, 2)
    for (const id of [a, b]) world.get(id, Flight)!.seconds = 5
    sim.send(1, { type: 'move', units: [a, b], x: 32, y: 0 })
    seconds(sim, 1)
    expect(world.get(a, Flight)!.phase).toBe('returning')
    sim.send(1, { type: 'move', units: [a], x: -18, y: 0 })
    sim.send(1, { type: 'stop', units: [b] })
    until(sim, () => world.get(a, Position)!.x < -16, 22)
    expect(Math.abs(world.get(b, Position)!.x)).toBeLessThan(5)
    expect(world.has(b, Path)).toBe(false)
  } finally { sim.destroy() }
})

test('пассажир остаётся на борту во время заправки, а после неё высаживается у цели', () => {
  const sim = blankWorld()
  try {
    const { world } = sim
    placeBuilding(world, 'generator', -8, 0, 1)
    const pad = placeBuilding(world, 'fuelPad', -6, 0, 1)
    put(world.get(pad, Inventory)!, 'kerosene', 6)
    const plane = spawnUnit(sim, 'airTransport', 1, 0, 0)
    const builder = spawnUnit(sim, 'builder', 1, -1, 0)
    sim.send(1, { type: 'airlift', plane, units: [builder], x: 30, y: 0 })
    until(sim, () => world.get(plane, Position)!.x > 12, 8)
    const flight = world.get(plane, Flight)!
    flight.seconds = 6
    until(sim, () => flight.phase === 'servicing', 10)
    expect(world.get(builder, Passenger)?.plane).toBe(plane)
    expect(world.has(builder, Position)).toBe(false)
    until(sim, () => !world.has(plane, Airlift), 22)
    expect(world.get(builder, Position)!.x).toBeGreaterThan(26)
  } finally { sim.destroy() }
})

test('грузовой рейс сохраняет маршрут и груз при подзарядке', () => {
  const sim = blankWorld()
  try {
    const { world } = sim
    placeBuilding(world, 'generator', -8, 0, 1)
    placeBuilding(world, 'charger', -6, 0, 1)
    const from = placeBuilding(world, 'metalYard', 0, 0, 1)
    const to = placeBuilding(world, 'metalYard', 30, 0, 1)
    put(world.get(from, Inventory)!, 'metal', 10)
    const plane = spawnUnit(sim, 'airTruck', 1, 0, -1)
    sim.send(1, { type: 'route', units: [plane], stops: [from, to] })
    until(sim, () => world.get(plane, Position)!.x > 12, 8)
    const flight = world.get(plane, Flight)!
    flight.seconds = 6
    until(sim, () => flight.phase === 'servicing', 10)
    expect(world.get(plane, Hauler)?.route).toEqual([from, to])
    expect(amountOf(world.get(plane, Inventory)!, 'metal')).toBe(10)
    until(sim, () => amountOf(world.get(to, Inventory)!, 'metal') >= 10, 20)
    expect(amountOf(world.get(plane, Inventory)!, 'metal')).toBe(0)
  } finally { sim.destroy() }
})

test('выключенная заправка отдаёт остаток по трубе и не оттягивает его обратно', () => {
  const sim = blankWorld()
  try {
    const { world } = sim
    placeBuilding(world, 'generator', -2, 0, 1)
    const from = placeBuilding(world, 'fuelPad', 0, 0, 1)
    const to = placeBuilding(world, 'fuelPad', 5, 0, 1)
    for (let x = 0; x <= 5; x++) placeBuilding(world, 'pipe', x, -1, 1)
    put(world.get(from, Inventory)!, 'kerosene', 12)
    sim.send(1, { type: 'work', building: from, on: false })
    seconds(sim, 15)
    expect(amountOf(world.get(to, Inventory)!, 'kerosene')).toBeCloseTo(12)
    expect(requestsOf(sim, 1).some(r => r.to === from)).toBe(false)
  } finally { sim.destroy() }
})

test('старая партия сохраняет открытую авиацию, план и борта без счётчика полёта', () => {
  const sim = blankWorld()
  try {
    const { world } = sim
    const player = world.spawn(Player({ id: 1, research: ['aviation', 'fuelOre'], plan: ['gunship'] }))
    const id = spawnUnit(sim, 'drone', 1, 4, 0)
    world.remove(id, Flight)
    const field = placeBuilding(world, 'airfield', 6, 0, 1)
    world.set(field, Producer, { queue: ['gunship'], progress: 10 })
    const copy = createSim(throughJson(sim.save()))
    try {
      expect(copy.world.get(player, Player)!.research).toContain('batteries')
      expect(copy.world.get(player, Player)!.plan).toEqual(['kerosene', 'gunship'])
      expect(copy.world.get(id, Flight)?.seconds).toBe(60)
      copy.send(1, { type: 'cancelProduction', producer: field })
      copy.advance(TICK)
      const stock = copy.world.get(field, Inventory)!
      expect(amountOf(stock, 'fuel')).toBe(8)
      expect(amountOf(stock, 'kerosene')).toBe(0)
    } finally { copy.destroy() }
  } finally { sim.destroy() }
})

test('отмена новой сборки после загрузки возвращает списанный керосин только один раз', () => {
  const sim = blankWorld()
  try {
    const { world } = sim
    const field = placeBuilding(world, 'airfield', 0, 0, 1)
    placeBuilding(world, 'generator', -2, 0, 1)
    world.set(field, Inventory, { items: { metal: 12, silicon: 4, kerosene: 5 } })
    world.set(field, Producer, { queue: ['gunship'] })
    seconds(sim, 1)
    expect(amountOf(world.get(field, Inventory)!, 'kerosene')).toBe(0)
    const copy = createSim(throughJson(sim.save()))
    try {
      for (let i = 0; i < 2; i++) copy.send(1, { type: 'cancelProduction', producer: field })
      copy.advance(TICK)
      const stock = copy.world.get(field, Inventory)!
      expect(amountOf(stock, 'kerosene')).toBe(5)
      expect(amountOf(stock, 'fuel')).toBe(0)
    } finally { copy.destroy() }
  } finally { sim.destroy() }
})
