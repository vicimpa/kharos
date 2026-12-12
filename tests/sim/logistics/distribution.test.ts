import { expect, test } from 'bun:test'
import type { Entity } from '@kharos/engine/ecs'
import { DEFAULT_CONFIG } from '@kharos/engine/terrain'
import { createSim, type Sim } from '@kharos/sim'
import { placeBuilding } from '@kharos/sim/base'
import { Batch, Collection, Hauler, Inventory, SupplyLine } from '@kharos/sim/components'
import { addCredits, amountOf, type Good } from '@kharos/sim/economy'
import { collectionStatus, connectAll, flowsOf, lineStatus, requestsOf } from '@kharos/sim/logistics'
import { apply } from '@kharos/sim/orders'
import { addDeposit } from '@kharos/sim/terrain'
import { spawnUnit } from '@kharos/sim/units'
import { throughJson } from '../../fixtures/throughJson'
import { TICK, seconds, until } from '../../fixtures/time'

function district() {
  const sim = createSim({ size: 256, fog: false, generator: { ...DEFAULT_CONFIG, blank: true }, rules: { techTree: false } })
  const { world } = sim
  addCredits(sim, 1, 10000)
  placeBuilding(world, 'command', -8, 0, 1)
  addDeposit(sim, { kind: 'metal', x: 0, y: 0, reserve: 1000 })
  const mine = placeBuilding(world, 'mine', 0, 0, 1)
  const north = placeBuilding(world, 'requestStation', 10, 0, 1)
  const base = placeBuilding(world, 'requestStation', 40, 0, 1)
  const truck = () => spawnUnit(sim, 'truck', 1, 1, 4)
  const collect = (station: number = north) => sim.send(1, { type: 'collect', mines: [mine], station })
  return { sim, world, mine, north, base, truck, collect }
}

function stock(sim: Sim, place: Entity, resource: Good = 'metalOre') {
  return amountOf(sim.world.get(place, Inventory)!, resource)
}

for (const mode of ['труба', 'свободная машина', 'закреплённая машина']) {
  test('сначала пункт сбора, потом ближайшая плавильня — ' + mode, () => {
    const { sim, world, mine, north, truck, collect } = district()
    try {
      world.get(mine, Inventory)!.items.metalOre = 30
      const smelter = placeBuilding(world, 'smelter', 4, 0, 1)
      if (mode === 'труба') connectAll(sim, 1)
      const unit = mode === 'труба' ? undefined : truck()
      if (unit && mode === 'закреплённая машина') sim.send(1, { type: 'haul', mine, units: [unit] })
      collect()
      until(sim, () => !!flowsOf(sim).incoming.get(north)?.metalOre, 5)
      if (unit) expect(world.get(unit, Hauler)).toMatchObject({ from: mine, to: north })
      else expect([...world.query(Batch)].some(([, b]) => b.from === mine && b.to === north)).toBe(true)
      expect(stock(sim, smelter)).toBe(0)
      expect(flowsOf(sim).incoming.has(smelter)).toBe(false)
      until(sim, () => stock(sim, north) > 0, 25)
      if (mode === 'закреплённая машина') truck()
      until(sim, () => stock(sim, smelter) + stock(sim, smelter, 'metal') > 0, 50)
    } finally { sim.destroy() }
  })
}

test('три шахты без заводов делят остаток после заявки на готовый груз', () => {
  const { sim, world, mine, north } = district()
  try {
    const mines = [mine]
    for (const [kind, x] of [['silicon', -42], ['kharite', 65]] as const) {
      addDeposit(sim, { kind, x, y: 0, reserve: 250 })
      mines.push(placeBuilding(world, 'mine', x, 0, 1))
    }
    sim.send(1, { type: 'collect', mines, station: north })
    sim.send(1, { type: 'want', buildings: [north], resource: 'metal', amount: 40 })
    sim.advance(TICK)
    const demand = requestsOf(sim, 1).filter(request => request.intake)
    expect(demand.map(r => [r.resource, r.amount])).toEqual([['metalOre', 20], ['siliconOre', 20], ['khariteOre', 20]])
    for (const x of [1, -42, 65]) spawnUnit(sim, 'truck', 1, x, 3)
    seconds(sim, 160)
    for (const { resource } of demand) expect(stock(sim, north, resource)).toBeCloseTo(20)
  } finally { sim.destroy() }
})

test('поставка держит минимум, учитывает бронь, закрепление и загрузку в пути', () => {
  const { sim, world, north, base } = district()
  try {
    world.get(north, Inventory)!.items.metalOre = 85
    const ordinary = spawnUnit(sim, 'truck', 1, 11, 3)
    const big = spawnUnit(sim, 'heavyTruck', 1, 12, 3)
    sim.send(1, { type: 'linkSupply', from: north, to: base, keep: 10, target: 75, trucks: [big] })
    sim.advance(TICK)
    expect(world.get(ordinary, Hauler)!.amount).toBe(0)
    expect(world.get(big, Hauler)).toMatchObject({ from: north, to: base, amount: 75 })
    expect(flowsOf(sim).incoming.get(base)?.metalOre).toBe(75)
    seconds(sim, 8)
    const copy = createSim(throughJson(sim.save()))
    try {
      for (const game of [sim, copy]) {
        seconds(game, 35)
        expect(stock(game, base)).toBeCloseTo(75)
        expect(stock(game, north)).toBeCloseTo(10)
        expect(game.world.get(north, SupplyLine)?.trucks).toEqual([big])
      }
    } finally { copy.destroy() }
  } finally { sim.destroy() }
})

test('большая машина забирает неполную партию по истечении ожидания', () => {
  const { sim, world, north, base } = district()
  try {
    world.get(north, Inventory)!.items.khariteOre = 8
    spawnUnit(sim, 'heavyTruck', 1, 11, 3)
    sim.send(1, { type: 'linkSupply', from: north, to: base })
    seconds(sim, 15)
    expect(stock(sim, north, 'khariteOre')).toBe(8)
    seconds(sim, 40)
    expect(stock(sim, base, 'khariteOre')).toBeCloseTo(8)
  } finally { sim.destroy() }
})

test('линия готового груза работает в обратную сторону без перетягивания остатка', () => {
  const { sim, world, north, base } = district()
  try {
    world.get(north, Inventory)!.items.metalOre = 25
    world.get(base, Inventory)!.items.blocks = 35
    const truck = spawnUnit(sim, 'truck', 1, 10, 3)
    sim.send(1, { type: 'linkSupply', from: north, to: base, trucks: [truck] })
    sim.send(1, { type: 'linkSupply', from: base, to: north, resource: 'blocks', target: 20, keep: 10 })
    seconds(sim, 60)
    expect(stock(sim, north, 'blocks')).toBeCloseTo(20)
    expect(stock(sim, base, 'blocks')).toBeCloseTo(15)
    expect(stock(sim, base)).toBeCloseTo(25)
  } finally { sim.destroy() }
})

test('при потере адреса нет самовольной доставки на завод, смена адреса освобождает пустую машину', () => {
  const { sim, world, mine, north, base, collect } = district()
  try {
    const smelter = placeBuilding(world, 'smelter', 4, 0, 1)
    world.get(mine, Inventory)!.items.metalOre = 40
    const unit = spawnUnit(sim, 'truck', 1, 20, 4)
    collect()
    sim.advance(TICK)
    expect(world.get(unit, Hauler)!.to).toBe(north)
    collect(base)
    seconds(sim, 1)
    expect(world.get(unit, Hauler)!.to).toBe(base)
    world.destroy(base)
    seconds(sim, 30)
    expect(collectionStatus(sim, mine)).toBe('lost')
    expect(stock(sim, smelter)).toBe(0)
    collect(-1)
    until(sim, () => stock(sim, smelter) > 0, 35)
  } finally { sim.destroy() }
})

test('назначения проверяют владельца всей группы, пределы и циклы', () => {
  const { sim, world, mine, north, base } = district()
  try {
    const foreign = placeBuilding(world, 'mine', 12, 8, 2)
    const third = placeBuilding(world, 'requestStation', 15, 8, 1)
    expect(apply(sim, 1, { type: 'collect', mines: [mine, foreign], station: north })).toBe(false)
    expect(world.has(mine, Collection)).toBe(false)
    const line = { type: 'linkSupply', from: north, to: base } as const
    expect(apply(sim, 2, line)).toBe(false)
    expect(apply(sim, 1, { ...line, trucks: [mine] })).toBe(false)
    expect(apply(sim, 1, { ...line, target: 101 })).toBe(false)
    expect(apply(sim, 1, { ...line, keep: -1 })).toBe(false)
    expect(apply(sim, 1, line)).toBe(true)
    expect(apply(sim, 1, { ...line, from: base, to: north })).toBe(false)
    expect(apply(sim, 1, { ...line, from: base, to: third, resource: 'metalOre' })).toBe(false)
    world.destroy(base)
    expect(lineStatus(sim, north)).toBe('lost')
    expect(apply(sim, 1, { ...line, to: -1 })).toBe(true)
    expect(world.has(north, SupplyLine)).toBe(false)
  } finally { sim.destroy() }
})

test('при непрерывном подвозе металла следующая очередь за кремнием', () => {
  const { sim, world, north, base } = district()
  try {
    const source = world.get(north, Inventory)!.items
    source.metalOre = source.siliconOre = 50
    const truck = spawnUnit(sim, 'heavyTruck', 1, 11, 3)
    sim.send(1, { type: 'linkSupply', from: north, to: base, trucks: [truck] })
    until(sim, () => stock(sim, base) >= 49.999, 30)
    world.get(base, Inventory)!.items.metalOre = 0
    source.metalOre = 50
    until(sim, () => world.get(truck, Hauler)?.to === base, 5)
    expect(world.get(truck, Hauler)?.resource).toBe('siliconOre')
    until(sim, () => stock(sim, base, 'siliconOre') >= 49.999, 40)
  } finally { sim.destroy() }
})

test('после потери последней закреплённой машины поставку подхватывает свободная', () => {
  const { sim, world, north, base, truck } = district()
  try {
    const unit = truck()
    truck()
    sim.send(1, { type: 'linkSupply', from: north, to: base, trucks: [unit] })
    sim.advance(TICK)
    world.destroy(unit)
    world.get(north, Inventory)!.items.metalOre = 25
    until(sim, () => stock(sim, base) > 0, 30)
    expect(world.get(north, SupplyLine)?.trucks).toEqual([])
  } finally { sim.destroy() }
})

test('сбор останавливает обход по маршруту, но допускает разовую перевозку', () => {
  const { sim, world, mine, north, truck, collect } = district()
  try {
    const unit = truck()
    const to = placeBuilding(world, 'smelter', 4, 0, 1)
    world.get(mine, Inventory)!.items.metalOre = 40
    sim.send(1, { type: 'route', units: [unit], stops: [mine, to] })
    collect()
    seconds(sim, 15)
    expect(stock(sim, to) + stock(sim, to, 'metal')).toBe(0)
    sim.send(1, { type: 'carry', units: [unit], from: mine, to, resource: 'metalOre', amount: 10 })
    until(sim, () => stock(sim, to) > 0, 15)
    expect(world.get(mine, Collection)?.station).toBe(north)
    until(sim, () => stock(sim, north) > 0, 30)
  } finally { sim.destroy() }
})

test('закрепление за линией заменяет постоянный вывоз из шахты', () => {
  const { sim, world, mine, north, base, truck } = district()
  try {
    const unit = truck()
    world.get(north, Inventory)!.items.metalOre = 25
    sim.send(1, { type: 'haul', mine, units: [unit] })
    sim.advance(TICK)
    sim.send(1, { type: 'linkSupply', from: north, to: base, trucks: [unit] })
    until(sim, () => stock(sim, base) > 0, 30)
    expect(world.get(unit, Hauler)?.mine).toBe(-1)
  } finally { sim.destroy() }
})
