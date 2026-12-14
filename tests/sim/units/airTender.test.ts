import { expect, test } from 'bun:test'
import { DEFAULT_CONFIG } from '@kharos/engine/terrain'
import { createSim } from '@kharos/sim'
import { placeBuilding } from '@kharos/sim/base'
import { Flight, Hauler, Inventory, Path, Position } from '@kharos/sim/components'
import { amountOf, producibleBy, put } from '@kharos/sim/economy'
import { isCarryTarget, requestsOf } from '@kharos/sim/logistics'
import { resolveOrder } from '@kharos/sim/orders'
import { recallable, spawnUnit } from '@kharos/sim/units'
import { seconds, TICK, until } from '../../fixtures/time'
import { throughJson } from '../../fixtures/throughJson'
import { blankWorld } from '../../fixtures/world'

test('общая бригада обслуживает два борта без сети, списание пропорционально времени и объёму бака', () => {
  const sim = blankWorld()
  try {
    const { world } = sim
    const tender = spawnUnit(sim, 'airTender', 1, 0, 0)
    const stock = world.get(tender, Inventory)!
    put(stock, 'batteries', 20)
    put(stock, 'kerosene', 20)
    expect(stock.items).toMatchObject({ batteries: 6, kerosene: 16 })
    const drone = spawnUnit(sim, 'drone', 1, 1, 0)
    const gunship = spawnUnit(sim, 'gunship', 1, -1, 0)
    world.get(drone, Flight)!.seconds = 30
    world.get(gunship, Flight)!.seconds = 50
    const units = [drone, tender, gunship]
    expect(recallable(sim, 1, units)).toEqual([drone, gunship])
    sim.send(1, { type: 'recall', units })
    seconds(sim, 6)
    expect(world.get(drone, Flight)!.seconds).toBeCloseTo(45)
    expect(world.get(gunship, Flight)!.seconds).toBeCloseTo(75)
    expect(amountOf(stock, 'batteries')).toBeCloseTo(5.75)
    expect(amountOf(stock, 'kerosene')).toBeCloseTo(14.75)
    const restored = createSim(throughJson(sim.save()))
    try {
      for (const game of [sim, restored]) {
        seconds(game, 6)
        const left = game.world.get(tender, Inventory)!
        expect(amountOf(left, 'batteries')).toBeCloseTo(5.5)
        expect(amountOf(left, 'kerosene')).toBeCloseTo(13.5)
        expect(game.world.get(drone, Flight)).toMatchObject({ phase: 'flying', seconds: 60 })
        expect(game.world.get(gunship, Flight)).toMatchObject({ phase: 'flying', seconds: 100 })
        expect(recallable(game, 1, units)).toEqual([])
      }
    } finally { restored.destroy() }
  } finally { sim.destroy() }
})

test('мастерская в пути не раздаёт запас, после остановки спасает борт и возвращает его на маршрут', () => {
  const sim = blankWorld()
  try {
    const { world } = sim
    const tender = spawnUnit(sim, 'airTender', 1, 0, 0)
    const stock = world.get(tender, Inventory)!
    put(stock, 'batteries', 2)
    const drone = spawnUnit(sim, 'drone', 1, 12, 0)
    const flight = world.get(drone, Flight)!
    flight.seconds = 8
    sim.send(1, { type: 'move', units: [drone], x: 30, y: 0 })
    until(sim, () => flight.phase === 'servicing', 10)
    sim.send(1, { type: 'move', units: [tender], x: 16, y: 0 })
    seconds(sim, 1)
    expect(world.has(tender, Path)).toBe(true)
    const before = amountOf(stock, 'batteries')
    expect(flight.phase).toBe('waiting')
    seconds(sim, 2)
    expect(amountOf(stock, 'batteries')).toBe(before)
    until(sim, () => flight.phase === 'servicing', 12)
    until(sim, () => flight.phase === 'flying', 13)
    until(sim, () => world.get(drone, Position)!.x >= 29, 10)
  } finally { sim.destroy() }
})

test('грузовики везут оба груза за пределы зоны и не дублируют заявки', () => {
  const sim = blankWorld()
  try {
    const { world } = sim
    placeBuilding(world, 'command', -6, 0, 1)
    placeBuilding(world, 'generator', -3, 0, 1)
    const cells = world.get(placeBuilding(world, 'charger', 0, 0, 1), Inventory)!
    const fuel = world.get(placeBuilding(world, 'keroseneTank', 3, 0, 1), Inventory)!
    put(cells, 'batteries', 20)
    put(fuel, 'kerosene', 40)
    const tender = spawnUnit(sim, 'airTender', 1, 27, 0)
    const stock = world.get(tender, Inventory)!
    for (const x of [1, 3]) spawnUnit(sim, 'truck', 1, x, -2)
    const jobs = () => requestsOf(sim, 1).filter(request => request.to === tender)
    expect(jobs().map(r => r.resource).sort()).toEqual(['batteries', 'kerosene'])
    seconds(sim, 1)
    sim.send(1, { type: 'move', units: [tender], x: 25, y: 9 })
    until(sim, () => amountOf(stock, 'batteries') === 6 && amountOf(stock, 'kerosene') === 16, 50)
    seconds(sim, 5)
    expect(jobs()).toHaveLength(0)
    expect(amountOf(cells, 'batteries')).toBe(14)
    expect(amountOf(fuel, 'kerosene')).toBe(24)
  } finally { sim.destroy() }
})

test('в тылу борт экономит сменные аккумуляторы, а при потере сети переходит на мастерскую', () => {
  const sim = blankWorld()
  try {
    const { world } = sim
    const tender = spawnUnit(sim, 'airTender', 1, 0, -1)
    const stock = world.get(tender, Inventory)!
    put(stock, 'batteries', 2)
    const drone = spawnUnit(sim, 'drone', 1, 0, 0)
    const flight = world.get(drone, Flight)!
    flight.seconds = 1
    const pad = placeBuilding(world, 'charger', 1, 0, 1)
    const generator = placeBuilding(world, 'generator', 3, 0, 1)
    sim.advance(TICK)
    expect(flight.station).toBe(pad)
    expect(amountOf(stock, 'batteries')).toBe(2)
    world.destroy(generator)
    seconds(sim, 1)
    expect(flight.station).toBe(tender)
    expect(amountOf(stock, 'batteries')).toBeLessThan(2)
  } finally { sim.destroy() }
})

test('колонна снабжает выбранную машину повторно, после её потери возвращается к общим заявкам', () => {
  const sim = blankWorld()
  try {
    const { world } = sim
    placeBuilding(world, 'command', -6, 0, 1)
    placeBuilding(world, 'generator', -3, 0, 1)
    const cells = world.get(placeBuilding(world, 'charger', 0, 0, 1), Inventory)!
    put(cells, 'batteries', 30)
    const truck = spawnUnit(sim, 'truck', 1, 0, -2)
    const near = spawnUnit(sim, 'airTender', 1, 5, 0)
    const far = spawnUnit(sim, 'airTender', 1, 26, 0)
    const enemy = spawnUnit(sim, 'airTender', 2, 27, 0)
    const job = world.get(truck, Hauler)!
    const bay = world.get(far, Inventory)!
    sim.send(1, { type: 'serve', units: [truck], buildings: [enemy, far, truck, far] })
    until(sim, () => amountOf(bay, 'batteries') === 6, 30)
    expect(job.serve).toEqual([far])
    sim.send(1, { type: 'serve', units: [truck], buildings: [enemy] })
    bay.items.batteries = 5
    seconds(sim, 2)
    expect(job.serve).toEqual([far])
    expect(job.to).toBe(-1)
    bay.items.batteries = 4
    until(sim, () => amountOf(bay, 'batteries') === 6, 30)
    const other = world.get(near, Inventory)!
    expect(amountOf(other, 'batteries')).toBe(0)
    world.destroy(far)
    until(sim, () => amountOf(other, 'batteries') === 6, 30)
    expect(job.serve).toEqual([])
    expect(amountOf(cells, 'batteries')).toBe(16)
  } finally { sim.destroy() }
})

test('утрата мастерской при досрочном возврате не блокирует полёт с достаточным запасом', () => {
  const sim = blankWorld()
  try {
    const { world } = sim
    const tender = spawnUnit(sim, 'airTender', 1, 0, 0)
    put(world.get(tender, Inventory)!, 'batteries', 1)
    const drone = spawnUnit(sim, 'drone', 1, 18, 0)
    const flight = world.get(drone, Flight)!
    flight.seconds = 32
    sim.send(1, { type: 'move', units: [drone], x: 33, y: 0 })
    seconds(sim, 0.5)
    sim.send(1, { type: 'recall', units: [drone] })
    seconds(sim, 0.5)
    expect(flight.phase).toBe('returning')
    world.destroy(tender)
    until(sim, () => world.get(drone, Position)!.x >= 32, 5)
    expect(flight.phase).toBe('flying')
    expect(flight.seconds).toBeLessThan(30)
  } finally { sim.destroy() }
})

test('отключение подвоза действует на отсек, сохраняет назначенный рейс и допускает ручную доставку', () => {
  const sim = blankWorld()
  try {
    const { world } = sim
    placeBuilding(world, 'command', -6, 0, 1)
    placeBuilding(world, 'generator', -3, 0, 1)
    const cells = world.get(placeBuilding(world, 'charger', 0, 0, 1), Inventory)!
    put(cells, 'batteries', 20)
    const tender = spawnUnit(sim, 'airTender', 1, 21, 0)
    const truck = spawnUnit(sim, 'truck', 1, 0, -2)
    const bay = world.get(tender, Inventory)!
    const toggle = { type: 'autoSupply' as const, units: [tender, truck], resource: 'batteries' as const, on: false }
    until(sim, () => world.get(truck, Hauler)!.full, 6)
    sim.send(1, toggle)
    until(sim, () => amountOf(bay, 'batteries') === 6, 20)
    bay.items.batteries = 0
    const copy = createSim(throughJson(sim.save()))
    try {
      const orders = () => requestsOf(copy, 1).filter(request => request.to === tender).map(request => request.resource)
      seconds(copy, 2)
      expect(orders()).toEqual(['kerosene'])
      expect(isCarryTarget(copy, 1, tender, 'batteries')).toBe(true)
      copy.send(1, { ...toggle, on: true })
      until(copy, () => amountOf(copy.world.get(tender, Inventory)!, 'batteries') === 6, 30)
      expect(amountOf(copy.world.get(tender, Inventory)!, 'kerosene')).toBe(0)
    } finally { copy.destroy() }
  } finally { sim.destroy() }
})

test('правый щелчок грузовиком распознаёт заявки обеих машин, чужую машину и цель в тумане не раскрывает', () => {
  const sim = createSim({ size: 96, generator: { ...DEFAULT_CONFIG, blank: true }, fog: true, rules: { techTree: false } })
  try {
    placeBuilding(sim.world, 'command', -5, 0, 1)
    const truck = spawnUnit(sim, 'truck', 1, 0, 0)
    const tender = spawnUnit(sim, 'airTender', 1, 26, 0)
    const supplier = spawnUnit(sim, 'supplier', 1, 21, 0)
    spawnUnit(sim, 'airTender', 2, 24, 0)
    spawnUnit(sim, 'airTender', 2, -38, 0)
    seconds(sim, 1)
    const order = (x: number) => resolveOrder(sim, 1, [truck], { x: x + 0.5, y: 0.5 })[0]
    expect(order(26)).toEqual({ type: 'supply', units: [truck], target: tender })
    expect(order(21)).toEqual({ type: 'supply', units: [truck], target: supplier })
    expect(order(24).type).toBe('move')
    expect(sim.vision.sees(1, -38, 0)).toBe(false)
    expect(order(-38).type).toBe('move')
  } finally { sim.destroy() }
})

test('при выключенном расходе завод не предлагает мастерскую, редакторская машина не заказывает груз', () => {
  const sim = createSim({ size: 96, generator: { ...DEFAULT_CONFIG, blank: true }, rules: { unitAmmo: false, techTree: false } })
  try {
    placeBuilding(sim.world, 'command', -5, 0, 1)
    const factory = placeBuilding(sim.world, 'factory', 0, 0, 1)
    const tender = spawnUnit(sim, 'airTender', 1, 6, 0)
    const drone = spawnUnit(sim, 'drone', 1, 21, 0)
    sim.world.get(drone, Flight)!.seconds = 10
    expect(producibleBy(sim, factory)).not.toContain('airTender')
    expect(recallable(sim, 1, [drone])).toHaveLength(0)
    expect(requestsOf(sim, 1).some(request => request.to === tender)).toBe(false)
    expect(isCarryTarget(sim, 1, tender, 'batteries')).toBe(false)
  } finally { sim.destroy() }
})
