import { DEFAULT_CONFIG, tileKey } from '@kharos/engine/terrain'
import { expect, test } from 'bun:test'
import type { Entity } from '@kharos/engine/ecs'
import { createSim } from '@kharos/sim'
import { canPlace, placeBuilding } from '@kharos/sim/base'
import { Path, Position } from '@kharos/sim/components'
import { freeTilesNear, orderGroupMove, spawnUnit } from '@kharos/sim/units'

test('поиск мест обходит края колец по строкам и останавливается на последнем нужном месте', () => {
  const sim = createSim({ generator: { ...DEFAULT_CONFIG, blank: true }, size: 64 })
  try {
    const blocked = new Set([tileKey(-8, -10)])
    // Первое кольцо без центра, затем верхняя строка и два края следующего кольца.
    expect(freeTilesNear(sim, -8, -8, 14, 1, blocked, true)).toEqual([
      -10, -10, -6, -10,
      -10, -8, -6, -8,
      -10, -6, -8, -6, -6, -6,
      -12, -12, -10, -12, -8, -12, -6, -12, -4, -12,
      -12, -10, -4, -10,
    ])
  } finally { sim.destroy() }
})

test('занятость цели учитывает выступающие за край ячейки корпуса по обеим осям', () => {
  const sim = createSim({ generator: { ...DEFAULT_CONFIG, blank: true }, size: 64 })
  try {
    const mover = spawnUnit(sim, 'tank', 1, -22, -22)
    const blocker = spawnUnit(sim, 'tank', 2, 0, 0)
    const aimsAtCenter = (x: number, y: number, dx: number, dy: number) => {
      sim.world.set(blocker, Position, { x: x + 0.5 + dx, y: y + 0.5 + dy })
      orderGroupMove(sim, [mover], x, y)
      const path = sim.world.get(mover, Path)!
      return path.goalX === x && path.goalY === y
    }
    // Сумма радиусов 1,4. В последнем случае по каждой оси близко, по диагонали уже нет.
    for (const sign of [-1, 1]) {
      const edge = sign < 0 ? -8 : 7
      expect(aimsAtCenter(edge, edge, sign * 1.39, 0)).toBe(false)
      expect(aimsAtCenter(edge, edge, 0, sign * 1.39)).toBe(false)
      expect(aimsAtCenter(edge, edge, sign * 1.41, 0)).toBe(true)
      expect(aimsAtCenter(edge, edge, sign, sign)).toBe(true)
    }
  } finally { sim.destroy() }
})

test('большая армия сразу трогается, каждый юнит — к своему месту, и доходит', () => {
  const sim = createSim({ generator: DEFAULT_CONFIG, size: 1024 })
  const units: Entity[] = []
  for (let i = 0; i < 400; i++) units.push(spawnUnit(sim, i % 2 ? 'infantry' : 'buggy', 1, -40 + (i % 20), -10 + Math.floor(i / 20)))
  orderGroupMove(sim, units, 40, 0)
  const goals = new Set<string>()
  for (const entity of units) {
    const path = sim.world.get(entity, Path)
    if (!path) continue
    goals.add(`${path.goalX},${path.goalY}`)
    // Пути приказ не ищет: юниты едут напрямую.
    expect(path.direct).toBe(true)
  }
  // Почти у всех есть путь, и места не повторяются: армии хватает колец вокруг цели.
  expect(goals.size).toBeGreaterThan(380)
  for (let i = 0; i < 20 * 60; i++) sim.advance(1 / 20)
  const arrived = units.filter((entity) => Math.hypot(sim.world.get(entity, Position)!.x - 40, sim.world.get(entity, Position)!.y) < 30)
  expect(arrived.length).toBeGreaterThan(360)
})

test('упёршись в стену, юнит сразу ищет путь, а не скользит вдоль неё до угла', () => {
  const sim = createSim({ generator: DEFAULT_CONFIG, size: 1024, rules: { techTree: false, protection: 0 } })
  let at: { x: number; y: number } | undefined
  find: for (let y = -150; y < 150; y++) {
    for (let x = -150; x < 150; x++) {
      let flat = true
      for (let dy = -10; dy <= 10 && flat; dy++) for (let dx = -25; dx <= 25 && flat; dx++) flat = canPlace(sim, 'wall', x + dx, y + dy)
      if (flat) {
        at = { x, y }
        break find
      }
    }
  }
  if (!at) throw new Error('Не нашлось ровного места под стену')
  const { x, y } = at
  // Стена в 41 секцию поперёк дороги; цель за ней, наискось — юнит упирается и скользит к правому краю.
  for (let dx = -20; dx <= 20; dx++) placeBuilding(sim.world, 'wall', x + dx, y, 1)
  const buggy = spawnUnit(sim, 'buggy', 1, x - 3, y - 6)
  orderGroupMove(sim, [buggy], x + 3, y + 6)
  expect(sim.world.get(buggy, Path)!.direct).toBe(true)
  let planned = -1
  let arrived = -1
  for (let tick = 0; tick < 20 * 30 && arrived < 0; tick++) {
    sim.advance(1 / 20)
    const path = sim.world.get(buggy, Path)
    if (planned < 0 && path && !path.direct) planned = tick
    const { x: px, y: py } = sim.world.get(buggy, Position)!
    if (Math.hypot(px - x - 3.5, py - y - 6.5) < 1.5) arrived = tick
  }
  // До стены — около секунды; путь ищется сразу, как упёрся. Раньше — у края стены, через 7,5 с.
  expect(planned).toBeGreaterThan(0)
  expect(planned).toBeLessThan(40)
  expect(arrived).toBeGreaterThan(0)
  expect(arrived).toBeLessThan(220)
})
