import { runFieldService } from './fieldService'
import assert from 'node:assert/strict'
import { batchLand, DEFAULT_CONFIG, setTile, Terrain } from '@kharos/engine/terrain'
import { ridgeTile } from '../playtest/ridge'
import { createSim } from '@kharos/sim'
import { canBuild, isReady, placeBuilding, type BuildingType } from '@kharos/sim/base'
import { Batch, Building, Flight, Inventory, Position, Unit } from '@kharos/sim/components'
import { addCredits, amountOf, creditsOf, economyOf, grantResearch, hasResearch, type Good, put } from '@kharos/sim/economy'
import { spawnUnit, UNITS } from '@kharos/sim/units'

// Одна и та же линия, запасы на входе и два заказа. Доставка по общей трубе, без ручной загрузки цехов.
export function aviationTrial(generators: number, restore = false) {
  const sim = createSim({ size: 96, fog: false, generator: { ...DEFAULT_CONFIG, blank: true }, rules: { techTree: false } })
  try {
    const { world, time } = sim
    addCredits(sim, 1, 2000)
    const build = (type: BuildingType, x: number) => placeBuilding(world, type, x, 0, 1)
    build('command', -19)
    for (let i = 0; i < generators; i++) build('generator', -16 + 2 * i)
    put(world.get(build('metalYard', -10), Inventory)!, 'metal', 100)
    put(world.get(build('siliconStore', -7), Inventory)!, 'silicon', 100)
    put(world.get(build('fuelTank', -5), Inventory)!, 'fuel', 120)
    const cells = build('batteryPlant', -3)
    const jet = build('kerosenePlant', -1)
    const field = build('airfield', 1)
    build('charger', 5)
    build('fuelPad', 7)
    build('keroseneTank', 9)
    for (let x = -19; x < 11; x++) placeBuilding(world, 'pipe', x, -1, 1)
    for (const building of [cells, jet]) sim.send(1, { type: 'work', building, on: true })
    for (const unit of ['drone', 'gunship'] as const) sim.send(1, { type: 'produce', producer: field, unit })
    const inventory = (good: Good) => {
      let sum = 0
      for (const [, stock] of world.query(Inventory)) sum += amountOf(stock, good)
      for (const [, batch] of world.query(Batch)) if (batch.resource === good) sum += batch.amount
      return sum
    }
    const made: Record<string, number> = {}
    const returns: Record<string, number[]> = {}
    const active = new Set<number>()
    let peak = 0
    let minute = {}
    let burned = 0
    let received = 0
    let previous = UNITS.gunship.flight!.seconds
    const tankRate = UNITS.gunship.materials!.kerosene! / previous
    const timings: number[] = []
    const round = (x: number) => Math.round(x * 100) / 100
    while (time.tick < Math.round(240 / time.step)) {
      if (restore && time.tick === Math.round(60 / time.step)) {
        for (let i = generators; i < 3; i++) build('generator', -16 + 2 * i)
      }
      const start = performance.now()
      sim.advance(time.step)
      timings.push(performance.now() - start)
      const now = round(time.tick * time.step)
      if (time.tick % 10 === 0) peak = Math.max(peak, economyOf(sim, 1).demand)
      for (const [id, flight, unit] of world.query(Flight, Unit)) {
        const { type } = unit
        if (!made[type]) {
          made[type] = now
          returns[type] = []
          sim.send(1, { type: 'patrol', units: [id], points: [24, -16, -24, -16] })
        }
        if (flight.phase === 'returning' && !active.has(id)) {
          active.add(id)
          returns[type].push(now)
        }
        if (flight.phase === 'flying') active.delete(id)
        if (type === 'gunship') {
          const change = (flight.seconds - previous) * tankRate
          burned += Math.max(0, -change)
          received += Math.max(0, change)
          previous = flight.seconds
        }
      }
      if (now === 60) minute = {
        metalUsed: round(100 - inventory('metal')), siliconUsed: round(100 - inventory('silicon')),
        fuelUsed: round(120 - inventory('fuel')), batteriesStored: round(inventory('batteries')), keroseneStored: round(inventory('kerosene')),
      }
    }
    timings.sort((a, b) => a - b)
    return { generators, restore, peak, made, returns, minute, burned: round(burned), received: round(received), p95ms: round(timings[Math.floor(0.95 * timings.length)]) }
  } finally { sim.destroy() }
}

// Развилка после стройблоков. Для обоих отрядов одинаковы склад, рабочие, сеть и цель через 25 тайлов.
function opening(unit: 'buggy' | 'drone', ridge: boolean) {
  const sim = createSim({ size: 96, fog: false, generator: { ...DEFAULT_CONFIG, blank: true }, rules: { techTree: true } })
  try {
    const { world, time } = sim
    batchLand(sim.land, () => {
      for (let y = -14; y < 14; y++) for (let x = -16; x < 36; x++) {
        const mountain = ridge && x >= 16 && x < 20 && Math.abs(y) < 10
        if (mountain) ridgeTile(sim.land, x, y)
        else setTile(sim.land, x, y, { terrain: Terrain.Rock, tier: 0, cliff: false, biome: 0 })
      }
    })
    addCredits(sim, 1, 6000)
    grantResearch(sim, 1, ['science', 'radar', 'metalFound', 'siliconFound', 'metalOre', 'siliconOre', 'blocks', 'pipes'])
    const build = (type: BuildingType, x: number, y = 0) => placeBuilding(world, type, x, y, 1)
    build('command', -4, 3)
    for (const x of [-10, -8, -6]) build('generator', x, 3)
    build('radar', 0, 3)
    build('lab', -2)
    build('siliconWorks', -13)
    put(world.get(build('metalYard', -10), Inventory)!, 'metal', 100)
    put(world.get(build('siliconStore', -7), Inventory)!, 'silicon', 100)
    put(world.get(build('blockYard', -5), Inventory)!, 'blocks', 40)
    for (let x = -13; x <= 10; x++) build('pipe', x, -1)
    spawnUnit(sim, 'truck', 1, -3, -3)
    const builders = [1, 2, 3].map(x => spawnUnit(sim, 'builder', 1, x, -3))
    const now = () => Math.round(time.tick * time.step * 100) / 100
    function wait<T>(label: string, read: () => T | undefined): T {
      while (now() < 360) {
        sim.advance(time.step)
        const result = read()
        if (result !== undefined) return result
      }
      throw new Error(`${unit} не прошёл этап «${label}» без топливного сырья`)
    }
    function construct(building: BuildingType, x: number) {
      assert.ok(canBuild(sim, 1, building, x, 0), building)
      sim.send(1, { type: 'build', building, x, y: 0, builders })
      return wait(building, () => {
        for (const [id, b] of world.query(Building)) if (b.type === building && isReady(sim, 1, id)) return id
      })
    }
    const topic = unit === 'drone' ? 'aviation' : 'vehicles'
    sim.send(1, { type: 'research', topic })
    if (unit === 'drone') {
      wait('аккумуляторы', () => hasResearch(sim, 1, 'batteries') ? true : undefined)
      sim.send(1, { type: 'work', building: construct('batteryPlant', 1), on: true })
    }
    const studied = wait(topic, () => hasResearch(sim, 1, topic) ? now() : undefined)
    const producer = construct(unit === 'drone' ? 'airfield' : 'factory', 5)
    const ready = now()
    for (let i = 0; i < 3; i++) sim.send(1, { type: 'produce', producer, unit })
    const group = wait('три машины', () => {
      const ids = []
      for (const [id, body] of world.query(Unit)) if (body.type === unit) ids.push(id)
      if (ids.length === 3) return ids
    })
    const made = now()
    sim.send(1, { type: 'move', units: group, x: 30, y: 0 })
    const arrived = wait('выход к цели', () => group.every(id => world.get(id, Position)!.x >= 28) ? now() : undefined)
    assert.ok(!hasResearch(sim, 1, 'fuelOre') && !hasResearch(sim, 1, 'kerosene'))
    return { unit, ridge, studied, ready, made, arrived, creditsLeft: creditsOf(sim, 1) }
  } finally { sim.destroy() }
}

export function runAviation() {
  runFieldService()
  for (const unit of ['buggy', 'drone'] as const) {
    const flat = opening(unit, false)
    const ridge = opening(unit, true)
    console.log(JSON.stringify(flat))
    console.log(JSON.stringify(ridge))
    assert.equal(flat.made, ridge.made)
    if (unit === 'drone') assert.equal(flat.arrived, ridge.arrived)
    else assert.ok(flat.arrived < ridge.arrived)
  }
  const normal = aviationTrial(3)
  const overloaded = aviationTrial(1)
  const restored = aviationTrial(1, true)
  for (const result of [normal, overloaded, restored]) {
    console.log(JSON.stringify(result))
    assert.ok(result.returns.drone?.length && result.returns.gunship?.length)
  }
  assert.ok(normal.made.gunship < overloaded.made.gunship)
  assert.deepEqual(restored.minute, overloaded.minute)
  assert.ok(restored.received > 0 && restored.returns.drone.length >= 2)
}
