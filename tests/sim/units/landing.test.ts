import { expect, test } from 'bun:test'
import { DEFAULT_CONFIG } from '@kharos/engine/terrain'
import { createSim } from '@kharos/sim'
import { placeBuilding } from '@kharos/sim/base'
import { Airlift, Hauler, Inventory, Landing, Path, Position, Unit } from '@kharos/sim/components'
import { apply } from '@kharos/sim/orders'
import { flies, isWalkable, landingMode, spawnUnit, UNIT_TYPES, unitSpec } from '@kharos/sim/units'
import { throughJson } from '../../fixtures/throughJson'
import { seconds, TICK, until } from '../../fixtures/time'

const field = () => createSim({ size: 96, fog: false, generator: { ...DEFAULT_CONFIG, blank: true }, rules: { techTree: false } })
const land = (units: number[], landed = true) => ({ type: 'land' as const, units, landed })

for (const type of UNIT_TYPES.filter(flies)) {
  test(type + ' садится, сохраняет высоту при загрузке, взлетает перед движением', () => {
    const sim = field()
    try {
      const id = spawnUnit(sim, type, 1, 0, 0)
      sim.send(1, land([id]))
      seconds(sim, 0.5)
      expect(sim.world.get(id, Landing)?.height).toBeCloseTo(0.5)
      const copy = createSim(throughJson(sim.save()))
      try {
        for (const game of [sim, copy]) {
          seconds(game, 0.5)
          expect(landingMode(game, 1, id)).toBe('landed')
          game.send(1, { type: 'stop', units: [id] })
          seconds(game, 2)
          expect(game.world.get(id, Landing)?.height).toBe(0)
          game.send(1, { type: 'move', units: [id], x: 8, y: 0 })
          seconds(game, 0.5)
          expect(landingMode(game, 1, id)).toBe('rising')
          expect(game.world.get(id, Position)?.x).toBe(0.5)
          expect(apply(game, 1, land([id], false))).toBe(false)
          until(game, () => !game.world.has(id, Path), 6)
          expect(landingMode(game, 1, id)).toBe('air')
          expect(game.world.get(id, Position)!.x).toBeGreaterThan(8)
        }
      } finally { copy.destroy() }
    } finally { sim.destroy() }
  })
}

test('группа над зданием выбирает разные свободные места, остальные участники сохраняют приказы', () => {
  const sim = field()
  try {
    const { world } = sim
    placeBuilding(world, 'command', 0, 0, 1)
    const a = spawnUnit(sim, 'airTransport', 1, 0, 1)
    const b = spawnUnit(sim, 'airTruck', 1, 2, 1)
    const truck = spawnUnit(sim, 'truck', 1, -1, 1)
    const foreign = spawnUnit(sim, 'airTruck', 2, 12, 12)
    expect(apply(sim, 1, land([truck, foreign]))).toBe(false)
    sim.send(1, land([a, b, truck, a, foreign]))
    sim.advance(TICK)
    expect(landingMode(sim, 1, a)).toBe('approach')
    expect(world.has(foreign, Landing)).toBe(false)
    expect(world.has(truck, Landing)).toBe(false)
    until(sim, () => [a, b].every(id => landingMode(sim, 1, id) === 'landed'), 8)
    for (const id of [a, b]) {
      const at = world.get(id, Position)!
      expect(isWalkable(sim, Math.floor(at.x), Math.floor(at.y))).toBe(true)
      for (const other of [a, b, truck]) {
        if (other === id) continue
        const pos = world.get(other, Position)!
        const radius = (i: typeof id) => unitSpec(world.get(i, Unit)!.type).radius
        expect(Math.hypot(pos.x - at.x, pos.y - at.y)).toBeGreaterThanOrEqual(radius(id) + radius(other))
      }
    }
  } finally { sim.destroy() }
})

test('площадку заняли при снижении — борт снова набирает высоту, груз остаётся', () => {
  const sim = field()
  try {
    const id = spawnUnit(sim, 'airTransport', 1, 0, 0)
    sim.world.get(id, Inventory)!.items.metal = 25
    sim.send(1, land([id]))
    seconds(sim, 0.5)
    spawnUnit(sim, 'builder', 1, 0, 0)
    seconds(sim, 0.5)
    expect(landingMode(sim, 1, id)).toBe('rising')
    seconds(sim, 1)
    expect(landingMode(sim, 1, id)).toBe('air')
    expect(sim.world.get(id, Inventory)?.items.metal).toBe(25)
  } finally { sim.destroy() }
})

test('невозможная посадка не сбрасывает движение, командой взлёта можно прервать снижение', () => {
  const sim = field()
  try {
    const id = spawnUnit(sim, 'drone', 1, 0, 0)
    for (let x = -6; x <= 6; x += 3) for (let y = -6; y <= 6; y += 3) placeBuilding(sim.world, 'command', x, y, 1)
    sim.send(1, { type: 'move', units: [id], x: 18, y: 0 })
    sim.advance(TICK)
    expect(apply(sim, 1, land([id]))).toBe(false)
    expect(sim.world.has(id, Path)).toBe(true)
    until(sim, () => !sim.world.has(id, Path), 8)
    sim.send(1, land([id]))
    seconds(sim, 0.4)
    sim.send(1, land([id], false))
    seconds(sim, 0.4)
    expect(landingMode(sim, 1, id)).toBe('air')
  } finally { sim.destroy() }
})

test('грузовой борт ждёт на земле, после назначения на линию взлетает и везёт', () => {
  const sim = field()
  try {
    const { world } = sim
    const id = spawnUnit(sim, 'airTruck', 1, 0, 0)
    const from = placeBuilding(world, 'requestStation', -5, 0, 1)
    const to = placeBuilding(world, 'requestStation', 9, 0, 1)
    world.get(from, Inventory)!.items.metalOre = 50
    sim.send(1, land([id]))
    sim.send(1, { type: 'linkSupply', from, to })
    seconds(sim, 5)
    expect(world.get(id, Hauler)?.from).toBe(-1)
    expect(world.get(from, Inventory)?.items.metalOre).toBe(50)
    sim.send(1, { type: 'linkSupply', from, to, trucks: [id] })
    seconds(sim, 0.5)
    expect(landingMode(sim, 1, id)).toBe('rising')
    until(sim, () => !!world.get(to, Inventory)?.items.metalOre, 15)
  } finally { sim.destroy() }
})

test('припаркованный самолёт взлетает для переправы, во время рейса ручная посадка закрыта', () => {
  const sim = field()
  try {
    const plane = spawnUnit(sim, 'airTransport', 1, 0, 0)
    const builder = spawnUnit(sim, 'builder', 1, -2, 0)
    sim.send(1, land([plane]))
    seconds(sim, 2)
    sim.send(1, { type: 'airlift', plane, units: [builder], x: 12, y: 1 })
    seconds(sim, 0.5)
    expect(sim.world.get(plane, Landing)?.height).toBeCloseTo(0.5)
    expect(sim.world.get(plane, Airlift)?.aboard).toEqual([])
    expect(apply(sim, 1, land([plane]))).toBe(false)
    until(sim, () => !sim.world.has(plane, Airlift), 12)
    expect(sim.world.get(builder, Position)!.x).toBeGreaterThan(10)
  } finally { sim.destroy() }
})

test('сотня транспортных самолётов садится в тесном строю среди 50 препятствий', () => {
  const sim = field()
  try {
    const { world } = sim
    const planes = []
    for (let x = -15; x < 15; x += 3) {
      for (let y = -15; y < 15; y += 3) {
        planes.push(spawnUnit(sim, 'airTransport', 1, x, y))
        if ((x + y) % 6 === 0) placeBuilding(world, 'wall', x, y, 1)
      }
    }
    sim.send(1, land(planes))
    seconds(sim, 10)
    const positions = planes.map(id => {
      expect(landingMode(sim, 1, id)).toBe('landed')
      const { x, y } = world.get(id, Position)!
      return { x, y }
    })
    let minimum = Infinity
    for (const a of positions) for (const b of positions) {
      if (a !== b) minimum = Math.min(minimum, Math.hypot(a.x - b.x, a.y - b.y))
    }
    expect(minimum).toBeGreaterThanOrEqual(2 * unitSpec('airTransport').radius)
    sim.send(1, land(planes, false))
    seconds(sim, 1)
    expect(world.count(Landing)).toBe(0)
  } finally { sim.destroy() }
})
