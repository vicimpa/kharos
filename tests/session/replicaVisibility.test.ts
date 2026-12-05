import { DEFAULT_CONFIG } from '@kharos/engine/terrain'
import { expect, test } from 'bun:test'
import { createReplica } from '@kharos/session/replica'
import type { Entity } from '@kharos/engine/ecs'
import { Position, Unit } from '@kharos/sim/components'
import { NO_PAVE, paveCode } from '@kharos/sim/terrain'

test('покрытие публикуется с кадром своего тика, смена мира сбрасывает ожидающие слои', () => {
  const welcome = { type: 'welcome', player: 1, step: 0.05, options: { size: 128, generator: DEFAULT_CONFIG } } as const
  const replica = createReplica(welcome, () => {}, () => {})
  const frame = (tick: number) => replica.receive({ type: 'delta', tick, set: [], unset: [], remove: [], motion: [] })
  const road = paveCode('road', 1)
  replica.receive({ type: 'paving', tick: 1, tiles: [0, 0, road] })
  frame(1)
  replica.receive({ type: 'paving', tick: 2, tiles: [0, 0, NO_PAVE] })
  expect(replica.paving.laid(0, 0)).toBe(NO_PAVE)
  replica.advance(0)
  expect(replica.paving.laid(0, 0)).toBe(road)
  frame(2)
  replica.advance(0)
  expect(replica.paving.laid(0, 0)).toBe(NO_PAVE)
  replica.receive({ type: 'paving', tick: 3, tiles: [0, 0, road] })
  replica.receive(welcome)
  frame(3)
  replica.advance(0)
  expect(replica.paving.laid(0, 0)).toBe(NO_PAVE)
  replica.destroy()
})

test('после пропуска видимости в очереди кадров юнит появляется на новом месте без движения через туман', () => {
  const sim = createReplica({
    type: 'welcome', player: 1, step: 0.05, options: { size: 128, generator: DEFAULT_CONFIG },
  }, () => {}, () => {})
  const id = 2 as Entity
  const show = (tick: number, x: number) => sim.receive({
    type: 'delta', tick, set: [[id, { Unit: { type: 'buggy' }, Owner: { player: 2 } }]],
    remove: [], unset: [], motion: [id, x, 0, 0, 1],
  })
  show(1, 0)
  sim.advance(0.05)
  sim.receive({ type: 'delta', tick: 2, set: [], unset: [], remove: [id], motion: [] })
  show(3, 10)
  sim.advance(0.1)
  expect(sim.world.get(id, Position)?.x).toBe(10)
  expect(sim.world.get(id, Unit)?.prevX).toBe(10)
  sim.destroy()
})

function playMotion(motion: number[][], batch: number) {
  const id = 2 as Entity
  const sim = createReplica({
    type: 'welcome', player: 1, step: 0.05, options: { size: 128, generator: DEFAULT_CONFIG },
  }, () => {}, () => {})
  for (const [at, update] of motion.entries()) {
    sim.receive({ type: 'delta', tick: at + 1, set: at ? [] : [[id, { Unit: { type: 'buggy' } }]], unset: [], remove: [], motion: update.length ? [id, ...update] : [] })
    if (at % batch === 0 || at + 1 === motion.length) sim.advance(0.05)
  }
  const result = { ...sim.world.get(id, Position)!, facing: sim.world.get(id, Unit)!.facing }
  sim.destroy()
  return result
}

test('редкое движение и смена цели приходят в одну точку при разной частоте кадров клиента', () => {
  const motion = [[0, 0, 0, 1], [8, 0, 2, 4], [], [0, 8, -1, 4], []]
  for (const batch of [1, 2, 3, 4]) expect(playMotion(motion, batch)).toEqual({ x: 2, y: 4, facing: 0 })
})

test('мгновенная позиция без поворота сохраняет угол, до которого юнит успел дойти', () => {
  const motion = [[0, 0, 0, 1], [0, 8, 2, 4], [], [7, 7, NaN, 1]]
  for (const batch of [1, 3]) expect(playMotion(motion, batch)).toEqual({ x: 7, y: 7, facing: 1 })
})
