import { generateChunk, type GeneratorConfig } from './terrainGeneration'
import { CHUNK_SIZE, TILE_BYTES, Terrain } from './terrainTile'
import { createLand, DERIVED_BITS, deriveChunk, getChunk, type Land, type LandArea } from './land'

const LAND_FORMAT = 1
const LAND_HEADER = 1 + 4 * 4
const TILES_PER_CHUNK = CHUNK_SIZE * CHUNK_SIZE

function readArea(bytes: Uint8Array): LandArea {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  return {
    left: view.getInt32(1, true),
    top: view.getInt32(5, true),
    width: view.getInt32(9, true),
    height: view.getInt32(13, true),
  }
}

/** Подменяет тайл (x, y) в байтах saveLand хранимыми байтами tile. Тайл вне карты пропускает. */
export function patchSavedTile(bytes: Uint8Array, x: number, y: number, tile: number[]) {
  const { left, top, width, height } = readArea(bytes)
  const chunkX = Math.floor(x / CHUNK_SIZE)
  const chunkY = Math.floor(y / CHUNK_SIZE)
  const cx = chunkX - left
  const cy = chunkY - top
  if (cx < 0 || cy < 0 || cx >= width || cy >= height) return

  const chunkStart = (cy * width + cx) * TILES_PER_CHUNK
  const localX = x - chunkX * CHUNK_SIZE
  const localY = y - chunkY * CHUNK_SIZE
  const at = chunkStart + localY * CHUNK_SIZE + localX
  const tiles = width * height * TILES_PER_CHUNK
  for (let plane = 0; plane < TILE_BYTES; plane++) bytes[LAND_HEADER + tiles * plane + at] = tile[plane]
}

/**
 * Карта мира в байты. Тайлы лежат плоскостями — сначала все типы, потом все биомы и т. д.: однородное подряд
 * сжимается в разы лучше. То, что выводится из соседей (глубина в песках, STEP_BIT), не хранится. Несобранные
 * чанки собираются. Заголовок: формат (1 байт), область в чанках (left, top, width, height — int32).
 */
export function saveLand(land: Land): Uint8Array {
  const area = land.area
  if (!area) throw new Error('У местности нет карты мира')
  // Сначала все несобранные чанки, потом их производные: тогда соседи берутся из карты, а не считаются генератором заново.
  const fresh: number[] = []
  for (let n = 0; n < area.width * area.height; n++) {
    if (land.owned[n]) continue
    land.owned[n] = generateChunk(land.config, area.left + (n % area.width), area.top + Math.floor(n / area.width))
    fresh.push(n)
  }
  for (const n of fresh) deriveChunk(land, land.owned[n]!, area.left + (n % area.width), area.top + Math.floor(n / area.width))
  const tiles = area.width * area.height * TILES_PER_CHUNK
  const bytes = new Uint8Array(LAND_HEADER + tiles * TILE_BYTES)
  const view = new DataView(bytes.buffer)
  bytes[0] = LAND_FORMAT
  view.setInt32(1, area.left, true)
  view.setInt32(5, area.top, true)
  view.setInt32(9, area.width, true)
  view.setInt32(13, area.height, true)
  let at = 0
  for (let cy = 0; cy < area.height; cy++) {
    for (let cx = 0; cx < area.width; cx++) {
      const chunk = getChunk(land, area.left + cx, area.top + cy)
      for (let i = 0; i < TILES_PER_CHUNK; i++, at++) {
        const index = i * TILE_BYTES
        const mountain = chunk[index] === Terrain.Mountain
        bytes[LAND_HEADER + at] = chunk[index]
        bytes[LAND_HEADER + tiles + at] = chunk[index + 1]
        bytes[LAND_HEADER + tiles * 2 + at] = mountain ? chunk[index + 2] : 0
        bytes[LAND_HEADER + tiles * 3 + at] = mountain ? chunk[index + 3] : chunk[index + 3] & ~DERIVED_BITS
      }
    }
  }
  return bytes
}

/** Местность из saveLand. Бросает ошибку, если байты не карта. */
export function loadLand(config: GeneratorConfig, bytes: Uint8Array): Land {
  if (bytes.length < LAND_HEADER || bytes[0] !== LAND_FORMAT) throw new Error('Карта мира не читается')
  const area = readArea(bytes)
  const tiles = area.width * area.height * TILES_PER_CHUNK
  if (area.width <= 0 || area.height <= 0 || bytes.length !== LAND_HEADER + tiles * TILE_BYTES) throw new Error('Карта мира не читается')
  const land = createLand(config, area)
  land.loaded = true
  let at = 0
  for (let n = 0; n < area.width * area.height; n++) {
    const chunk = new Uint8Array(TILES_PER_CHUNK * TILE_BYTES)
    for (let i = 0; i < TILES_PER_CHUNK; i++, at++) {
      const index = i * TILE_BYTES
      chunk[index] = bytes[LAND_HEADER + at]
      chunk[index + 1] = bytes[LAND_HEADER + tiles + at]
      chunk[index + 2] = bytes[LAND_HEADER + tiles * 2 + at]
      chunk[index + 3] = bytes[LAND_HEADER + tiles * 3 + at]
    }
    land.owned[n] = chunk
  }
  for (let n = 0; n < area.width * area.height; n++) {
    deriveChunk(land, land.owned[n]!, area.left + (n % area.width), area.top + Math.floor(n / area.width))
  }
  return land
}
