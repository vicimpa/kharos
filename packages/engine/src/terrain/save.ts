import { TILES_PER_CHUNK, chunkIndex, chunkOf, tileIndex, type LandArea } from './area'
import type { GeneratorConfig } from './generation/config'
import { createLand, deriveOwned, prepareLand, type Land } from './land'
import { TILE_BYTES, writeStoredTile } from './tile'

const LAND_FORMAT = 1
const LAND_HEADER = 1 + 4 * 4

/** Проверка заголовка и размера карты без выделения чанков. */
export function savedArea(bytes: Uint8Array): LandArea | null {
  if (bytes.length < LAND_HEADER || bytes[0] !== LAND_FORMAT) return null
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const area = {
    left: view.getInt32(1, true),
    top: view.getInt32(5, true),
    width: view.getInt32(9, true),
    height: view.getInt32(13, true),
  }
  const tiles = area.width * area.height * TILES_PER_CHUNK
  return area.width > 0 && area.height > 0 && bytes.length === LAND_HEADER + tiles * TILE_BYTES ? area : null
}

/** Подменяет тайл (x, y) в байтах saveLand хранимыми байтами tile. Тайл вне карты пропускает. */
export function patchSavedTile(bytes: Uint8Array, x: number, y: number, tile: number[]) {
  const area = savedArea(bytes)
  if (!area) throw new Error('Карта мира не читается')
  const chunkX = chunkOf(x)
  const chunkY = chunkOf(y)
  const n = chunkIndex(area, chunkX, chunkY)
  if (n < 0) return
  const at = n * TILES_PER_CHUNK + tileIndex(x, y)
  const tiles = area.width * area.height * TILES_PER_CHUNK
  for (let plane = 0; plane < TILE_BYTES; plane++) bytes[LAND_HEADER + tiles * plane + at] = tile[plane]
}

/**
 * Карта мира в байты. Тайлы лежат плоскостями — сначала все типы, потом все биомы и т. д.: однородное подряд
 * сжимается в разы лучше. То, что выводится из соседей (глубина в песках, STEP_BIT), не хранится. Несобранные
 * чанки собираются. Заголовок: формат (1 байт), область в чанках (left, top, width, height — int32).
 */
export function saveLand(land: Land): Uint8Array {
  const area = prepareLand(land)
  const tiles = area.width * area.height * TILES_PER_CHUNK
  const bytes = new Uint8Array(LAND_HEADER + tiles * TILE_BYTES)
  const view = new DataView(bytes.buffer)
  bytes[0] = LAND_FORMAT
  view.setInt32(1, area.left, true)
  view.setInt32(5, area.top, true)
  view.setInt32(9, area.width, true)
  view.setInt32(13, area.height, true)
  let at = 0
  for (const chunk of land.owned) {
    for (let i = 0; i < TILES_PER_CHUNK; i++, at++) {
      writeStoredTile(chunk!, i * TILE_BYTES, bytes, LAND_HEADER + at, tiles)
    }
  }
  return bytes
}

/** Местность из saveLand. Бросает ошибку, если байты не карта. */
export function loadLand(config: GeneratorConfig, bytes: Uint8Array): Land {
  const area = savedArea(bytes)
  if (!area) throw new Error('Карта мира не читается')
  const tiles = area.width * area.height * TILES_PER_CHUNK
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
  for (let n = 0; n < land.owned.length; n++) deriveOwned(land, n)
  return land
}
