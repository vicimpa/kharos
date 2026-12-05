import type { Land } from './land'
import { CHUNK_SIZE, chunkIndex, chunkOf, tileOffset } from './area'
import { generatedTile } from './generation/chunk'
import type { Peak } from './generation/peaks'
import { CLIFF_BIT, DERIVED_BITS, FOOT_BIT, MAX_TIER, STEP_BIT, TILE_BYTES, Terrain } from './tile'

/** Окно соседей для STEP_BIT: сверху больше — туда смотрит стенка обрыва. */
const STEP_UP = 2
const EDGE_RADIUS = 1

/** На сколько тайлов от края песков барханы сходят на нет: дальше глубина в песках равна 1. */
const SAND_REACH = 8
/** Поле вокруг чанка, которое смотрит deriveChunk: хватает и глубине песков, и STEP_BIT. */
export const DERIVE_MARGIN = Math.max(SAND_REACH, STEP_UP, EDGE_RADIUS)

/** Читаем готовый тайл или генерируем только недостающего соседа, включая горы на стыках чанков. */
function neighbor(land: Land, x: number, y: number, chunk: Uint8Array, chunkX: number, chunkY: number, peaks: Map<number, Peak[]>): [Terrain, number, boolean] {
  const cx = chunkOf(x)
  const cy = chunkOf(y)
  const tiles = cx === chunkX && cy === chunkY ? chunk : land.owned[chunkIndex(land.area, cx, cy)]
  if (!tiles) return generatedTile(land.config, x, y, peaks)
  const index = tileOffset(x, y)
  const terrain = tiles[index] as Terrain
  if (terrain === Terrain.Mountain) return [terrain, -1, false]
  return [terrain, tiles[index + 3] & MAX_TIER, (tiles[index + 3] & CLIFF_BIT) !== 0]
}

/** Перепад виден на две строки вверх. Подножие примыкает к более высокой обрывистой кромке. */
function reliefBits(tiers: Int8Array, cliffs: Uint8Array, at: number, span: number) {
  const tier = tiers[at]
  let bits = 0
  for (let dy = -STEP_UP; dy <= EDGE_RADIUS; dy++) {
    for (let dx = -EDGE_RADIUS; dx <= EDGE_RADIUS; dx++) {
      const near = at + dy * span + dx
      const other = tiers[near]
      if (other < 0 || other === tier) continue
      bits = STEP_BIT
      if (dy >= -EDGE_RADIUS && other > tier && cliffs[near]) return STEP_BIT | FOOT_BIT
    }
  }
  return bits
}

/** Расстояние до ближайшей границы песка за два прохода с шагами 1 и √2. */
function measureSandDepth(distance: Float32Array, span: number) {
  const relax = (i: number, j: number, cost: number) => {
    if (distance[j] + cost < distance[i]) distance[i] = distance[j] + cost
  }
  for (let y = 0; y < span; y++) {
    for (let x = 0; x < span; x++) {
      const i = y * span + x
      if (x > 0) relax(i, i - 1, 1)
      if (y > 0) {
        relax(i, i - span, 1)
        if (x > 0) relax(i, i - span - 1, Math.SQRT2)
        if (x < span - 1) relax(i, i - span + 1, Math.SQRT2)
      }
    }
  }
  for (let y = span - 1; y >= 0; y--) {
    for (let x = span - 1; x >= 0; x--) {
      const i = y * span + x
      if (x < span - 1) relax(i, i + 1, 1)
      if (y < span - 1) {
        relax(i, i + span, 1)
        if (x < span - 1) relax(i, i + span + 1, Math.SQRT2)
        if (x > 0) relax(i, i + span - 1, Math.SQRT2)
      }
    }
  }
}

/** Восстанавливает глубину песка, перепады и подножия обрывов. У гор эти байты заняты вершиной. */
export function deriveChunk(land: Land, chunk: Uint8Array, chunkX: number, chunkY: number) {
  const span = CHUNK_SIZE + DERIVE_MARGIN * 2
  const distance = new Float32Array(span * span)
  const tiers = new Int8Array(span * span)
  const cliffs = new Uint8Array(span * span)
  const peaks = new Map<number, Peak[]>()
  // За границей сохранённой карты продолжается её край. У внешних чанков соседей даёт генератор.
  const area = land.area
  const bounded = area && chunkIndex(area, chunkX, chunkY) >= 0
  const left = bounded ? area.left * CHUNK_SIZE : -Infinity
  const top = bounded ? area.top * CHUNK_SIZE : -Infinity
  const right = bounded ? (area.left + area.width) * CHUNK_SIZE - 1 : Infinity
  const bottom = bounded ? (area.top + area.height) * CHUNK_SIZE - 1 : Infinity
  for (let y = 0; y < span; y++) {
    const worldY = Math.max(top, Math.min(bottom, chunkY * CHUNK_SIZE + y - DERIVE_MARGIN))
    for (let x = 0; x < span; x++) {
      const worldX = Math.max(left, Math.min(right, chunkX * CHUNK_SIZE + x - DERIVE_MARGIN))
      const [terrain, tier, cliff] = neighbor(land, worldX, worldY, chunk, chunkX, chunkY, peaks)
      const i = y * span + x
      distance[i] = terrain === Terrain.Sand ? Infinity : 0
      tiers[i] = tier
      cliffs[i] = cliff ? 1 : 0
    }
  }

  measureSandDepth(distance, span)

  for (let y = 0; y < CHUNK_SIZE; y++) {
    for (let x = 0; x < CHUNK_SIZE; x++) {
      const index = (y * CHUNK_SIZE + x) * TILE_BYTES
      if (chunk[index] === Terrain.Mountain) continue
      const at = (y + DERIVE_MARGIN) * span + x + DERIVE_MARGIN
      // Тайл у самой кромки — 0, на SAND_REACH тайлов вглубь — 1.
      chunk[index + 2] = Math.round(Math.max(0, Math.min(1, (distance[at] - 0.5) / SAND_REACH)) * 255)
      chunk[index + 3] = (chunk[index + 3] & ~DERIVED_BITS) | reliefBits(tiers, cliffs, at, span)
    }
  }
}
