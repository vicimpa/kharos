import { batchLand, setTile, Terrain, tileBytes } from '@kharos/engine/terrain'
import { BUILDINGS, CORE } from '../base/buildings'
import type { Sim } from '../state'
import { openSpawn, STARTING_UNITS, startingFormation } from '../units/spawn'
import { canSettle } from '../economy/zones'

/** Основание и весь стартовый отряд помещаются в одном кармане. clear учитывает соседей сетевого игрока. */
export function canStartAt(sim: Sim, player: number, x: number, y: number, clear?: (x: number, y: number) => boolean) {
  const { width, height } = BUILDINGS[CORE]
  if ((clear && !clear(x, y)) || !canSettle(sim, player, x - Math.floor(width / 2), y - Math.floor(height / 2))) return false
  const tiles = startingFormation(sim, x, y)
  if (!tiles) return false
  if (clear) for (let i = 2; i < tiles.length; i += 2) if (!clear(tiles[i], tiles[i + 1])) return false
  return true
}

export function startingSpot(sim: Sim, player: number, x: number, y: number, clear?: (x: number, y: number) => boolean) {
  const { left, top, right, bottom } = sim.bounds
  const radius = Math.max(x - left, right - 1 - x, y - top, bottom - 1 - y)
  return openSpawn(sim, x, y, radius, (cx, cy) => canStartAt(sim, player, cx, cy, clear))
}

/** Только при создании нового мира из генератора. На карте без природной площадки добавляет ровный старт с выездом. */
export function prepareStartingLand(sim: Sim) {
  if (sim.land.loaded || sim.world.size || sim.time.tick || sim.land.revision || sim.paving.size || sim.deposits.revision) return
  const { width, height } = BUILDINGS[CORE]
  const { left, top, right, bottom } = sim.bounds
  if (right - left < width || bottom - top < height || (right - left) * (bottom - top) < width * height + STARTING_UNITS.length - 1) return
  // У исходного пустого генератора везде песок. Далёкие чанки этой карты не нужны для поиска скалы.
  if (!sim.options.generator.blank) {
    const natural = startingSpot(sim, 0, 0, 0)
    if (natural) return natural
  }
  const halfX = Math.floor(width / 2) + 2
  const halfY = Math.floor(height / 2) + 2
  const x0 = Math.max(left, -halfX)
  const x1 = Math.min(right - 1, halfX)
  const y0 = Math.max(top, -halfY)
  const y1 = Math.min(bottom - 1, halfY)
  // Высота соседнего яруса важна и за игровой границей: у более высокого обрыва край площадки стал бы непроходим.
  let tier = 1
  for (let y = y0 - 1; y <= y1 + 1; y++) for (let x = x0 - 1; x <= x1 + 1; x++) {
    const tile = tileBytes(sim.land, x, y)
    if (tile[0] !== Terrain.Mountain) tier = Math.max(tier, tile[3] & 3)
  }
  batchLand(sim.land, () => {
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
      setTile(sim.land, x, y, { terrain: Terrain.Rock, tier, cliff: false, biome: tileBytes(sim.land, x, y)[1] })
    }
  })
  return startingSpot(sim, 0, 0, 0)
}
