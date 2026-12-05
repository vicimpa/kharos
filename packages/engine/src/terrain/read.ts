import { chunkIndex, chunkOf, tileOffset } from './area'
import { sampleTerrain } from './generation/surface'
import { getChunk, type Land } from './land'
import { FOOT_BIT, PEAK_RADIUS_SCALE, TILE_BYTES, Terrain, primaryBiome, writeStoredTile, type Biome } from './tile'

const chunkAt = (land: Land, x: number, y: number) => getChunk(land, chunkOf(x), chunkOf(y))

export function isBuildable(terrain: Terrain): boolean {
  return terrain === Terrain.Rock
}

/** Пройти по тайлу может наземный юнит: всюду, кроме гор. Болото и песок замедляют, см. Rules. */
export function isPassable(terrain: Terrain): boolean {
  return terrain !== Terrain.Mountain
}

/** Мини-карта читает правки, не вызывая генерацию целого чанка ради одной точки. */
export function sampleLand(land: Land, x: number, y: number): { terrain: Terrain; biome: Biome } {
  const chunk = land.owned[chunkIndex(land.area, chunkOf(x), chunkOf(y))]
  if (!chunk) return sampleTerrain(land.config, x, y)
  const index = tileOffset(x, y)
  return { terrain: chunk[index] as Terrain, biome: primaryBiome(chunk[index + 1]) }
}

export function terrainAt(land: Land, x: number, y: number): Terrain {
  return chunkAt(land, x, y)[tileOffset(x, y)] as Terrain
}

export function biomeAt(land: Land, x: number, y: number): Biome {
  return primaryBiome(chunkAt(land, x, y)[tileOffset(x, y) + 1])
}

/** У гор байт рельефа занят смещением до вершины. */
export function isCliffFoot(land: Land, x: number, y: number): boolean {
  const chunk = chunkAt(land, x, y)
  const index = tileOffset(x, y)
  return chunk[index] !== Terrain.Mountain && (chunk[index + 3] & FOOT_BIT) !== 0
}

/** Здания проверяет симуляция. По кромке обрыва может пройти только пехота. */
export function isPassableAt(land: Land, x: number, y: number, foot: boolean): boolean {
  const chunk = chunkAt(land, x, y)
  const index = tileOffset(x, y)
  return isPassable(chunk[index] as Terrain) && (foot || (chunk[index + 3] & FOOT_BIT) === 0)
}

/** Вершина горы, частью которой стоит тайл (x, y): центр и радиус в тайлах. null — тайл не гора. */
export function peakOf(land: Land, x: number, y: number): { x: number; y: number; radius: number } | null {
  const [terrain, , radius, offset] = tileBytes(land, x, y)
  if (terrain !== Terrain.Mountain) return null
  return { x: x + 0.5 + ((offset >> 4) - 8) / 2, y: y + 0.5 + ((offset & 15) - 8) / 2, radius: (radius / 255) * PEAK_RADIUS_SCALE }
}

/** Байты тайла без полей, выводимых из соседей. Этот формат используют сохранения и сетевые правки. */
export function tileBytes(land: Land, x: number, y: number): number[] {
  const bytes = new Array<number>(TILE_BYTES)
  writeStoredTile(chunkAt(land, x, y), tileOffset(x, y), bytes, 0, 1)
  return bytes
}
