import type { Entity } from '@kharos/engine/ecs'
import { DEFAULT_CONFIG } from '@kharos/engine/terrain'
import { type Sim, createSim } from '@kharos/sim'
import { freeTilesNear, spawnUnit } from '@kharos/sim/units'

/** Пустая карта для проверки отдельных приказов без требований исследований. */
export const blankWorld = () => createSim({ generator: { ...DEFAULT_CONFIG, blank: true }, size: 96, rules: { techTree: false } })

/**
 * Строители игрока рядом с (x, y), каждый на своём свободном тайле за стартовым набором. В стартовом наборе их нет — их заказывают в главном
 * здании, — а тестам стройки они нужны сразу.
 */
export function addBuilders(sim: Sim, player: number, x: number, y: number, count = 2): Entity[] {
  // Со второго кольца: ближние тайлы занял стартовый набор.
  const tiles = freeTilesNear(sim, x, y, count + 8, 2)
  const taken = new Set<string>()
  const builders: Entity[] = []
  for (let i = 0; i < tiles.length && builders.length < count; i += 2) {
    const key = `${tiles[i]},${tiles[i + 1]}`
    if (taken.has(key)) continue
    taken.add(key)
    builders.push(spawnUnit(sim, 'builder', player, tiles[i], tiles[i + 1]))
  }
  return builders
}
