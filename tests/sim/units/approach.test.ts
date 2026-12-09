import { expect, test } from 'bun:test'
import { DEFAULT_CONFIG } from '@kharos/engine/terrain'
import { createSim } from '@kharos/sim'
import { placeBuilding } from '@kharos/sim/base'
import { Beam, Hauler, Inventory, Path, Position } from '@kharos/sim/components'
import { amountOf, approach, beamFor } from '@kharos/sim/economy'
import { seekBeam } from '@kharos/sim/logistics'
import { SEARCH_LIMIT, searchCut, searchedTiles, spawnUnit, withSearchQuota } from '@kharos/sim/units'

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

test('дальние рейсы в обе стороны получают участок пути после короткого поиска в том же тике', () => {
  const sim = createSim({ generator: { ...DEFAULT_CONFIG, blank: true }, size: 1024 })
  try {
    const { world } = sim
    const before = searchedTiles()
    for (const [from, to, y] of [[0, 10, 0], [-400, 400, -20], [400, -400, 20]]) {
      const building = placeBuilding(world, 'metalYard', to, y, 1)
      const truck = spawnUnit(sim, 'truck', 1, from, y)
      seekBeam(sim, truck, building, beamFor(sim, truck, building))
      const path = world.get(truck, Path)
      expect(path?.interaction).toBe(true)
      expect(Math.abs(path!.goalX - to)).toBeLessThan(6)
      const end = path!.points.at(-2)!
      expect(Math.abs(end - to)).toBeLessThan(Math.abs(from - to))
      if (from) expect(Math.abs(end - to)).toBeGreaterThan(500)
      expect(world.get(truck, Hauler)!.misses).toBe(0)
    }
    expect(searchedTiles() - before).toBeLessThan(SEARCH_LIMIT)
  } finally { sim.destroy() }
})

test('если в окно попадает только край подъезда, грузовик едет сразу к нему с обеих сторон', () => {
  const sim = createSim({ generator: { ...DEFAULT_CONFIG, blank: true }, size: 1024, rules: { vehicleSand: 0 } })
  try {
    const { world } = sim
    // У склада шириной три тайла первая доступная точка с каждой стороны попадает ровно на край окна.
    for (const [x, y, end] of [[257, 10, 255], [-260, -10, -256]]) {
      const building = placeBuilding(world, 'metalYard', x, y, 1)
      const truck = spawnUnit(sim, 'truck', 1, 0, y)
      expect(approach(sim, truck, building, 2)).toBe(true)
      const path = world.get(truck, Path)!
      expect(path.goalX).toBe(end)
      expect(path.points.at(-2)).toBe(end + 0.5)
    }
  } finally { sim.destroy() }
})

test('дальний рейс ждёт при обрыве поиска и объезжает преграду после восстановления нормы', () => {
  const sim = createSim({ generator: { ...DEFAULT_CONFIG, blank: true }, size: 1024 })
  try {
    const { world } = sim
    const building = placeBuilding(world, 'metalYard', 400, 0, 1)
    const truck = spawnUnit(sim, 'truck', 1, 0, 0)
    for (let y = -5; y <= 5; y++) placeBuilding(world, 'pipe', 8, y, 1)
    const start = { ...world.get(truck, Position)! }
    expect(withSearchQuota(4, () => approach(sim, truck, building, 2))).toBe(false)
    expect(searchCut()).toBe(true)
    expect(world.has(truck, Path)).toBe(false)
    expect(world.get(truck, Position)).toEqual(start)
    expect(approach(sim, truck, building, 2)).toBe(true)
    const path = world.get(truck, Path)!
    expect(path.points.some((v, i) => i % 2 === 1 && (v < -5 || v > 6))).toBe(true)
    expect(path.points.at(-2)!).toBeGreaterThan(8)
  } finally { sim.destroy() }
})

test('грузовик едет к зданию дальше окна поиска пути и доставляет груз за несколько участков', () => {
  const sim = createSim({ generator: { ...DEFAULT_CONFIG, blank: true }, size: 1024 })
  const building = placeBuilding(sim.world, 'metalYard', 200, 0, 1)
  const truck = spawnUnit(sim, 'truck', 1, -150, 0)
  sim.world.get(truck, Inventory)!.items.metal = 5
  sim.send(1, { type: 'carry', units: [truck], from: -1, to: building, resource: 'metal', amount: 5 })
  for (let tick = 0; tick < 3600 && amountOf(sim.world.get(building, Inventory)!, 'metal') < 5; tick++) sim.advance(sim.time.step)
  expect(amountOf(sim.world.get(building, Inventory)!, 'metal')).toBeCloseTo(5)
})

test('грузовик объезжает занятое место у склада и возвращается к нему после освобождения', () => {
  const sim = createSim({ generator: { ...DEFAULT_CONFIG, blank: true }, size: 128 })
  try {
    const { world } = sim
    const building = placeBuilding(world, 'metalYard', 9, -8, 1)
    const truck = spawnUnit(sim, 'truck', 1, -24, -8)
    const destination = () => {
      expect(approach(sim, truck, building, 2)).toBe(true)
      const { goalX, goalY } = world.get(truck, Path)!
      return [goalX, goalY]
    }
    const first = destination()
    const blocker = spawnUnit(sim, 'tank', 2, first[0], first[1])
    expect(destination()).not.toEqual(first)
    world.destroy(blocker)
    expect(destination()).toEqual(first)
  } finally { sim.destroy() }
})

// В первом случае сосед стоит в самой точке подъезда. В остальных его центр в ячейке слева,
// но корпус перекрывает точку справа от границы полосы.
test.each([[-8, 0], [-256, 0.6], [0, 0.6], [256, 0.6]])('у границы x = %i грузовики учитывают занятость каждый на своей высоте', (x, offset) => {
  const sim = createSim({ generator: { ...DEFAULT_CONFIG, blank: true }, size: 1024 })
  try {
    const { world } = sim
    const building = placeBuilding(world, 'metalYard', x + 2, -8, 1)
    const ground = spawnUnit(sim, 'truck', 1, x - 16, -8)
    const air = spawnUnit(sim, 'airTruck', 1, x - 16, -8)
    const goal = (truck: typeof ground) => {
      expect(approach(sim, truck, building, 2)).toBe(true)
      const { goalX, goalY } = world.get(truck, Path)!
      return [goalX, goalY]
    }
    const spot = goal(ground)
    expect(spot).toEqual([x, -8])
    expect(goal(air)).toEqual(spot)
    const blocker = spawnUnit(sim, 'tank', 2, x - offset, -8)
    expect(goal(ground)).not.toEqual(spot)
    expect(goal(air)).toEqual(spot)
    world.destroy(blocker)
    spawnUnit(sim, 'drone', 2, x - offset, -8)
    expect(goal(ground)).toEqual(spot)
    expect(goal(air)).not.toEqual(spot)
  } finally { sim.destroy() }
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
