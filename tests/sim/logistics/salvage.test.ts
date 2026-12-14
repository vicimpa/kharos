import { expect, test } from 'bun:test'
import { DEFAULT_CONFIG } from '@kharos/engine/terrain'
import { createSim } from '@kharos/sim'
import { placeBuilding } from '@kharos/sim/base'
import { Burst, Drop, Hauler, Inventory, Path, Position } from '@kharos/sim/components'
import { amountOf, put } from '@kharos/sim/economy'
import { dropAt, dropItems, flowsOf, salvagePlan, SCRAP_SECONDS } from '@kharos/sim/logistics'
import { apply } from '@kharos/sim/orders'
import { spawnUnit } from '@kharos/sim/units'
import { throughJson } from '../../fixtures/throughJson'
import { seconds, TICK, until } from '../../fixtures/time'

function field(fog = false) {
  const sim = createSim({ size: 96, fog, generator: { ...DEFAULT_CONFIG, blank: true }, rules: { techTree: false, protection: 0 } })
  const { world } = sim
  const yard = placeBuilding(world, 'metalYard', -18, 0, 1)
  const truck = spawnUnit(sim, 'truck', 1, -14, 0)
  return { sim, world, yard, truck }
}

test('металл остова стареет отдельно от настоящего груза, база и самоликвидация не дают металла', () => {
  const { sim, world } = field()
  try {
    const vehicle = spawnUnit(sim, 'heavyTruck', 2, 20, 0)
    put(world.get(vehicle, Inventory)!, 'metal', 7)
    put(world.get(vehicle, Inventory)!, 'silicon', 4)
    spawnUnit(sim, 'mcv', 2, 20, 2)
    const scuttled = spawnUnit(sim, 'tank', 1, 25, 0)
    sim.send(1, { type: 'scuttle', units: [scuttled] })
    world.spawn(Position({ x: 20.5, y: 1 }), Burst({ damage: 3000, radius: 3, core: 3 }))
    sim.advance(TICK)
    expect(world.alive(scuttled)).toBe(false)
    expect(world.alive(vehicle)).toBe(false)
    expect(world.count(Drop)).toBe(1)
    const id = dropAt(sim, 20, 0)!
    const crate = world.get(id, Inventory)!
    expect(crate.items).toMatchObject({ metal: 10, silicon: 4 })
    crate.items.silicon = 1
    crate.items.metal = 9
    dropItems(sim, 20, 0, { metal: 2 })
    seconds(sim, SCRAP_SECONDS + 1)
    expect(crate.items).toMatchObject({ metal: 9, silicon: 1 })
    expect(world.get(id, Drop)?.expires).toBe(0)
  } finally { sim.destroy() }
})

test('за один рейс грузовик забирает несколько куч по фильтру, возобновляет сбор после загрузки', () => {
  const { sim, truck, world, yard } = field()
  try {
    dropItems(sim, 12, 0, { metal: 5, silicon: 5 })
    dropItems(sim, 14, 1, { metal: 4 })
    dropItems(sim, 19, -1, { metal: 6 })
    dropItems(sim, 27, 0, { metal: 3 })
    sim.send(1, { type: 'filter', units: [truck], goods: ['metal'] })
    sim.send(1, { type: 'salvage', units: [truck], x: 16, y: 0 })
    until(sim, () => amountOf(world.get(truck, Inventory)!, 'metal') >= 5, 15)
    const copy = createSim(throughJson(sim.save()))
    try {
      for (const game of [sim, copy]) {
        const { world } = game
        const cargo = world.get(truck, Inventory)!
        until(game, () => amountOf(cargo, 'metal') >= 15, 8)
        expect(amountOf(world.get(yard, Inventory)!, 'metal')).toBe(0)
        expect(amountOf(cargo, 'silicon')).toBe(0)
        until(game, () => !world.get(truck, Hauler)!.salvage, 20)
        expect(amountOf(world.get(yard, Inventory)!, 'metal')).toBe(15)
        expect(world.count(Drop)).toBe(2)
        expect(dropAt(game, 27, 0)).toBeDefined()
      }
      expect(copy.world.get(truck, Position)).toEqual(world.get(truck, Position))
    } finally { copy.destroy() }
  } finally { sim.destroy() }
})

test('две машины делят сбор и не обещают складу лишнего, потерянный склад заменяют', () => {
  const { sim, truck, world, yard } = field()
  try {
    const second = spawnUnit(sim, 'truck', 1, -14, 2)
    const stock = world.get(yard, Inventory)!
    put(stock, 'metal', stock.capacity - 10)
    const one = dropItems(sim, 12, 0, { metal: 6 })!
    const two = dropItems(sim, 19, 0, { metal: 9 })!
    sim.send(1, { type: 'salvage', units: [truck, second], x: 15, y: 0 })
    seconds(sim, 1)
    const flows = flowsOf(sim)
    expect(flows.incoming.get(yard)?.metal).toBe(10)
    expect(flows.outgoing.get(one)?.metal).toBe(6)
    expect(flows.outgoing.get(two)?.metal).toBe(4)
    until(sim, () => world.get(truck, Hauler)!.full, 20)
    world.destroy(yard)
    const next = placeBuilding(world, 'metalYard', -15, 7, 1)
    until(sim, () => amountOf(world.get(next, Inventory)!, 'metal') === 15, 70)
    expect(world.count(Drop)).toBe(0)
  } finally { sim.destroy() }
})

test('приказ сбора под туманом не снимает маршрут, видимые грузы остаются доступны обеим сторонам', () => {
  const { sim, world, truck } = field(true)
  try {
    const foreign = spawnUnit(sim, 'truck', 2, 22, 1)
    dropItems(sim, 20, 0, { metal: 4 })
    seconds(sim, 1)
    const order = { type: 'salvage' as const, units: [truck, foreign], x: 20, y: 0 }
    expect(salvagePlan(sim, 1, order.units, 20, 0).piles).toHaveLength(0)
    expect(salvagePlan(sim, 2, order.units, 20, 0).piles).toHaveLength(1)
    apply(sim, 1, { type: 'move', units: [truck], x: -5, y: -3 })
    expect(apply(sim, 1, order)).toBe(false)
    expect(world.has(truck, Path)).toBe(true)
    spawnUnit(sim, 'drone', 1, 20, 0)
    seconds(sim, 1)
    expect(apply(sim, 1, { ...order, x: 20.2 })).toBe(false)
    expect(apply(sim, 1, order)).toBe(true)
    expect(world.get(foreign, Hauler)!.salvage).toBeUndefined()
    sim.send(1, { type: 'stop', units: [truck] })
    sim.advance(TICK)
    expect(world.get(truck, Hauler)!.salvage).toBeUndefined()
  } finally { sim.destroy() }
})

test('соперник не бронирует ничей груз издалека, металл достаётся первому прибывшему', () => {
  const { sim, truck, world, yard } = field()
  try {
    const rival = placeBuilding(world, 'metalYard', 21, 0, 2)
    const closer = spawnUnit(sim, 'truck', 2, 17, 0)
    dropItems(sim, 12, 0, { metal: 5 })
    sim.send(1, { type: 'salvage', units: [truck], x: 12, y: 0 })
    seconds(sim, 1)
    sim.send(2, { type: 'salvage', units: [closer], x: 12, y: 0 })
    seconds(sim, 20)
    expect(amountOf(world.get(rival, Inventory)!, 'metal')).toBe(5)
    expect(amountOf(world.get(yard, Inventory)!, 'metal')).toBe(0)
    expect(world.count(Drop)).toBe(0)
    expect(world.get(truck, Hauler)?.salvage).toBeUndefined()
  } finally { sim.destroy() }
})

test('подсветка и приказ учитывают фильтры, исключённая машина сохраняет путь и очередь', () => {
  const { sim, truck, world } = field()
  try {
    const other = spawnUnit(sim, 'truck', 1, -14, 3)
    const metal = dropItems(sim, 12, 0, { metal: 5 })!
    dropItems(sim, 13, 1, { silicon: 2 })
    apply(sim, 1, { type: 'filter', units: [truck], goods: ['metal'] })
    apply(sim, 1, { type: 'filter', units: [other], goods: ['batteries'] })
    apply(sim, 1, { type: 'move', units: [other], x: -4, y: 3 })
    apply(sim, 1, { type: 'move', units: [other], x: -6, y: 5, queue: true })
    const units = [truck, other, truck]
    expect(salvagePlan(sim, 1, units, 14, 0)).toEqual({ trucks: [truck], piles: [metal] })
    expect(apply(sim, 1, { type: 'salvage', units, x: 14, y: 0 })).toBe(true)
    expect(world.has(other, Path)).toBe(true)
    seconds(sim, 10)
    expect(world.get(other, Position)).toMatchObject({ x: -5.5, y: 5.5 })
  } finally { sim.destroy() }
})

test('старое сохранение с пустым компонентом Drop сохраняет обычный металл без срока', () => {
  const { sim, truck } = field()
  try {
    const id = dropItems(sim, 18, 3, { metal: 3 })!
    const save = sim.save()
    save.world.entities.find(([entity]) => entity === id)![1].Drop = {}
    const copy = createSim(throughJson(save))
    try {
      expect(copy.world.get(id, Drop)?.expires).toBe(0)
      expect(copy.world.get(truck, Hauler)?.salvage).toBeUndefined()
      seconds(copy, SCRAP_SECONDS + 1)
      expect(amountOf(copy.world.get(id, Inventory)!, 'metal')).toBe(3)
    } finally { copy.destroy() }
  } finally { sim.destroy() }
})
