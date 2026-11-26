import type { Sim } from '@kharos/sim-ts'
import { spawnUnit } from '@kharos/sim-ts/units'

/** Одна сцена для сравнения стоимости тика в симуляции, на хосте и в разных средах JS. */
export function marchOpposingArmies(sim: Sim, count: number, gap = 120) {
  const types = ['infantry', 'buggy', 'tank', 'rocketeer'] as const
  const side = Math.ceil(Math.sqrt(count))
  for (const player of [1, 2]) {
    const origin = player === 1 ? -gap / 2 : gap / 2
    const units = []
    for (let i = 0; i < count; i++) {
      const x = origin + (i % side) * 1.2
      const y = -side / 2 + Math.floor(i / side) * 1.2
      units.push(spawnUnit(sim, types[i % types.length], player, x, y))
    }
    sim.send(player, { type: 'move', units, x: -origin, y: 0 })
  }
}
