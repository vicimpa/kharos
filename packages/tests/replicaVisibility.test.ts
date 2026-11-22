import { expect, test } from 'bun:test'
import { createReplica } from '@kharos/client/net/replica'
import type { Entity } from '@kharos/ecs'
import { DEFAULT_SETTINGS } from '@kharos/shared/settings'
import { NO_PAVE, Position, Unit, paveCode } from '@kharos/sim-ts'

test('покрытие публикуется с кадром своего тика, смена мира сбрасывает ожидающие слои', () => {
  const welcome = { type: 'welcome', player: 1, step: 0.05, options: { size: 128, generator: DEFAULT_SETTINGS.generator } } as const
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
    type: 'welcome', player: 1, step: 0.05, options: { size: 128, generator: DEFAULT_SETTINGS.generator },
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
