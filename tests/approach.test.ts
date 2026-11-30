import { expect, test } from 'bun:test'
import { DEFAULT_CONFIG } from '@kharos/engine/terrain'
import { amountOf, createSim } from '@kharos/sim'
import { placeBuilding } from '@kharos/sim/buildings'
import { Beam, Hauler, Inventory, Path } from '@kharos/sim/components'
import { seekBeam } from '@kharos/sim/hauling'
import { approach, beamFor } from '@kharos/sim/inventory'
import { SEARCH_LIMIT, searchedTiles } from '@kharos/sim/path'
import { spawnUnit } from '@kharos/sim/units'

test('из двух подходящих лучей работает дальний, при равном радиусе — луч отправителя', () => {
  const sim = createSim({ generator: DEFAULT_CONFIG, size: 32 })
  const { world } = sim
  const from = world.spawn(Inventory(), Beam({ radius: 3 }))
  const to = world.spawn(Inventory(), Beam({ radius: 3 }))
  expect(beamFor(sim, from, to)).toBe(from)
  world.set(to, Beam, { radius: 4 })
  expect(beamFor(sim, from, to)).toBe(to)
  world.set(to, Beam, { take: false })
  expect(beamFor(sim, from, to)).toBe(from)
  world.set(from, Beam, { give: false })
  expect(beamFor(sim, from, to)).toBeUndefined()
})

test('грузовик едет к зданию дальше окна поиска пути: путь до края окна, остальное — на ходу', () => {
  const sim = createSim({ generator: { ...DEFAULT_CONFIG, blank: true }, size: 1024 })
  const building = placeBuilding(sim.world, 'metalYard', 200, 0, 1)
  const truck = spawnUnit(sim, 'truck', 1, -150, 0)
  sim.world.get(truck, Inventory)!.items.metal = 5
  sim.send(1, { type: 'carry', units: [truck], from: -1, to: building, resource: 'metal', amount: 5 })
  for (let tick = 0; tick < 3600 && amountOf(sim.world.get(building, Inventory)!, 'metal') < 5; tick++) sim.advance(sim.time.step)
  expect(amountOf(sim.world.get(building, Inventory)!, 'metal')).toBeCloseTo(5)
})

test('места в замкнутом кармане между зданиями грузовик не пробует: подъезжает с открытой стороны', () => {
  const sim = createSim({ generator: { ...DEFAULT_CONFIG, blank: true }, size: 256 })
  const building = placeBuilding(sim.world, 'blockPlant', 0, 0, 1)
  placeBuilding(sim.world, 'blockPlant', 0, 2, 1)
  // Карман x = -1, y = 0…3: слева, сверху и снизу — склады, справа — заводы. Он ближе к грузовику, чем открытая сторона.
  for (let x = -2; x <= 3; x++) placeBuilding(sim.world, 'khariteVault', x, -1, 1)
  for (let y = 0; y <= 4; y++) placeBuilding(sim.world, 'khariteVault', -2, y, 1)
  placeBuilding(sim.world, 'khariteVault', -1, 4, 1)
  const truck = spawnUnit(sim, 'truck', 1, -10, 1)
  expect(approach(sim, truck, building, 2)).toBe(true)
  const { goalX, goalY } = sim.world.get(truck, Path)!
  expect(goalX === -1 && goalY >= 0 && goalY <= 3).toBe(false)
})

test('подъезд к зданию за кольцом труб не съедает тик: за тик грузовики осматривают не больше нормы', () => {
  const sim = createSim({ generator: { ...DEFAULT_CONFIG, blank: true }, size: 512 })
  const building = placeBuilding(sim.world, 'metalYard', 0, 0, 1)
  // Кольцо труб вокруг склада: внутри места хватает, снаружи — вся карта, и поиск пути обходит её всю.
  for (let i = -10; i <= 12; i++) {
    for (const [x, y] of [[i, -10], [i, 12], [-10, i], [12, i]]) placeBuilding(sim.world, 'pipe', x, y, 1)
  }
  const trucks = [-30, -40, -50].map((x) => spawnUnit(sim, 'truck', 1, x, 0))
  const before = searchedTiles()
  for (const truck of trucks) seekBeam(sim, truck, building, beamFor(sim, truck, building))
  // Счётчик поиска пути учитывает и тайл, на котором поиск остановился.
  expect(searchedTiles() - before).toBeLessThanOrEqual(SEARCH_LIMIT + 1)
  // Первый искал и промахнулся; остальным не хватило нормы — они ищут в свою следующую очередь, без промаха.
  expect(trucks.map((truck) => sim.world.get(truck, Hauler)!.misses)).toEqual([1, 0, 0])
})

test('массовый запрос подъездов откладывает лишние поиски без ложной отметки недоступности', () => {
  const sim = createSim({ generator: { ...DEFAULT_CONFIG, blank: true }, size: 128 })
  const { world } = sim
  const jobs = Array.from({ length: 100 }, (_, i) => {
    const x = -56 + (i % 10) * 11
    const y = -56 + Math.floor(i / 10) * 11
    return { building: placeBuilding(world, 'metalYard', x, y, 1), truck: spawnUnit(sim, 'truck', 1, x - 4, y) }
  })
  const seek = ({ truck, building }: typeof jobs[number]) => seekBeam(sim, truck, building, beamFor(sim, truck, building))
  jobs.forEach(seek)
  const deferred = jobs.filter(({ truck }) => !world.has(truck, Path))
  expect(deferred.length).toBeGreaterThan(0)
  expect(deferred.length).toBeLessThan(jobs.length)
  expect(jobs.every(({ truck }) => world.get(truck, Hauler)!.misses === 0)).toBe(true)
  sim.advance(sim.time.step)
  deferred.forEach(seek)
  expect(deferred.every(({ truck }) => world.has(truck, Path))).toBe(true)
})
