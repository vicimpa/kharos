import { CHUNK_SIZE, TILES_PER_CHUNK, tileKey } from '../area'
import { TILE_BYTES, Terrain, packBiome, packRelief, peakOffset, radiusByte } from '../tile'
import type { GeneratorConfig } from './config'
import { PEAK_CELL, nearestPeak, peaksInCell, type Peak } from './peaks'
import { surfaceAt } from './surface'

/**
 * Чанк по генератору: тип, биом, рельеф и вершины гор. Глубину в песках и STEP_BIT досчитывает deriveChunk:
 * они зависят от соседей, а соседи карты могли поменяться.
 */
export function generateChunk(config: GeneratorConfig, chunkX: number, chunkY: number): Uint8Array {
  const tiles = new Uint8Array(TILES_PER_CHUNK * TILE_BYTES)
  // Чистая пустыня: песок эрга (тип 1, биом 0), ярус 0.
  if (config.blank) {
    for (let i = 0; i < tiles.length; i += TILE_BYTES) tiles[i] = Terrain.Sand
    return tiles
  }

  const cellsPerChunk = CHUNK_SIZE / PEAK_CELL
  const cells: Peak[][] = []
  for (let cellY = 0; cellY < cellsPerChunk; cellY++) {
    for (let cellX = 0; cellX < cellsPerChunk; cellX++) {
      cells.push(peaksInCell(chunkX * cellsPerChunk + cellX, chunkY * cellsPerChunk + cellY, config))
    }
  }

  for (let y = 0; y < CHUNK_SIZE; y++) {
    for (let x = 0; x < CHUNK_SIZE; x++) {
      const worldX = chunkX * CHUNK_SIZE + x
      const worldY = chunkY * CHUNK_SIZE + y
      const index = (y * CHUNK_SIZE + x) * TILE_BYTES
      const { terrain, weights, tier, cliff } = surfaceAt(config, worldX, worldY)
      tiles[index] = terrain
      tiles[index + 1] = packBiome(weights)
      tiles[index + 3] = packRelief(tier, cliff)

      const cell = cells[Math.floor(y / PEAK_CELL) * cellsPerChunk + Math.floor(x / PEAK_CELL)]
      const nearest = nearestPeak(cell, worldX, worldY)
      if (nearest) {
        tiles[index] = Terrain.Mountain
        tiles[index + 2] = radiusByte(nearest.radius)
        tiles[index + 3] = peakOffset(worldX, worldY, nearest.x, nearest.y)
      }
    }
  }
  return tiles
}

/**
 * Тип, ярус и обрывистость кромки тайла ровно таким, каким его соберёт generateChunk, — вместе с горами (у гор ярус -1).
 * peaks — вершины по клеткам, собранные за этот пересчёт: соседние тайлы спрашивают об одних и тех же клетках.
 */
export function generatedTile(config: GeneratorConfig, x: number, y: number, peaks: Map<number, Peak[]>): [Terrain, number, boolean] {
  if (config.blank) return [Terrain.Sand, 0, false]
  const cellX = Math.floor(x / PEAK_CELL)
  const cellY = Math.floor(y / PEAK_CELL)
  const key = tileKey(cellX, cellY)
  let cell = peaks.get(key)
  if (!cell) {
    cell = peaksInCell(cellX, cellY, config)
    peaks.set(key, cell)
  }
  if (nearestPeak(cell, x, y)) return [Terrain.Mountain, -1, false]
  const { terrain, tier, cliff } = surfaceAt(config, x, y)
  return [terrain, tier, cliff]
}
