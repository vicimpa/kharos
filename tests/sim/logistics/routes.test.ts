import { DEFAULT_CONFIG } from '@kharos/engine/terrain'
import { expect, test } from 'bun:test'
import type { Entity } from '@kharos/engine/ecs'
import { type Sim, createSim } from '@kharos/sim'
import { BUILDINGS, type BuildingType, canPlace, placeBuilding } from '@kharos/sim/base'
import { Beam, Hauler, Inventory, Path, Position } from '@kharos/sim/components'
import { addCredits, amountOf, networkOf } from '@kharos/sim/economy'
import { spawnUnit } from '@kharos/sim/units'
import { TICK, seconds, until } from '../../fixtures/time'

const options = { generator: DEFAULT_CONFIG, size: 1024 }

/** Главное здание, электростанции и здания из списка в ряд на скале; под ними — место для грузовика. */
function base(types: BuildingType[]) {
  const sim = createSim(options)
  addCredits(sim, 1, 10000)
  const layout: [BuildingType, number][] = [['command', 0], ['generator', 4], ['generator', 7]]
  let at = 10
  for (const type of types) {
    layout.push([type, at])
    at += BUILDINGS[type].width + 4
  }
  for (let y = -100; y < 100; y++) {
    for (let x = -100; x < 100; x++) {
      if (!layout.every(([type, dx]) => canPlace(sim, type, x + dx, y))) continue
      if (!canPlace(sim, 'command', x + 10, y + 4)) continue
      const buildings = layout.map(([type, dx]) => placeBuilding(sim.world, type, x + dx, y, 1))
      const truck = spawnUnit(sim, 'truck', 1, x + 11, y + 4)
      return { sim, buildings: buildings.slice(3), truck }
    }
  }
  throw new Error('Не нашлось места')
}

const amount = (sim: Sim, entity: Entity, good: Parameters<typeof amountOf>[1]) => amountOf(sim.world.get(entity, Inventory)!, good)

test('грузовик с маршрутом возит со склада на склад то, что принимает следующая остановка', () => {
  const { sim, buildings: [from, to], truck } = base(['metalYard', 'metalYard'])
  sim.world.get(from, Inventory)!.items.metal = 100
  sim.send(1, { type: 'route', units: [truck], stops: [from, to] })
  until(sim, () => amount(sim, to, 'metal') >= 100)
  expect(amount(sim, from, 'metal')).toBeLessThan(1e-6)
  // Возить больше нечего: грузовик пустой ждёт, маршрут остаётся.
  seconds(sim, 3)
  expect(sim.world.get(truck, Hauler)!.route).toEqual([from, to])
})

test('на общей остановке каждый грузовик выбирает подъезд со своей стороны и на длину своего луча', () => {
  const sim = createSim({ generator: { ...DEFAULT_CONFIG, blank: true }, size: 64 })
  try {
    const { world } = sim
    const from = placeBuilding(world, 'metalYard', 0, 0, 1)
    const to = placeBuilding(world, 'metalYard', 0, 10, 1)
    const west = spawnUnit(sim, 'truck', 1, -10, 0)
    const east = spawnUnit(sim, 'truck', 1, 10, 0)
    const long = spawnUnit(sim, 'truck', 1, -10, 1)
    world.get(long, Beam)!.radius = 4
    sim.send(1, { type: 'route', units: [west, east, long], stops: [from, to] })
    sim.advance(TICK)
    expect(world.get(west, Path)).toMatchObject({ goalX: -2, goalY: 0 })
    expect(world.get(east, Path)).toMatchObject({ goalX: BUILDINGS.metalYard.width + 1, goalY: 0 })
    expect(world.get(long, Path)).toMatchObject({ goalX: -4, goalY: 1 })
  } finally { sim.destroy() }
})

test('подъезд из замкнутого двора доступен машине внутри, даже если первая машина подъехала снаружи', () => {
  const sim = createSim({ generator: { ...DEFAULT_CONFIG, blank: true }, size: 64 })
  try {
    const { world } = sim
    const from = placeBuilding(world, 'metalYard', 0, 0, 1)
    const to = placeBuilding(world, 'metalYard', 10, 0, 1)
    const { width, height } = BUILDINGS.metalYard
    for (let y = -6; y < 0; y++) {
      placeBuilding(world, 'wall', -1, y, 1)
      placeBuilding(world, 'wall', width, y, 1)
    }
    for (let x = 0; x < width; x++) placeBuilding(world, 'wall', x, -6, 1)
    const outside = spawnUnit(sim, 'truck', 1, 1, 8)
    const inside = spawnUnit(sim, 'truck', 1, 1, -5)
    sim.send(1, { type: 'route', units: [outside, inside], stops: [from, to] })
    sim.advance(TICK)
    expect(world.get(outside, Path)).toMatchObject({ goalX: 1, goalY: height + 1 })
    expect(world.get(inside, Path)).toMatchObject({ goalX: 1, goalY: -2 })
  } finally { sim.destroy() }
})

test('если грузовик может только забирать, остановка всё равно отдаёт ему груз', () => {
  const { sim, buildings: [from, to], truck } = base(['metalYard', 'metalYard'])
  try {
    const { world } = sim
    const beam = world.get(truck, Beam)!
    beam.give = false
    beam.radius = 4
    world.get(from, Inventory)!.items.metal = 10
    sim.send(1, { type: 'route', units: [truck], stops: [from, to] })
    sim.advance(TICK)
    expect(amount(sim, truck, 'metal')).toBeCloseTo(beam.rate * TICK)
    expect(world.get(truck, Hauler)!.loading).toBe(true)
    expect(world.has(truck, Path)).toBe(false)
  } finally { sim.destroy() }
})

test('маршрут не вывозит резерв хранилища', () => {
  const { sim, buildings: [from, to], truck } = base(['metalYard', 'metalYard'])
  sim.world.get(from, Inventory)!.items.metal = 100
  sim.send(1, { type: 'reserve', buildings: [from], amount: 60 })
  sim.send(1, { type: 'route', units: [truck], stops: [from, to] })
  until(sim, () => amount(sim, to, 'metal') >= 40 - 1e-6)
  seconds(sim, 20)
  expect(amount(sim, from, 'metal')).toBeCloseTo(60)
  expect(amount(sim, to, 'metal')).toBeCloseTo(40)
})

test('фильтр: грузовик возит только разрешённое, и по маршруту тоже', () => {
  const { sim, buildings: [smelter, yard], truck } = base(['smelter', 'metalYard'])
  sim.world.get(smelter, Inventory)!.items.metal = 20
  sim.send(1, { type: 'filter', units: [truck], goods: ['silicon'] })
  sim.send(1, { type: 'route', units: [truck], stops: [smelter, yard] })
  seconds(sim, 20)
  expect(amount(sim, yard, 'metal')).toBe(0)
  sim.send(1, { type: 'filter', units: [truck], goods: [] })
  until(sim, () => amount(sim, yard, 'metal') >= 20)
})

test('приказ идти снимает маршрут; с одной остановкой маршрута нет', () => {
  const { sim, buildings: [from, to], truck } = base(['metalYard', 'metalYard'])
  sim.send(1, { type: 'route', units: [truck], stops: [from, from] })
  sim.advance(TICK)
  expect(sim.world.get(truck, Hauler)!.route).toEqual([])
  sim.send(1, { type: 'route', units: [truck], stops: [from, to] })
  sim.advance(TICK)
  expect(sim.world.get(truck, Hauler)!.route.length).toBe(2)
  sim.send(1, { type: 'move', units: [truck], x: 0, y: 0 })
  sim.advance(TICK)
  expect(sim.world.get(truck, Hauler)!.route).toEqual([])
})

test('фильтр действует и на работу от диспетчера: чужой груз грузовик не берёт', () => {
  const { sim, buildings: [smelter, yard], truck } = base(['smelter', 'metalYard'])
  sim.world.get(smelter, Inventory)!.items.metal = 20
  sim.send(1, { type: 'filter', units: [truck], goods: ['silicon', 'fuel'] })
  seconds(sim, 20)
  expect(amount(sim, yard, 'metal')).toBe(0)
  sim.send(1, { type: 'filter', units: [truck], goods: ['metal'] })
  until(sim, () => amount(sim, yard, 'metal') >= 20)
})

test('летающий грузовик возит по маршруту, как обычный: меньше за раз, но быстрее', () => {
  const { sim, buildings: [from, to], truck } = base(['metalYard', 'metalYard'])
  const { x, y } = sim.world.get(truck, Position)!
  sim.world.destroy(truck)
  const flyer = spawnUnit(sim, 'airTruck', 1, Math.floor(x), Math.floor(y))
  expect(sim.world.has(flyer, Hauler)).toBe(true)
  expect(sim.world.get(flyer, Inventory)!.capacity).toBeLessThan(25)
  sim.world.get(from, Inventory)!.items.metal = 40
  sim.send(1, { type: 'route', units: [flyer], stops: [from, to] })
  until(sim, () => amount(sim, to, 'metal') >= 40)
})

test('фильтр снимает начатую работу с грузом, которого он не пускает', () => {
  const { sim, buildings: [smelter], truck } = base(['smelter', 'metalYard'])
  sim.world.get(smelter, Inventory)!.items.metal = 20
  const hauler = sim.world.get(truck, Hauler)!
  // Диспетчер дал работу: вывезти металл из плавильни в хранилище.
  until(sim, () => hauler.from === smelter)
  expect(hauler.resource).toBe('metal')
  sim.send(1, { type: 'filter', units: [truck], goods: ['silicon'] })
  sim.advance(TICK)
  expect(hauler.from).toBe(-1)
  expect(hauler.to).toBe(-1)
  // И новую работу с металлом он не берёт.
  seconds(sim, 5)
  expect(hauler.from === -1 || hauler.resource !== 'metal').toBe(true)
})

test('назначенный на здания грузовик возит только по их заявкам, а груз берёт и в другой сети', () => {
  const { sim, buildings: [bunker], truck } = base(['ammoBunker'])
  sim.world.get(bunker, Inventory)!.items.ammo = 200
  // Застава из двух турелей в стороне от базы — отдельные сети без хранилищ.
  const { x, y } = sim.world.get(bunker, Position)!
  const mine = placeBuilding(sim.world, 'turret', x + 20, y, 1)
  const other = placeBuilding(sim.world, 'turret', x + 22, y, 1)
  sim.world.get(mine, Inventory)!.items.ammo = 0
  sim.world.get(other, Inventory)!.items.ammo = 0
  expect(networkOf(sim, mine)).not.toBe(networkOf(sim, bunker))
  sim.send(1, { type: 'serve', units: [truck], buildings: [mine] })
  // Турель заказывает, пока не наберёт три четверти запаса и больше.
  until(sim, () => amount(sim, mine, 'ammo') >= sim.world.get(mine, Inventory)!.capacity * 0.75)
  seconds(sim, 20)
  expect(amount(sim, other, 'ammo')).toBe(0)
})

test('назначение: чужие и без склада здания выбрасываются, приказ идти снимает его, снесённое выпадает', () => {
  const { sim, buildings: [yard, turret], truck } = base(['metalYard', 'turret'])
  const hauler = sim.world.get(truck, Hauler)!
  sim.send(1, { type: 'serve', units: [truck], buildings: [yard, turret, 99999] })
  sim.advance(TICK)
  expect(hauler.serve).toEqual([yard, turret])
  sim.world.destroy(yard)
  seconds(sim, 1)
  expect(hauler.serve).toEqual([turret])
  sim.send(1, { type: 'move', units: [truck], x: 0, y: 0 })
  sim.advance(TICK)
  expect(hauler.serve).toEqual([])
})

test('маршрут снимает прежние приказы: назначение, обеспечение и дроп', () => {
  const { sim, buildings: [from, to], truck } = base(['metalYard', 'metalYard'])
  const hauler = sim.world.get(truck, Hauler)!
  sim.send(1, { type: 'serve', units: [truck], buildings: [to] })
  sim.advance(TICK)
  expect(hauler.serve).toEqual([to])
  Object.assign(hauler, { supply: to, pickup: from })
  sim.send(1, { type: 'route', units: [truck], stops: [from, to] })
  sim.advance(TICK)
  expect(hauler).toMatchObject({ route: [from, to], serve: [], supply: -1, pickup: -1 })
})

test('приказ с Shift прерывает маршрут: грузовик на маршруте не держит группу и идёт с ней', () => {
  const { sim, buildings: [from, to], truck } = base(['metalYard', 'metalYard'])
  const at = sim.world.get(truck, Position)!
  const tank = spawnUnit(sim, 'tank', 1, Math.floor(at.x) + 2, Math.floor(at.y) + 1)
  sim.world.get(from, Inventory)!.items.metal = 100
  sim.send(1, { type: 'route', units: [truck], stops: [from, to] })
  seconds(sim, 1)
  expect(sim.world.get(truck, Hauler)!.route.length).toBe(2)
  const goal = { x: Math.floor(at.x) + 6, y: Math.floor(at.y) + 3 }
  sim.send(1, { type: 'move', units: [truck, tank], ...goal, queue: true })
  seconds(sim, 0.2)
  // Маршрут конца не имеет: ждать его танку было бы вечно.
  expect(sim.world.get(truck, Hauler)!.route).toEqual([])
  until(sim, () => Math.hypot(sim.world.get(tank, Position)!.x - goal.x, sim.world.get(tank, Position)!.y - goal.y) < 2.5, 30)
  until(sim, () => Math.hypot(sim.world.get(truck, Position)!.x - goal.x, sim.world.get(truck, Position)!.y - goal.y) < 2.5, 30)
})

test('свободные парки разных игроков получают рейсы в разные тики одного цикла', () => {
  const sim = createSim({ generator: { ...DEFAULT_CONFIG, blank: true }, size: 128 })
  const { world } = sim
  for (let player = 3; player < 10; player++) placeBuilding(world, 'command', -50 + player * 10, 30, player)
  const bases = [1, 2, 10].map((player, index) => {
    const x = -30 + index * 24
    placeBuilding(world, 'command', x, 0, player)
    const source = placeBuilding(world, 'ammoBunker', x + 5, 0, player)
    const target = placeBuilding(world, 'turret', x + 8, 0, player)
    world.get(source, Inventory)!.items.ammo = 10
    const truck = spawnUnit(sim, 'truck', player, x + 4, 4)
    return { truck, source, target }
  })
  const starts = new Map<Entity, number>()
  for (let tick = 0; tick < 10; tick++) {
    sim.advance(TICK)
    for (const { truck, source, target } of bases) {
      const job = world.get(truck, Hauler)!
      if (job.from !== source || starts.has(truck)) continue
      expect(job.to).toBe(target)
      starts.set(truck, tick)
    }
  }
  expect(starts.size).toBe(bases.length)
  expect(new Set(starts.values()).size).toBe(bases.length)
})

test('смена фильтра прекращает погрузку и оставляет уже взятый груз в рейсе', () => {
  const { sim, buildings: [from, to], truck } = base(['metalYard', 'metalYard'])
  sim.world.get(from, Inventory)!.items.metal = 100
  sim.send(1, { type: 'route', units: [truck], stops: [from, to] })
  until(sim, () => amount(sim, truck, 'metal') > 0)
  const loaded = amount(sim, truck, 'metal')
  sim.send(1, { type: 'filter', units: [truck], goods: ['silicon'] })
  until(sim, () => amount(sim, truck, 'metal') === 0)
  expect(amount(sim, to, 'metal')).toBeCloseTo(loaded)
  expect(amount(sim, from, 'metal')).toBeCloseTo(100 - loaded)
})

test('назначенный рейс учитывает новый резерв склада до каждой погрузки', () => {
  const sim = createSim({ generator: { ...DEFAULT_CONFIG, blank: true }, size: 128 })
  placeBuilding(sim.world, 'command', 0, 0, 1)
  const from = placeBuilding(sim.world, 'ammoBunker', 5, 0, 1)
  const to = placeBuilding(sim.world, 'turret', 8, 0, 1)
  spawnUnit(sim, 'truck', 1, 6, 3)
  sim.world.get(from, Inventory)!.items.ammo = 10
  seconds(sim, 0.5)
  sim.send(1, { type: 'reserve', buildings: [from], amount: 8 })
  seconds(sim, 7)
  expect(amount(sim, from, 'ammo')).toBeCloseTo(8)
  expect(amount(sim, to, 'ammo')).toBeCloseTo(2)
})

test('новый приказ после маршрута позволяет грузовику объехать стену', () => {
  const sim = createSim({ generator: { ...DEFAULT_CONFIG, blank: true }, size: 128 })
  const truck = spawnUnit(sim, 'truck', 1, 6, 3)
  placeBuilding(sim.world, 'wall', 10, 3, 1)
  const from = placeBuilding(sim.world, 'metalYard', 16, 3, 1)
  const to = placeBuilding(sim.world, 'metalYard', 24, 3, 1)
  sim.world.get(from, Inventory)!.items.metal = 100
  sim.send(1, { type: 'route', units: [truck], stops: [from, to] })
  sim.advance(TICK)
  sim.send(1, { type: 'move', units: [truck], x: 20, y: 3 })
  seconds(sim, 15)
  expect(sim.world.get(truck, Position)).toMatchObject({ x: 20.5, y: 3.5 })
})
