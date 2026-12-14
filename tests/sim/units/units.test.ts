import { expect, test } from 'bun:test'
import type { Entity } from '@kharos/engine/ecs'
import { DEFAULT_CONFIG, isBuildable, terrainAt } from '@kharos/engine/terrain'
import { type Sim, createSim } from '@kharos/sim'
import { canPlace, placeBuilding } from '@kharos/sim/base'
import { Owner, Path, Position, Unit } from '@kharos/sim/components'
import {
  SEARCH_LIMIT, UNITS, type UnitType, findPath, isClear, isWalkable, orderMove, searchCut, searchedTiles,
  smoothPath, spawnStartingUnits, spawnUnit, withSearchQuota,
} from '@kharos/sim/units'
import { throughJson } from '../../fixtures/throughJson'
import { TICK } from '../../fixtures/time'

const options = { generator: DEFAULT_CONFIG, size: 1024 }

/** Карта из строк: # — стена, остальное проходимо. За краями — стена. */
function grid(...rows: string[]) {
  return (x: number, y: number) => rows[y]?.[x] !== undefined && rows[y][x] !== '#'
}

test('путь обходит стену и не режет углы', () => {
  const walkable = grid(
    '.....',
    '.###.',
    '.....',
  )
  const path = findPath(walkable, 0, 2, 4, 0)
  expect(path.slice(-2)).toEqual([4, 0])
  for (let i = 0; i < path.length; i += 2) expect(walkable(path[i], path[i + 1])).toBe(true)
  // Мимо угла стены наискось нельзя: из (3, 2) в (4, 1) только через (4, 2).
  expect(path).toEqual([1, 2, 2, 2, 3, 2, 4, 2, 4, 1, 4, 0])
})

test('путь по открытому месту идёт наискось', () => {
  const walkable = grid('....', '....', '....', '....')
  expect(findPath(walkable, 0, 0, 3, 3)).toEqual([1, 1, 2, 2, 3, 3])
  expect(findPath(walkable, 0, 0, 0, 0)).toEqual([])
})

test('диагональ требует обеих свободных сторон в текущем поиске во всех четырёх направлениях', () => {
  for (const x of [-1, 1]) for (const y of [-1, 1]) {
    const open = (tx: number, ty: number) => (tx === 0 || tx === x) && (ty === 0 || ty === y)
    expect(findPath(open, 0, 0, x, y)).toEqual([x, y])
    // В следующем поиске перекрывается то одна, то другая сторона того же угла.
    expect(findPath((tx, ty) => open(tx, ty) && !(tx === x && ty === 0), 0, 0, x, y)).toEqual([0, y, x, y])
    expect(findPath((tx, ty) => open(tx, ty) && !(tx === 0 && ty === y), 0, 0, x, y)).toEqual([x, 0, x, y])
    expect(findPath(open, 0, 0, x, y)).toEqual([x, y])
  }
})

test('при равных объездах сохраняются порядок выбора и остаток общей нормы для следующего пути', () => {
  const around = () => findPath((x, y) => Math.abs(x) <= 2 && Math.abs(y) <= 1 && (x !== 0 || y !== 0), -1, 0, 1, 0)
  const before = searchedTiles()
  withSearchQuota(13, () => {
    expect(around()).toEqual([-1, 1, 0, 1, 1, 1, 1, 0])
    expect(searchCut()).toBe(false)
    expect(searchedTiles() - before).toBe(9)
    expect(around()).toEqual([-1, 1, 0, 1, 1, 1])
    expect(searchCut()).toBe(true)
    expect(searchedTiles() - before).toBe(13)
  })
})

test('после обрыва поиска следующий юнит тратит норму только на свои тайлы', () => {
  // За два посещения остаются открытые соседи. У второго юнита из старта выхода нет.
  withSearchQuota(2, () => {
    expect(findPath(() => true, -9, 8, -5, 8)).toEqual([-8, 8, -7, 8])
    expect(searchCut()).toBe(true)
  })
  const before = searchedTiles()
  withSearchQuota(4, () => {
    expect(findPath(() => false, 32, -40, 50, -40)).toEqual([])
    expect(searchedTiles() - before).toBe(1)
    expect(findPath(grid('..'), 0, 0, 1, 0)).toEqual([1, 0])
    expect(searchedTiles() - before).toBe(3)
    expect(searchCut()).toBe(false)
  })
})

test('поиск за краем окна огибает стену через единственный проход без срезания углов', () => {
  // В окне доступны ряды до 255 включительно. Ближняя цель достижима только через ряд 256.
  const corridor = (x: number, y: number) => x >= 0 && x <= 2 && y >= 0 && y <= 256 && (x !== 1 || y === 256)
  const path = findPath(corridor, 0, 0, 2, 0)
  expect(path.slice(254 * 2, 259 * 2)).toEqual([0, 255, 0, 256, 1, 256, 2, 256, 2, 255])
  expect(path.slice(-2)).toEqual([2, 0])
})

test('к недостижимой цели путь ведёт до ближайшего тайла', () => {
  const walkable = grid(
    '..#..',
    '..#..',
    '..#..',
  )
  expect(findPath(walkable, 0, 1, 4, 1).slice(-2)).toEqual([1, 1])
  // Цель внутри стены.
  expect(findPath(walkable, 0, 1, 2, 1).slice(-2)).toEqual([1, 1])
})

test('спрямление выбрасывает лишние точки, но не ведёт сквозь стену', () => {
  const open = grid('.....', '.....', '.....')
  const tiles = findPath(open, 0, 0, 4, 2).map((value) => value + 0.5)
  expect(smoothPath(open, 0.5, 0.5, tiles)).toEqual([4.5, 2.5])

  const walled = grid(
    '.....',
    '.###.',
    '.....',
  )
  const around = findPath(walled, 0, 2, 4, 0).map((value) => value + 0.5)
  const smooth = smoothPath(walled, 0.5, 2.5, around)
  expect(smooth.slice(-2)).toEqual([4.5, 0.5])
  expect(smooth.length).toBeLessThan(around.length)
  let fromX = 0.5
  let fromY = 2.5
  for (let i = 0; i < smooth.length; i += 2) {
    expect(isClear(walled, fromX, fromY, smooth[i], smooth[i + 1])).toBe(true)
    fromX = smooth[i]
    fromY = smooth[i + 1]
  }
})

/** Симуляция со стартовым набором игрока 1 у начала мира. */
function start() {
  const sim = createSim(options)
  const units = spawnStartingUnits(sim, 1, 0, 0)
  return { sim, units }
}

const tileOf = (sim: Sim, entity: Entity) => {
  const { x, y } = sim.world.get(entity, Position)!
  return [Math.floor(x), Math.floor(y)]
}

test('стартовый набор появляется на проходимых тайлах, каждый на своём', () => {
  const { sim, units } = start()
  expect(units.map((entity) => sim.world.get(entity, Unit)!.type)).toEqual([
    'mcv', 'buggy', 'buggy', 'infantry', 'infantry', 'infantry',
  ])
  const tiles = units.map((entity) => tileOf(sim, entity))
  for (const [x, y] of tiles) expect(isWalkable(sim, x, y)).toBe(true)
  expect(new Set(tiles.map(String)).size).toBe(units.length)
})

test('юниты доходят до цели и встают на разные тайлы', () => {
  const { sim, units } = start()
  const [x, y] = tileOf(sim, units[0])
  sim.send(1, { type: 'move', units, x: x + 20, y: y + 6 })
  sim.advance(TICK)
  expect(sim.world.count(Path)).toBe(units.length)

  // С запасом: двадцать тайлов самому медленному — восемь секунд по прямой.
  for (let i = 0; i < 20 * 60 && sim.world.count(Path); i++) sim.advance(TICK)
  expect(sim.world.count(Path)).toBe(0)
  const tiles = units.map((entity) => tileOf(sim, entity))
  expect(new Set(tiles.map(String)).size).toBe(units.length)
  for (const [tileX, tileY] of tiles) {
    expect(isWalkable(sim, tileX, tileY)).toBe(true)
    expect(Math.hypot(tileX - x - 20, tileY - y - 6)).toBeLessThan(30)
  }
})

test('за тик юнит проходит не больше своей скорости и запоминает прошлое место', () => {
  const { sim, units } = start()
  const mcv = units[0]
  const [x, y] = tileOf(sim, mcv)
  sim.send(1, { type: 'move', units: [mcv], x: x + 20, y })
  sim.advance(TICK)
  let moved = 0
  for (let i = 0; i < 40; i++) {
    const before = { ...sim.world.get(mcv, Position)! }
    sim.advance(TICK)
    const after = sim.world.get(mcv, Position)!
    const unit = sim.world.get(mcv, Unit)!
    expect([unit.prevX, unit.prevY]).toEqual([before.x, before.y])
    moved = Math.hypot(after.x - before.x, after.y - before.y)
    expect(moved).toBeLessThanOrEqual(2.5 * TICK + 1e-9)
  }
  // Развернувшись к цели, машина идёт полным ходом.
  expect(moved).toBeCloseTo(2.5 * TICK, 9)
})

test('юнит поворачивает плавно: за тик не больше своей скорости поворота', () => {
  const { sim, units } = start()
  const mcv = units[0]
  const [x, y] = tileOf(sim, mcv)
  // MCV появляется, глядя вниз; цель — сзади и сбоку.
  sim.send(1, { type: 'move', units: [mcv], x: x + 6, y: y - 10 })
  sim.advance(TICK)
  const angles = new Set<number>()
  while (sim.world.has(mcv, Path)) {
    sim.advance(TICK)
    const { facing, prevFacing } = sim.world.get(mcv, Unit)!
    const turned = Math.abs(Math.atan2(Math.sin(facing - prevFacing), Math.cos(facing - prevFacing)))
    expect(turned).toBeLessThanOrEqual(UNITS.mcv.turn * TICK + 1e-9)
    angles.add(facing)
  }
  // Угол не привязан к восьми или шестнадцати направлениям.
  expect(angles.size).toBeGreaterThan(20)
  expect(tileOf(sim, mcv)).toEqual([x + 6, y - 10])
})

/** Ровная проходимая площадка 30×9 тайлов скалы — местность нигде не замедляет: её левый верхний тайл. */
function field(sim: Sim) {
  for (let y = -200; y < 200; y += 3) {
    search: for (let x = -200; x < 200; x += 3) {
      for (let dy = 0; dy < 9; dy++) {
        for (let dx = 0; dx < 30; dx++) if (!isWalkable(sim, x + dx, y + dy) || !isBuildable(terrainAt(sim.land, x + dx, y + dy))) continue search
      }
      return { x, y }
    }
  }
  throw new Error('В мире не нашлось ровной площадки')
}

/** Крутит симуляцию, пока кто-то идёт, и проверяет, что юниты не входят друг в друга. Возвращает, сколько тиков прошло. */
function runApart(sim: Sim, units: Entity[]) {
  // Команды выполняются в начале тика: первый тик только раздаёт пути.
  sim.advance(TICK)
  let ticks = 0
  for (; ticks < 20 * 60 && sim.world.count(Path); ticks++) {
    sim.advance(TICK)
    for (const a of units) {
      for (const b of units) {
        if (a >= b) continue
        const first = sim.world.get(a, Position)!
        const second = sim.world.get(b, Position)!
        const reach = UNITS[sim.world.get(a, Unit)!.type].radius + UNITS[sim.world.get(b, Unit)!.type].radius
        expect(Math.hypot(first.x - second.x, first.y - second.y)).toBeGreaterThan(reach - 0.05)
      }
    }
  }
  return ticks
}

test('толпа, посланная в одну точку, доезжает: никто не стоит с приказом вечно, зажатый соседями', () => {
  // Карта, на которой толпа у цели зажимала юнитов: один упирался в соседа, занявшего конец его пути, другого
  // обступали со всех сторон — и оба искали путь каждый тик, не трогаясь с места.
  const sim = createSim({ ...options, generator: { ...options.generator, seed: 2 } })
  let at: { x: number; y: number } | undefined
  search: for (let y = -200; y < 200 && !at; y += 3) {
    for (let x = -200; x < 200; x += 3) {
      let open = true
      for (let dy = 0; dy < 40 && open; dy++) for (let dx = 0; dx < 60 && open; dx++) open = isWalkable(sim, x + dx, y + dy)
      if (!open) continue
      at = { x, y }
      break search
    }
  }
  if (!at) throw new Error('В мире не нашлось площадки')
  const types: UnitType[] = ['infantry', 'rocketeer', 'buggy', 'lancer', 'tank', 'tesla', 'carrier', 'flak']
  const units = Array.from({ length: 160 }, (_, i) => spawnUnit(sim, types[i % types.length], 1, at.x + 2 + (i % 13) * 2, at.y + 2 + Math.floor(i / 13) * 2))
  sim.send(1, { type: 'move', units, x: at.x + 50, y: at.y + 20 })
  // Команды выполняются в начале тика: первый тик только раздаёт пути.
  sim.advance(TICK)
  expect(units.every((entity) => sim.world.has(entity, Path))).toBe(true)
  for (let tick = 0; tick < (4 * 60) / TICK && units.some((entity) => sim.world.has(entity, Path)); tick++) sim.advance(TICK)
  expect(units.filter((entity) => sim.world.has(entity, Path))).toEqual([])
})

test('встречные юниты расходятся, не проходя друг сквозь друга', () => {
  for (const type of ['infantry', 'builder', 'mcv'] as UnitType[]) {
    const sim = createSim(options)
    const { x, y } = field(sim)
    const left = spawnUnit(sim, type, 1, x + 2, y + 4)
    const right = spawnUnit(sim, type, 1, x + 26, y + 4)
    sim.send(1, { type: 'move', units: [left], x: x + 23, y: y + 4 })
    sim.send(1, { type: 'move', units: [right], x: x + 5, y: y + 4 })
    runApart(sim, [left, right])
    expect(tileOf(sim, left)).toEqual([x + 23, y + 4])
    expect(tileOf(sim, right)).toEqual([x + 5, y + 4])
  }
})

test('стоящего юнита объезжают, а занятая им цель заменяется соседней', () => {
  const sim = createSim(options)
  const { x, y } = field(sim)
  const guard = spawnUnit(sim, 'mcv', 1, x + 14, y + 4)
  const runner = spawnUnit(sim, 'builder', 1, x + 2, y + 4)
  sim.send(1, { type: 'move', units: [runner], x: x + 26, y: y + 4 })
  runApart(sim, [guard, runner])
  expect(tileOf(sim, runner)).toEqual([x + 26, y + 4])
  expect(tileOf(sim, guard)).toEqual([x + 14, y + 4])

  sim.send(1, { type: 'move', units: [runner], x: x + 14, y: y + 4 })
  runApart(sim, [guard, runner])
  expect(sim.world.has(runner, Path)).toBe(false)
  const [tileX, tileY] = tileOf(sim, runner)
  expect(Math.hypot(tileX - x - 14, tileY - y - 4)).toBeLessThan(4)
})

test('двое, посланные в одну или соседние точки, не кружат друг вокруг друга, а встают рядом', () => {
  for (const [a, b, offset] of [['infantry', 'infantry', 0], ['tank', 'tank', 0], ['carrier', 'carrier', 1], ['buggy', 'carrier', 1]] as const) {
    const sim = createSim(options)
    const { x, y } = field(sim)
    const first = spawnUnit(sim, a, 1, x + 2, y + 4)
    const second = spawnUnit(sim, b, 1, x + 26, y + 4)
    sim.send(1, { type: 'move', units: [first], x: x + 14, y: y + 4 })
    sim.send(1, { type: 'move', units: [second], x: x + 14 + offset, y: y + 4 })
    sim.advance(TICK)
    // Ехать каждому — секунд пять; кружащие не встали бы и за двадцать.
    for (let i = 0; i < 8 / TICK; i++) sim.advance(TICK)
    for (const entity of [first, second]) {
      expect(sim.world.has(entity, Path)).toBe(false)
      const [tileX, tileY] = tileOf(sim, entity)
      expect(Math.hypot(tileX - x - 14, tileY - y - 4)).toBeLessThan(4)
    }
  }
})

test('быстрый юнит обгоняет медленного, а медленный потом объезжает вставшего у него на пути', () => {
  const sim = createSim(options)
  const { x, y } = field(sim)
  const slow = spawnUnit(sim, 'mcv', 1, x + 5, y + 4)
  const fast = spawnUnit(sim, 'builder', 1, x + 2, y + 4)
  sim.send(1, { type: 'move', units: [slow], x: x + 27, y: y + 4 })
  sim.send(1, { type: 'move', units: [fast], x: x + 23, y: y + 4 })
  runApart(sim, [slow, fast])
  expect(tileOf(sim, slow)).toEqual([x + 27, y + 4])
  // Строитель пришёл первым и встал на пути MCV; тот объехал его или сдвинул плечом — недалеко от своего места.
  const [tileX, tileY] = tileOf(sim, fast)
  expect(Math.hypot(tileX - x - 23, tileY - y - 4)).toBeLessThan(4)
})

test('чужими юнитами командовать нельзя', () => {
  const { sim, units } = start()
  const [x, y] = tileOf(sim, units[0])
  sim.send(2, { type: 'move', units, x: x + 5, y })
  sim.send(1, { type: 'move', units: [999999, -1, 'x' as never], x: x + 5, y })
  sim.send(1, { type: 'move', units, x: x + 0.5, y })
  sim.advance(TICK)
  expect(sim.world.count(Path)).toBe(0)
})

test('здание на пути заставляет проложить путь заново', () => {
  const { sim, units } = start()
  const scout = units[3]
  // Ищем скалу, через которую пройдёт прямой путь, и ставим на ней здание, когда юнит уже идёт.
  let site: { x: number; y: number } | undefined
  search: for (let radius = 6; radius < 200; radius++) {
    for (let dy = -radius; dy <= radius; dy++) {
      for (let dx = -radius; dx <= radius; dx++) {
        if (canPlace(sim, 'command', dx, dy)) {
          site = { x: dx, y: dy }
          break search
        }
      }
    }
  }
  expect(site).toBeDefined()
  const { x, y } = site!
  // Цель — за будущим зданием, если смотреть от юнита.
  const [fromX, fromY] = tileOf(sim, scout)
  const goalX = x + 1 + Math.sign(x + 1 - fromX) * 4
  const goalY = y + 1 + Math.sign(y + 1 - fromY) * 4
  sim.send(1, { type: 'move', units: [scout], x: goalX, y: goalY })
  sim.advance(TICK)
  placeBuilding(sim.world, 'command', x, y, 1)

  for (let i = 0; i < 20 * 120 && sim.world.has(scout, Path); i++) {
    sim.advance(TICK)
    const [tileX, tileY] = tileOf(sim, scout)
    expect(sim.occupancy.at(tileX, tileY)).toBeUndefined()
  }
  expect(sim.world.has(scout, Path)).toBe(false)
  expect(sim.world.get(sim.occupancy.at(x, y)!, Owner)!.player).toBe(1)
})

test('сохранение посреди пути продолжается так же, как оригинал', () => {
  const { sim, units } = start()
  const [x, y] = tileOf(sim, units[0])
  sim.send(1, { type: 'move', units, x: x + 15, y: y - 4 })
  for (let i = 0; i < 20; i++) sim.advance(TICK)

  const copy = createSim(throughJson(sim.save()))
  for (let i = 0; i < 200; i++) {
    sim.advance(TICK)
    copy.advance(TICK)
  }
  expect(copy.save()).toEqual(sim.save())
})

test('юнит попадает в точку сразу за крутым поворотом, а не кружит вокруг неё', () => {
  const sim = createSim(options)
  const { x, y } = field(sim)
  for (const type of ['mcv', 'builder', 'infantry'] as UnitType[]) {
    const unit = spawnUnit(sim, type, 1, x + 1, y + 4)
    // Последняя точка — в тайле вбок от предпоследней: ближе, чем радиус разворота машины на ходу.
    sim.world.add(unit, Path({ points: [x + 8.5, y + 4.5, x + 8.5, y + 5.5], goalX: x + 8, goalY: y + 5 }))
    for (let i = 0; i < 20 * 10; i++) sim.advance(TICK)
    expect(sim.world.has(unit, Path)).toBe(false)
    expect(sim.world.get(unit, Position)).toEqual({ x: x + 8.5, y: y + 5.5 })
    sim.world.destroy(unit)
  }
})

test('путь, оборванный лимитом поиска, юнит продолжает с конца и доходит до цели', () => {
  const sim = createSim(options)
  let x = 0
  while (!isWalkable(sim, x, 0)) x++
  const y = 0
  const buggy = spawnUnit(sim, 'buggy', 1, x, y)
  // Дальняя достижимая цель: её находит поиск без лимита.
  let goal: number[] | undefined
  for (let r = 60; !goal && r < 120; r += 4) {
    for (const [dx, dy] of [[r, 0], [-r, 0], [0, r], [0, -r]]) {
      if (!isWalkable(sim, x + dx, y + dy)) continue
      const tiles = findPath((tx, ty) => isWalkable(sim, tx, ty), x, y, x + dx, y + dy, 0, 1e6)
      if (tiles.at(-2) === x + dx && tiles.at(-1) === y + dy) {
        goal = [x + dx, y + dy]
        break
      }
    }
  }
  // Первый поиск обрывается на 200 тайлах.
  orderMove(sim, buggy, goal![0], goal![1], undefined, 0, 0, 200)
  for (let i = 0; i < 20 * 120 && sim.world.has(buggy, Path); i++) sim.advance(TICK)
  const [atX, atY] = tileOf(sim, buggy)
  expect(Math.hypot(atX - goal![0], atY - goal![1])).toBeLessThan(2)
})

test('юниты, едущие через одну точку навстречу друг другу, доезжают, а не кружат хороводом', () => {
  for (const type of ['buggy', 'infantry', 'tank'] as const) {
    const sim = createSim({ generator: { ...DEFAULT_CONFIG, seed: 7 }, size: 256 })
    const units: Entity[] = []
    // По кругу, каждый — к противоположной точке: все пересекаются в центре, и двоим может достаться один тайл.
    for (let i = 0; i < 24; i++) {
      const angle = (i / 24) * Math.PI * 2
      const unit = spawnUnit(sim, type, 1, Math.cos(angle) * 8, Math.sin(angle) * 8)
      orderMove(sim, unit, Math.floor(-Math.cos(angle) * 8), Math.floor(-Math.sin(angle) * 8))
      units.push(unit)
    }
    for (let tick = 0; tick < 20 * 100 && units.some((unit) => sim.world.has(unit, Path)); tick++) sim.advance(1 / 20)
    expect(units.filter((unit) => sim.world.has(unit, Path))).toEqual([])
  }
})

/** Ровная скала size×size: левый верхний тайл. */
function plateau(sim: Sim, size: number) {
  for (let y = -200; y < 200; y++) {
    for (let x = -200; x < 200; x++) {
      let ok = true
      for (let ty = y; ty < y + size && ok; ty++) for (let tx = x; tx < x + size && ok; tx++) ok = isWalkable(sim, tx, ty) && isBuildable(terrainAt(sim.land, tx, ty))
      if (ok) return { x, y }
    }
  }
  throw new Error('Нет скалы')
}

test('к цели на здании юнит идёт на ближайший к ней тайл, а не ищет путь в неё', () => {
  const sim = createSim(options)
  const { x, y } = plateau(sim, 20)
  placeBuilding(sim.world, 'generator', x + 12, y + 8, 1)
  const unit = spawnUnit(sim, 'infantry', 1, x + 1, y + 9)
  const before = searchedTiles()
  orderMove(sim, unit, x + 13, y + 9)
  expect(searchedTiles() - before).toBeLessThan(500)
  const path = sim.world.get(unit, Path)!
  expect(isWalkable(sim, path.goalX, path.goalY, true)).toBe(true)
  expect(Math.max(Math.abs(path.goalX - x - 13), Math.abs(path.goalY - y - 9))).toBe(1)
})

test('цель в замкнутом кармане не ищется долгим поиском', () => {
  const sim = createSim(options)
  const { x, y } = plateau(sim, 20)
  // Кольцо стен вокруг тайла (x + 15, y + 10).
  for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) if (dx || dy) placeBuilding(sim.world, 'wall', x + 15 + dx, y + 10 + dy, 2)
  const unit = spawnUnit(sim, 'infantry', 1, x + 1, y + 10)
  const before = searchedTiles()
  orderMove(sim, unit, x + 15, y + 10)
  expect(searchedTiles() - before).toBeLessThan(SEARCH_LIMIT * 2)
})

test('норма поиска снимается и после исключения, а оборванный ею поиск не отнимает у юнита прежний путь', () => {
  const open = () => true
  expect(() => withSearchQuota(0, () => {
    expect(findPath(open, 0, 0, 5, 0)).toEqual([])
    throw new Error('сбой')
  })).toThrow('сбой')
  expect(findPath(open, 0, 0, 5, 0).length).toBeGreaterThan(0)
  expect(searchCut()).toBe(false)
  // Цель за стеной: поиск упирается в собственный лимит. Это не обрыв нормой, даже когда норма ему равна, —
  // неполный путь годится, иначе юнит у препятствия вставал бы навсегда.
  const walled = (x: number, y: number) => Math.max(Math.abs(x - 40), Math.abs(y)) !== 3
  withSearchQuota(SEARCH_LIMIT, () => {
    expect(findPath(walled, 0, 0, 40, 0).length).toBeGreaterThan(0)
    expect(searchCut()).toBe(false)
    // А следующему поиску в том же тике нормы уже не хватает: он оборван.
    findPath(walled, 0, 0, 40, 0)
    expect(searchCut()).toBe(true)
  })

  const sim = createSim(options)
  const [unit] = spawnStartingUnits(sim, 1, 0, 0)
  const from = sim.world.get(unit, Position)!
  orderMove(sim, unit, Math.floor(from.x) + 3, Math.floor(from.y))
  const before = [...sim.world.get(unit, Path)!.points]
  expect(before.length).toBeGreaterThan(0)
  // Нормы не осталось: новый приказ не выполнен, но и прежний путь цел — юнит попробует в следующий тик.
  withSearchQuota(0, () => orderMove(sim, unit, Math.floor(from.x), Math.floor(from.y) + 3))
  expect(sim.world.get(unit, Path)!.points).toEqual(before)
})

test('две встречные колонны проходят узкие ворота без долгого упора в угол стены', () => {
  const sim = createSim({ size: 96, fog: false, generator: { ...DEFAULT_CONFIG, blank: true } })
  try {
    const { world } = sim
    for (let x = -11; x <= 11; x++) {
      for (const y of [-1, 1]) placeBuilding(world, 'wall', x, y, 1)
    }
    const trucks = Array.from({ length: 20 }, (_, i) => {
      const side = i % 2 ? 1 : -1
      const gap = Math.floor(i / 2) * 2
      const id = spawnUnit(sim, 'heavyTruck', 1, side * (16 + gap), 0)
      const goal = -side * (34 - gap)
      sim.send(1, { type: 'move', units: [id], x: goal, y: 0 })
      const at = world.get(id, Position)!
      return { id, goal, at, x: at.x, y: at.y, since: 0 }
    })
    let longest = 0
    // При встречном разъезде вся колонна может ехать дольше 35 с даже без заторов.
    // Время простоя каждой машины проверяем отдельно.
    for (let tick = 0; tick < 40 / TICK; tick++) {
      sim.advance(TICK)
      for (const truck of trucks) {
        const { id, at, x, y } = truck
        if (!world.has(id, Path) || Math.hypot(at.x - x, at.y - y) >= 0.3) {
          truck.x = at.x
          truck.y = at.y
          truck.since = tick
        } else longest = Math.max(longest, tick - truck.since)
      }
    }
    expect(longest * TICK).toBeLessThan(5)
    for (const { id, goal, at } of trucks) {
      expect(world.has(id, Path)).toBe(false)
      expect(Math.abs(at.x - goal - 0.5)).toBeLessThan(4)
    }
  } finally { sim.destroy() }
})

test('у стены сосед уступает вдоль проезда работающему грузовику, чужая машина остаётся на месте', () => {
  for (const owner of [1, 2]) {
    const sim = createSim({ size: 96, fog: false, generator: { ...DEFAULT_CONFIG, blank: true } })
    try {
      const { world } = sim
      for (let x = -2; x <= 6; x++) {
        for (const y of [-1, 1]) placeBuilding(world, 'wall', x, y, 1)
      }
      const truck = spawnUnit(sim, 'truck', 1, 0, 0)
      const other = spawnUnit(sim, 'supplier', owner, 1, 0)
      const at = world.get(truck, Position)!
      const next = world.get(other, Position)!
      Object.assign(at, { x: 0.3, y: 0.1 })
      Object.assign(next, { x: 1.5, y: 0.001 })
      world.get(truck, Unit)!.facing = 0
      world.add(truck, Path({ interaction: true, goalX: 3, goalY: 0, points: [3.5, 0.5] }))
      for (let i = 0; i < 3 / TICK; i++) {
        sim.advance(TICK)
        expect(Math.floor(next.y)).toBe(0)
        expect(Math.hypot(next.x - at.x, next.y - at.y)).toBeGreaterThan(1.19)
      }
      if (owner === 1) {
        expect(at.x).toBeCloseTo(3.5)
        expect(next.x).toBeGreaterThan(4)
      } else {
        expect(next.x).toBe(1.5)
        expect(at.x).toBeLessThan(1)
      }
    } finally { sim.destroy() }
  }
})
