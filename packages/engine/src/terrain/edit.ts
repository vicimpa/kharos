import { chunkIndex, chunkOf, tileKey, tileOffset } from './area'
import { getChunk, type Land } from './land'
import { DERIVE_MARGIN, deriveChunk } from './relief'
import { Dunes, TILE_BYTES, Terrain, packRelief, peakOffset, radiusByte } from './tile'

/** Каким становится тайл: тип (кроме гор), биом в упаковке packBiome, ярус, обрывистость кромки и барханы песка. */
export interface TileEdit {
  terrain: Terrain
  biome: number
  tier: number
  cliff: boolean
  dunes?: Dunes
}

/** Правит обычный тайл в границах карты. Видимость правок ведёт симуляция. */
export function setTile(land: Land, x: number, y: number, edit: TileEdit) {
  if (edit.terrain === Terrain.Mountain) return
  const dunes = edit.terrain === Terrain.Sand ? edit.dunes : Dunes.Natural
  writeTile(land, x, y, [edit.terrain, edit.biome, 0, packRelief(edit.tier, edit.cliff, dunes)])
}

/** Задаёт тайл горы, если смещение до вершины помещается в байт. */
export function setPeakTile(land: Land, x: number, y: number, biome: number, peakX: number, peakY: number, radius: number) {
  const offset = peakOffset(x, y, peakX, peakY)
  if (offset >= 0) writeTile(land, x, y, [Terrain.Mountain, biome, radiusByte(radius), offset])
}

/** Тайл за краем карты принадлежит генератору. */
function writeTile(land: Land, x: number, y: number, bytes: number[], offset = 0) {
  const chunkX = chunkOf(x)
  const chunkY = chunkOf(y)
  if (chunkIndex(land.area, chunkX, chunkY) < 0) return
  // Собираем соседей до замены тайла, пока генератор ещё даёт им исходное значение.
  const touched = land.pending ?? new Map<number, [number, number]>()
  for (let cy = chunkOf(y - DERIVE_MARGIN); cy <= chunkOf(y + DERIVE_MARGIN); cy++) {
    for (let cx = chunkOf(x - DERIVE_MARGIN); cx <= chunkOf(x + DERIVE_MARGIN); cx++) {
      if (chunkIndex(land.area, cx, cy) < 0) continue
      const key = tileKey(cx, cy)
      if (touched.has(key)) continue
      getChunk(land, cx, cy)
      touched.set(key, [cx, cy])
    }
  }
  const chunk = getChunk(land, chunkX, chunkY)
  const index = tileOffset(x, y)
  for (let plane = 0; plane < TILE_BYTES; plane++) chunk[index + plane] = bytes[offset + plane]
  land.revision++
  if (!land.pending) derive(land, touched.values())
}

/** Пересчитывает рельеф и отмечает затронутые чанки для перерисовки. */
function derive(land: Land, chunks: Iterable<[number, number]>) {
  for (const [cx, cy] of chunks) {
    deriveChunk(land, land.owned[chunkIndex(land.area, cx, cy)]!, cx, cy)
    land.revisions.set(tileKey(cx, cy), land.revision)
  }
}

/** Правки записываются сразу. Внешний пакет пересчитывает рельеф каждого затронутого чанка один раз. */
export function batchLand(land: Land, edit: () => void) {
  if (land.pending) return edit()
  land.pending = new Map()
  try {
    edit()
  } finally {
    const chunks = land.pending.values()
    land.pending = null
    derive(land, chunks)
  }
}

/** Накладывает правки: x, y и хранимые байты тайла (см. tileBytes) подряд. */
export function applyEdits(land: Land, edits: number[]) {
  batchLand(land, () => {
    const stride = 2 + TILE_BYTES
    for (let i = 0; i + stride <= edits.length; i += stride) writeTile(land, edits[i], edits[i + 1], edits, i + 2)
  })
}
