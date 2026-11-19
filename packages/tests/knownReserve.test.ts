import { expect, test } from 'bun:test'
import { knownReserve } from '@kharos/client/game/knownReserve'
import { createReplica } from '@kharos/client/net/replica'
import { DEFAULT_SETTINGS } from '@kharos/shared/settings'
import { createSim, depositIn, reserveLeft } from '@kharos/sim-ts'
import { spawnUnit } from '@kharos/sim-ts/units'

const options = { generator: DEFAULT_SETTINGS.generator, size: 1024 }

function firstSpot(sim: ReturnType<typeof createSim>) {
  for (let cellY = -5; cellY < 5; cellY++) for (let cellX = -5; cellX < 5; cellX++) {
    const spot = depositIn(sim, cellX, cellY)
    if (spot) return spot
  }
  throw new Error('нет месторождения')
}

test('остаток месторождения в тумане неизвестен, без тумана — настоящий', () => {
  const fogged = createSim(options)
  expect(knownReserve(fogged, 1, firstSpot(fogged))).toBeNull()
  const clear = createSim({ ...options, fog: false })
  clear.vision.update()
  const spot = firstSpot(clear)
  expect(knownReserve(clear, 1, spot)).toBe(reserveLeft(clear, spot.x, spot.y))
})

test('запас, увиденный разведчиком, известен только его игроку', () => {
  const sim = createSim(options)
  const spot = firstSpot(sim)
  spawnUnit(sim, 'infantry', 1, spot.x, spot.y)
  expect(knownReserve(sim, 1, spot)).toBe(spot.reserve)
  expect(knownReserve(sim, 2, spot)).toBeNull()
})

test('приветствие нового мира сбрасывает память о месторождениях вместе с разведкой', () => {
  const welcome = { type: 'welcome', options: { ...options, fog: false }, player: 1, step: 0.05 } as const
  const replica = createReplica(welcome, () => {}, () => {})
  const deposits = { cells: [0, 0], spots: [2, 3, 0, 57] }
  replica.receive({ type: 'deposits', deposits })
  const spot = { x: 2, y: 3, reserve: 57 }
  expect(knownReserve(replica, 1, spot)).toBe(57)
  replica.receive({ ...welcome, options })
  replica.receive({ type: 'deposits', deposits })
  expect(knownReserve(replica, 1, spot)).toBeNull()
  replica.destroy()
})
