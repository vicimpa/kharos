import { expect, test } from 'bun:test'
import { DEFAULT_CONFIG } from '@kharos/engine/terrain'
import { createSim } from '@kharos/sim'
import { Path, Position, Unit } from '@kharos/sim/components'
import { spawnUnit, UNITS } from '@kharos/sim/units'

/** Сравниваем толчки внутри полосы и у её границы при одной и той же расстановке. */
function crossing(offsets: number[][], goalY: number, ticks: number) {
  const positions = (x: number) => {
    const sim = createSim({ generator: { ...DEFAULT_CONFIG, blank: true }, size: 512 })
    try {
      const units = offsets.map(([dx, y]) => spawnUnit(sim, 'tank', 1, x + dx - 0.5, y - 0.5))
      sim.world.add(units[0], Path({ points: [x + 8.5, goalY + 0.5], goalX: x + 8, goalY }))
      for (let i = 0; i < ticks; i++) sim.advance(sim.time.step)
      return units.map(id => {
        const point = sim.world.get(id, Position)!
        return { x: point.x - x, y: point.y }
      })
    } finally { sim.destroy() }
  }
  const reference = positions(8)
  for (const x of [-128, -64, 0, 64, 128]) {
    positions(x).forEach((point, i) => {
      expect(point.x).toBeCloseTo(reference[i].x, 9)
      expect(point.y).toBeCloseTo(reference[i].y, 9)
    })
  }
  return reference
}

test('союзник уступает дорогу при переходе через ноль и границы ячеек сетки', () => {
  const [, neighbour] = crossing([[-0.25, -0.5], [0.25, -0.5]], -1, 10)
  expect(neighbour.x).toBeGreaterThan(0.5)
})

test('при переходе между полосами порядок толчков в тесной группе сохраняется', () => {
  // Сосед справа сверху должен получить толчок раньше, чем сосед слева в следующей строке.
  const [, upper, lower] = crossing([[-0.8, 0.3], [0.2, -0.1], [-0.1, 0.1], [0.3, 0.8]], 0, 1)
  expect(upper.y).toBeLessThan(-0.1)
  expect(lower.x).toBeGreaterThan(0)
})

test('у едущих с одинаковыми младшими битами номера остаются свои позиции и пути', () => {
  const sim = createSim({ generator: { ...DEFAULT_CONFIG, blank: true }, size: 64 })
  try {
    const { world } = sim
    const first = spawnUnit(sim, 'builder', 1, -8, 0)
    // После загрузки следующий номер может быть далеко от ещё живых ранних юнитов.
    world.insert(2 ** 32 + first - 1, {}, [])
    const last = spawnUnit(sim, 'builder', 1, 8, 0)
    expect(last - first).toBe(2 ** 32)
    world.get(first, Unit)!.facing = 0
    world.get(last, Unit)!.facing = Math.PI
    world.add(last, Path({ points: [3.5, 0.5], goalX: 3, goalY: 0 }))
    world.add(first, Path({ points: [-3.5, 0.5], goalX: -4, goalY: 0 }))
    sim.advance(sim.time.step)
    const dx = world.get(first, Position)!.x + 7.5
    expect(dx).toBeGreaterThan(0)
    expect(8.5 - world.get(last, Position)!.x).toBeCloseTo(dx, 9)
  } finally { sim.destroy() }
})

test('при переходе между строками сетки сосед видит смещение с начала тика', () => {
  const sim = createSim({ generator: { ...DEFAULT_CONFIG, blank: true }, size: 64 })
  try {
    const moving = spawnUnit(sim, 'tank', 1, -1, -0.55)
    const waiting = spawnUnit(sim, 'tank', 1, -1, 0.9)
    sim.world.get(moving, Unit)!.facing = Math.PI / 2
    sim.world.add(moving, Path({ points: [-0.5, 1.5], goalX: -1, goalY: 1 }))
    sim.advance(sim.time.step)
    expect(sim.world.get(moving, Position)!.y).toBeGreaterThan(0)
    expect(sim.world.get(waiting, Position)!.y).toBeGreaterThan(1.4)
  } finally { sim.destroy() }
})

test('сдвинутый сосед передаёт толчок дальше только со следующего прохода', () => {
  const sim = createSim({ generator: { ...DEFAULT_CONFIG, blank: true }, size: 64 })
  try {
    const tanks = [-1.6, -0.4, 0.8, 2].map(x => spawnUnit(sim, 'tank', 1, x - 0.5, 0))
    const x = (i: number) => sim.world.get(tanks[i], Position)!.x
    sim.world.add(tanks[0], Path({ points: [10.5, 0.5], goalX: 10, goalY: 0 }))
    sim.advance(sim.time.step)
    expect(x(1)).toBeGreaterThan(-0.4)
    expect(x(2)).toBeGreaterThan(0.8)
    expect(x(3)).toBe(2)
    sim.world.add(tanks[1], Path({ points: [10.5, 0.5], goalX: 10, goalY: 0 }))
    sim.advance(sim.time.step)
    expect(x(3)).toBeGreaterThan(2)
  } finally { sim.destroy() }
})

test('наземные и воздушные юниты расталкивают своих соседей независимо на общей трассе', () => {
  const run = (...types: ('tank' | 'bomber')[]) => {
    const sim = createSim({ generator: { ...DEFAULT_CONFIG, blank: true }, size: 64 })
    try {
      const pairs = types.map(type => {
        const mover = spawnUnit(sim, type, 1, -1, 0)
        const waiting = spawnUnit(sim, type, 1, 0, 0)
        sim.world.get(mover, Unit)!.facing = 0
        sim.world.add(mover, Path({ points: [5.5, 0.5], goalX: 5, goalY: 0 }))
        return [mover, waiting]
      })
      const traces = pairs.map(() => [] as number[][])
      for (let tick = 0; tick < 6; tick++) {
        sim.advance(sim.time.step)
        pairs.forEach((pair, i) => {
          for (const id of pair) {
            const { x, y } = sim.world.get(id, Position)!
            traces[i].push([x, y])
          }
        })
      }
      return traces
    } finally { sim.destroy() }
  }
  const [ground] = run('tank')
  const [air] = run('bomber')
  expect(ground[1][0]).toBeGreaterThan(0.5)
  expect(air[1][0]).toBeGreaterThan(0.5)
  expect(run('tank', 'bomber')).toEqual([ground, air])
  expect(run('bomber', 'tank')).toEqual([air, ground])
})

test('при повторном поиске неподвижный юнит замечает вытесненного к нему соседа', () => {
  const sim = createSim({ generator: { ...DEFAULT_CONFIG, blank: true }, size: 64 })
  try {
    const { world } = sim
    const diameter = 2 * UNITS.tank.radius
    const turning = (x: number) => {
      const id = spawnUnit(sim, 'tank', 1, x - 0.5, 0)
      world.get(id, Unit)!.facing = Math.PI
      world.add(id, Path({ points: [10.5, 0.5], goalX: 10, goalY: 0 }))
      return id
    }
    // У первого список пуст. Второго стоящий чужой корпус вытесняет на четверть тайла внутрь первого.
    const first = turning(0)
    const second = turning(diameter + 0.25)
    const wall = spawnUnit(sim, 'tank', 2, 2 * diameter - 0.25 - 0.5, 0)
    sim.advance(sim.time.step)
    // Первый делит сдвиг поровну со вторым. В свою очередь второй вновь упирается в чужой корпус.
    expect(world.get(first, Position)!.x).toBeCloseTo(-0.125, 9)
    expect(world.get(second, Position)!.x).toBeCloseTo(diameter - 0.25, 9)
    expect(world.get(wall, Position)!.x).toBeCloseTo(2 * diameter - 0.25, 9)
  } finally { sim.destroy() }
})

test('после сдвига новый сосед вступает в расталкивание только при повторном поиске', () => {
  const sim = createSim({ generator: { ...DEFAULT_CONFIG, blank: true }, size: 64 })
  try {
    const { world } = sim
    const diameter = 2 * UNITS.tank.radius
    const tank = (x: number, player = 1) => spawnUnit(sim, 'tank', player, x - 0.5, 0)
    // Пока юнит разворачивается, неподвижный чужой корпус вытесняет его вправо.
    const wall = tank(0.5 - diameter, 2)
    const turning = tank(0)
    const next = tank(diameter + 0.25)
    const last = tank(2 * diameter + 0.375)
    world.get(turning, Unit)!.facing = Math.PI
    world.add(turning, Path({ points: [10.5, 0.5], goalX: 10, goalY: 0 }))
    sim.advance(sim.time.step)
    expect(world.get(wall, Position)!.x).toBeCloseTo(0.5 - diameter, 9)
    expect(world.get(turning, Position)!.x).toBeCloseTo(0.5, 9)
    // Во втором проходе сдвигается следующий. Передать толчок последнему он ещё не успевает.
    expect(world.get(next, Position)!.x).toBeCloseTo(diameter + 0.5, 9)
    expect(world.get(last, Position)!.x).toBeCloseTo(2 * diameter + 0.375, 9)
  } finally { sim.destroy() }
})

test('после широкого поиска в меньшем окне сосед влияет на курс ровно один раз', () => {
  const heading = (crowded: boolean) => {
    const sim = createSim({ generator: { ...DEFAULT_CONFIG, blank: true }, size: 64 })
    try {
      // Первый юнит видит несколько дополнительных ячеек за спиной второго. Последняя
      // ячейка с препятствием впереди общая. При повторном чтении она изменит угол объезда.
      if (crowded) {
        const first = spawnUnit(sim, 'tank', 1, -2, -2)
        sim.world.add(first, Path({ points: [-10.5, -1.5], goalX: -11, goalY: -2 }))
        spawnUnit(sim, 'tank', 1, -6, -6)
        spawnUnit(sim, 'tank', 1, -6, -3)
      }
      const second = spawnUnit(sim, 'tank', 1, 0, 0)
      sim.world.get(second, Unit)!.facing = 0
      sim.world.add(second, Path({ points: [10.5, 0.5], goalX: 10, goalY: 0 }))
      spawnUnit(sim, 'tank', 1, 2.45, 1)
      sim.advance(sim.time.step)
      return sim.world.get(second, Unit)!.facing
    } finally { sim.destroy() }
  }
  const alone = heading(false)
  expect(alone).toBeLessThan(0)
  expect(heading(true)).toBe(alone)
})

/** Курс после одного шага на восток. Сосед на два тайла впереди, его скорость задана за прошлый тик. */
function passingAngle(type: 'tank' | 'bomber', dy: number, vx = 0, vy = 0) {
  const sim = createSim({ generator: { ...DEFAULT_CONFIG, blank: true }, size: 64 })
  try {
    const mover = spawnUnit(sim, 'tank', 1, -1, 0)
    sim.world.get(mover, Unit)!.facing = 0
    const other = spawnUnit(sim, type, 1, 1, dy)
    const unit = sim.world.get(other, Unit)!
    unit.prevX -= vx * sim.time.step
    unit.prevY -= vy * sim.time.step
    sim.world.add(mover, Path({ points: [9.5, 0.5], goalX: 9, goalY: 0 }))
    sim.advance(sim.time.step)
    return sim.world.get(mover, Unit)!.facing
  } finally { sim.destroy() }
}

test('при объезде учитываются слой движения, скорость сближения и поперечный зазор', () => {
  expect(passingAngle('tank', 1.49)).toBeLessThan(0)
  expect(passingAngle('tank', -1.49)).toBeGreaterThan(0)
  expect(passingAngle('tank', 1.51)).toBe(0)
  expect(passingAngle('tank', 0.5, 3)).toBe(0)
  expect(passingAngle('bomber', 0.5)).toBe(0)
})

test('при объезде границу поиска проверяют с учётом уже сделанного шага встречного соседа', () => {
  const heading = (distance: number, movesFirst = false) => {
    const sim = createSim({ generator: { ...DEFAULT_CONFIG, blank: true }, size: 64 })
    try {
      const { world } = sim
      const other = spawnUnit(sim, 'tank', 1, distance - 0.5, -0.5)
      const mover = spawnUnit(sim, 'tank', 1, -0.5, -0.5)
      world.get(mover, Unit)!.facing = 0
      const unit = world.get(other, Unit)!
      unit.facing = Math.PI
      unit.prevX += UNITS.tank.speed * sim.time.step
      if (movesFirst) world.add(other, Path({ points: [-8, 0], goalX: -8, goalY: 0 }))
      world.add(mover, Path({ points: [8, 0], goalX: 8, goalY: 0 }))
      sim.advance(sim.time.step)
      return world.get(mover, Unit)!.facing
    } finally { sim.destroy() }
  }
  const range = 2 * UNITS.tank.radius + 2.5
  expect(heading(range - 0.01)).toBeGreaterThan(0)
  expect(heading(range)).toBe(0)
  expect(heading(range + 0.01)).toBe(0)
  expect(heading(range + 0.01, true)).toBeGreaterThan(0)
})

test('при объезде отличают диагональный ход от выселения по полной длине смещения', () => {
  const stopped = passingAngle('tank', 0.5)
  expect(stopped).toBeLessThan(0)
  expect(passingAngle('tank', 0.5, 2.2, 2.2)).toBe(0)
  expect(passingAngle('tank', 0.5, 2.4, 0)).toBe(0)
  expect(passingAngle('tank', 0.5, 2.4, 2.4)).toBe(stopped)
})

test('на последней точке пути учитывается круглый корпус соседа, включая подход по диагонали', () => {
  const arrived = (offset: number) => {
    const sim = createSim({ generator: { ...DEFAULT_CONFIG, blank: true }, size: 64 })
    try {
      const mover = spawnUnit(sim, 'tank', 1, 0, 0)
      spawnUnit(sim, 'tank', 2, 2 + offset, offset)
      sim.world.get(mover, Unit)!.facing = 0
      sim.world.add(mover, Path({ points: [2.5, 0.5], goalX: 2, goalY: 0 }))
      sim.advance(sim.time.step)
      return !sim.world.has(mover, Path)
    } finally { sim.destroy() }
  }
  expect(arrived(0.9)).toBe(true)
  expect(arrived(1.1)).toBe(false)
})
