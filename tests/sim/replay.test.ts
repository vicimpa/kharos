import { expect, test } from 'bun:test'
import type { Entity } from '@kharos/engine/ecs'
import { createSim } from '@kharos/sim'
import { Position } from '@kharos/sim/components'
import { apply } from '@kharos/sim/orders'
import { spawnUnit } from '@kharos/sim/units'
import { blankWorld } from '../fixtures/world'

test('повтор серии приказов двух игроков даёт то же состояние при 30 и 120 кадрах в секунду', () => {
  const play = (fps: number) => {
    const sim = blankWorld()
    let seed = 17
    const random = (limit: number) => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
      return Math.floor((seed / 2 ** 32) * limit)
    }
    const armies = [1, 2].map((player) => {
      const units: Entity[] = []
      for (let i = 0; i < 12; i++) units.push(spawnUnit(sim, i % 2 ? 'buggy' : 'infantry', player, (player === 1 ? -12 : 12) + (i % 3), Math.floor(i / 3)))
      return units
    })
    for (let second = 0; second < 60; second++) {
      for (const [index, army] of armies.entries()) {
        const units = army.filter(() => random(3) > 0)
        const x = random(30) - 15
        const y = random(20) - 10
        const action = random(4)
        if (action === 0) sim.send(index + 1, { type: 'stop', units })
        else sim.send(index + 1, { type: 'order', units, x, y, queue: action === 1 })
      }
      for (let frame = 0; frame < fps; frame++) sim.advance(1 / fps)
    }
    expect(sim.time.tick).toBe(1200)
    for (const [, pos] of sim.world.query(Position)) expect(Number.isFinite(pos.x) && Number.isFinite(pos.y)).toBe(true)
    return sim.save().world
  }
  expect(play(120)).toEqual(play(30))
})

test('сохранение во время марша сохраняет траектории и очерёдность столкновений смешанной группы', () => {
  const a = blankWorld()
  const units: Entity[] = []
  for (let i = 0; i < 12; i++) units.push(spawnUnit(a, i % 2 ? 'buggy' : 'drone', 1, -12, -16 + i * 2))
  apply(a, 1, { type: 'move', units, x: 14, y: 4 })
  apply(a, 1, { type: 'move', units, x: 0, y: -4, queue: true })
  for (let tick = 0; tick < 50; tick++) a.advance(a.time.step)
  const b = createSim(a.save())
  for (let tick = 0; tick < 400; tick++) {
    a.advance(a.time.step)
    b.advance(b.time.step)
    if (tick % 20 === 19) {
      for (const entity of units) expect(b.world.get(entity, Position)).toEqual(a.world.get(entity, Position))
    }
  }
  expect(b.save().world).toEqual(a.save().world)
})
