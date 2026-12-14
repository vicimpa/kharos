import { DEFAULT_CONFIG } from '@kharos/engine/terrain'
import { expect, test } from 'bun:test'
import type { Entity } from '@kharos/engine/ecs'
import { type Sim, createSim } from '@kharos/sim'
import { BUILDINGS, type BuildingType, canPlace, placeBuilding } from '@kharos/sim/base'
import { magazineOf } from '@kharos/sim/combat'
import { Building, Hauler, Inventory, Magazine, Position, Wanted } from '@kharos/sim/components'
import { addCredits, amountOf } from '@kharos/sim/economy'
import { connectAll, flowsOf } from '@kharos/sim/logistics'
import { apply } from '@kharos/sim/orders'
import { spawnUnit } from '@kharos/sim/units'
import { seconds, until } from '../../fixtures/time'

const options = { generator: DEFAULT_CONFIG, size: 1024 }

/** Главное здание, электростанции и здания из списка в ряд на скале, каждое — своя сеть; под ними — место для грузовика. */
function base(types: BuildingType[], truck = true) {
  const sim = createSim({ ...options, rules: { protection: 0 } })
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
      if (truck) spawnUnit(sim, 'truck', 1, x + 11, y + 4)
      return { sim, buildings: buildings.slice(3), x, y }
    }
  }
  throw new Error('Не нашлось места')
}

const amount = (sim: Sim, entity: Entity, good: Parameters<typeof amountOf>[1]) => amountOf(sim.world.get(entity, Inventory)!, good)

test('станция запроса: грузовик довозит заказанное, лишнее после уменьшения заказа увозит в хранилище', () => {
  const { sim, buildings: [yard, station] } = base(['metalYard', 'requestStation'])
  sim.world.get(yard, Inventory)!.items.metal = 100
  sim.send(1, { type: 'want', buildings: [station], resource: 'metal', amount: 40 })
  until(sim, () => amount(sim, station, 'metal') >= 40 - 1e-6)
  seconds(sim, 10)
  expect(amount(sim, station, 'metal')).toBeCloseTo(40)
  expect(amount(sim, yard, 'metal')).toBeCloseTo(60)

  sim.send(1, { type: 'want', buildings: [station], resource: 'metal', amount: 10 })
  until(sim, () => amount(sim, station, 'metal') <= 10 + 1e-6)
  seconds(sim, 10)
  expect(amount(sim, station, 'metal')).toBeCloseTo(10)
  expect(amount(sim, yard, 'metal')).toBeCloseTo(90)
})

test('диспетчер учитывает место, занятое другим грузом, и выбирает следующую доступную станцию', () => {
  const { sim, buildings: [yard, bunker, near, far], x, y } = base(['metalYard', 'ammoBunker', 'requestStation', 'requestStation'], false)
  try {
    const { world } = sim
    world.get(yard, Inventory)!.items.metal = 20
    world.get(bunker, Inventory)!.items.ammo = 20
    const station = world.get(near, Inventory)!
    station.items.parts = station.capacity - 7
    sim.send(1, { type: 'want', buildings: [near], resource: 'metal', amount: 5 })
    sim.send(1, { type: 'want', buildings: [near, far], resource: 'ammo', amount: 10 })
    const trucks = (['metal', 'ammo', 'ammo'] as const).map((resource, i) => {
      const truck = spawnUnit(sim, 'truck', 1, x + 10 + i, y + 4)
      world.get(truck, Hauler)!.filter = [resource]
      return truck
    })
    sim.advance(sim.time.step)
    const { incoming } = flowsOf(sim)
    expect(incoming.get(near)).toEqual({ metal: 5, ammo: 2 })
    expect(incoming.get(far)).toEqual({ ammo: 10 })
    expect(trucks.map(truck => world.get(truck, Hauler)!.to)).toEqual([near, near, far])
  } finally { sim.destroy() }
})

test('диспетчер заново проверяет остаток у лучшего поставщика после назначения каждой машины', () => {
  const { sim, buildings: [far, near, station], x, y } = base(['metalYard', 'metalYard', 'requestStation'], false)
  try {
    const { world } = sim
    world.get(far, Inventory)!.items.metal = 100
    world.get(near, Inventory)!.items.metal = 15
    sim.send(1, { type: 'reserve', buildings: [near], amount: 5 })
    sim.send(1, { type: 'want', buildings: [station], resource: 'metal', amount: 35 })
    const trucks = [10, 11, 12].map(dx => spawnUnit(sim, 'truck', 1, x + dx, y + 4))
    sim.advance(sim.time.step)
    const { incoming, outgoing } = flowsOf(sim)
    expect(world.get(trucks[0], Hauler)).toMatchObject({ from: near, to: station, amount: 10 })
    expect(world.get(trucks[1], Hauler)).toMatchObject({ from: far, to: station, amount: 25 })
    expect(world.get(trucks[2], Hauler)!.amount).toBe(0)
    expect(outgoing.get(near)).toEqual({ metal: 10 })
    expect(outgoing.get(far)).toEqual({ metal: 25 })
    expect(incoming.get(station)).toEqual({ metal: 35 })
  } finally { sim.destroy() }
})

test('грузовик вывозит остаток прежней темы из лаборатории без труб', () => {
  const { sim, buildings: [lab, yard] } = base(['lab', 'metalYard'])
  sim.world.get(lab, Inventory)!.items.metal = 0.25
  until(sim, () => amount(sim, yard, 'metal') >= 0.25)
  expect(amount(sim, lab, 'metal')).toBe(0)
})

test('станция запроса в сети труб получает заказ по трубам', () => {
  const { sim, buildings: [yard, station] } = base(['metalYard', 'requestStation'], false)
  connectAll(sim, 1)
  sim.world.get(yard, Inventory)!.items.metal = 100
  sim.send(1, { type: 'want', buildings: [station], resource: 'metal', amount: 30 })
  until(sim, () => amount(sim, station, 'metal') >= 30 - 1e-6, 60)
  seconds(sim, 10)
  expect(amount(sim, station, 'metal')).toBeCloseTo(30)
})

for (const pipes of [false, true]) {
  test(`станция передаёт другой только излишек без промежуточного склада (${pipes ? 'труба' : 'машина'})`, () => {
    const { sim, buildings: [old, next] } = base(['requestStation', 'requestStation'], !pipes)
    try {
      if (pipes) connectAll(sim, 1)
      sim.world.get(old, Inventory)!.items.metal = 70
      sim.send(1, { type: 'want', buildings: [old, next], resource: 'metal', amount: 50 })
      seconds(sim, 40)
      expect(amount(sim, old, 'metal')).toBeCloseTo(50)
      expect(amount(sim, next, 'metal')).toBeCloseTo(20)
      expect(flowsOf(sim).incoming.size).toBe(0)
    } finally { sim.destroy() }
  })
}

test('по пути к погрузке машина учитывает новый заказ обеих станций', () => {
  const { sim, buildings: [next, old] } = base(['requestStation', 'requestStation'])
  try {
    sim.world.get(old, Inventory)!.items.metal = 70
    const want = (to: Entity, amount: number) => sim.send(1, { type: 'want', buildings: [to], resource: 'metal', amount })
    want(old, 50)
    want(next, 50)
    sim.advance(sim.time.step)
    expect(flowsOf(sim).incoming.get(next)?.metal).toBe(20)
    want(old, 65)
    seconds(sim, 20)
    expect(amount(sim, old, 'metal')).toBeCloseTo(65)
    expect(amount(sim, next, 'metal')).toBeCloseTo(5)
    want(old, 40)
    until(sim, () => !!flowsOf(sim).outgoing.get(old))
    want(next, 0)
    seconds(sim, 20)
    expect(amount(sim, old, 'metal')).toBeCloseTo(65)
  } finally { sim.destroy() }
})

function line(distance: number, target: number, reserve = 0) {
  const sim = createSim({ size: 256, fog: false, generator: { ...DEFAULT_CONFIG, blank: true } })
  const { world } = sim
  addCredits(sim, 1, 10000)
  placeBuilding(world, 'command', -7, -3, 1)
  const yard = placeBuilding(world, 'metalYard', -3, 0, 1)
  const station = placeBuilding(world, 'requestStation', distance + 1, 0, 1)
  world.get(yard, Inventory)!.items.metal = 100
  for (let x = 0; x <= distance; x += 10) placeBuilding(world, 'well', x, 0, 1)
  const truck = spawnUnit(sim, 'truck', 1, -1, 2)
  sim.send(1, { type: 'reserve', buildings: [yard], amount: reserve })
  sim.send(1, { type: 'want', buildings: [station], resource: 'metal', amount: target })
  return { sim, station, yard, truck }
}

test('дальняя станция получает один заказ по трубе и машиной без лишнего рейса после загрузки', () => {
  const { sim, station, yard, truck } = line(60, 100)
  try {
    sim.advance(sim.time.step)
    expect(sim.world.get(truck, Hauler)).toMatchObject({ to: station, from: yard, amount: 25 })
    expect(flowsOf(sim).incoming.get(station)?.metal).toBe(30)
    seconds(sim, 10)
    const copy = createSim(sim.save())
    try {
      for (const game of [sim, copy]) {
        seconds(game, 40)
        expect(amount(game, station, 'metal')).toBeCloseTo(100)
        expect(amount(game, yard, 'metal')).toBeCloseTo(0)
        expect(flowsOf(game).incoming.size).toBe(0)
      }
    } finally { copy.destroy() }
  } finally { sim.destroy() }
})

test('после разрыва линии машина продолжает подвоз, при восстановлении труба учитывает её рейс', () => {
  const { sim, station, yard } = line(60, 100)
  try {
    sim.world.get(yard, Inventory)!.items.metal = 200
    seconds(sim, 10)
    for (const [well, building, at] of sim.world.query(Building, Position)) {
      if (building.type === 'well' && at.x === 30) sim.world.destroy(well)
    }
    seconds(sim, 30)
    expect(amount(sim, station, 'metal')).toBeCloseTo(40)
    expect(flowsOf(sim).incoming.get(station)?.metal).toBe(25)
    const offline = createSim(sim.save())
    try {
      placeBuilding(sim.world, 'well', 30, 0, 1)
      seconds(sim, 35)
      seconds(offline, 120)
      for (const game of [sim, offline]) {
        expect(amount(game, station, 'metal')).toBeCloseTo(100)
        // Одна партия из пяти единиц потеряна при разрыве.
        expect(amount(game, yard, 'metal')).toBeCloseTo(95)
        expect(flowsOf(game).incoming.size).toBe(0)
      }
    } finally { offline.destroy() }
  } finally { sim.destroy() }
})

test('короткая линия, малый заказ, резерв и фильтр оставляют машину свободной', () => {
  for (const [distance, target, reserve, filter] of [[10, 100, 0, false], [60, 30, 0, false], [60, 100, 70, false], [60, 100, 0, true]] as const) {
    const { sim, truck, station } = line(distance, target, reserve)
    try {
      if (filter) sim.world.get(truck, Hauler)!.filter = ['parts']
      sim.advance(sim.time.step)
      expect(sim.world.get(truck, Hauler)!.amount).toBe(0)
      expect(flowsOf(sim).incoming.get(station)?.metal).toBe(5)
    } finally { sim.destroy() }
  }
})

test('станции запроса не отдают друг другу заказанный запас', () => {
  const { sim, buildings: [full, empty] } = base(['requestStation', 'requestStation'])
  sim.send(1, { type: 'want', buildings: [full, empty], resource: 'metal', amount: 50 })
  sim.world.get(full, Inventory)!.items.metal = 50
  seconds(sim, 30)
  expect(amount(sim, full, 'metal')).toBeCloseTo(50)
  expect(amount(sim, empty, 'metal')).toBe(0)
})

test('заказ: не больше склада всем грузом вместе, без руды, только свои станции', () => {
  const { sim, buildings: [station, yard] } = base(['requestStation', 'metalYard'], false)
  const capacity = sim.world.get(station, Inventory)!.capacity
  const wanted = () => sim.world.get(station, Wanted)!.items
  expect(apply(sim, 1, { type: 'want', buildings: [station], resource: 'metal', amount: 70 })).toBe(true)
  apply(sim, 1, { type: 'want', buildings: [station], resource: 'ammo', amount: 1e9 })
  expect(wanted()).toEqual({ metal: 70, ammo: capacity - 70 })
  apply(sim, 1, { type: 'want', buildings: [station], resource: 'metal', amount: 0 })
  expect(wanted()).toEqual({ ammo: capacity - 70 })
  expect(apply(sim, 1, { type: 'want', buildings: [station], resource: 'metalOre', amount: 10 })).toBe(false)
  expect(apply(sim, 1, { type: 'want', buildings: [yard], resource: 'metal', amount: 10 })).toBe(false)
  expect(apply(sim, 2, { type: 'want', buildings: [station], resource: 'metal', amount: 10 })).toBe(false)
})

test('юниты в кругах станции запроса пополняют магазины из её запаса', () => {
  const { sim, buildings: [station], x, y } = base(['requestStation'], false)
  sim.send(1, { type: 'want', buildings: [station], resource: 'ammo', amount: 100 })
  sim.world.get(station, Inventory)!.items.ammo = 100
  const tank = spawnUnit(sim, 'tank', 1, x + 11, y + 3)
  sim.world.get(tank, Magazine)!.ammo = 0
  seconds(sim, 10)
  expect(sim.world.get(tank, Magazine)!.ammo).toBeCloseTo(magazineOf('tank'))
  expect(amount(sim, station, 'ammo')).toBeCloseTo(100 - magazineOf('tank'))
})

test('кнопки заказа: груз, потом количество шагами, не больше склада за вычетом других заказов', async () => {
  const { commandsOf } = await import('@kharos/web/ui/commands/pages')
  type Deal = NonNullable<Parameters<typeof commandsOf>[3]>
  const request = { buildings: [5], goods: ['metal', 'ammo'], wanted: { ammo: 60 }, have: { ammo: 20 }, capacity: 100 }
  const state = { request, credits: 0, units: [], building: 'requestStation' } as unknown as Parameters<typeof commandsOf>[0]
  let deal = null as Deal | null
  const sent: unknown[] = []
  const nothing = () => {}
  const actions = { send: (command: unknown) => void sent.push(command), place: nothing, pave: nothing, route: nothing, serve: nothing, patrol: nothing, aim: nothing, deploy: nothing, draft: nothing, tech: nothing, open: nothing, pick: (next: Deal | null) => void (deal = next) } as unknown as Parameters<typeof commandsOf>[2]
  const grid = () => commandsOf(state, 'request', actions, deal)
  expect(commandsOf(state, 'root', actions)[0]).toMatchObject({ label: 'Заказ: 1', active: true })
  expect(grid().find((slot) => slot?.label === 'Боеприпасы ×60')).toBeDefined()
  grid().find((slot) => slot?.label === 'Металл')!.run()
  expect(deal).toEqual({ resource: 'metal', amount: 0 })
  expect(grid()[4]).toMatchObject({ label: '−10', disabled: true })
  grid()[1]!.run()
  grid()[2]!.run()
  expect(sent).toEqual([
    { type: 'want', buildings: [5], resource: 'metal', amount: 40 },
    { type: 'want', buildings: [5], resource: 'metal', amount: 40 },
  ])
})
