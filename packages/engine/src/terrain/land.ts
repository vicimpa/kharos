import type { GeneratorConfig } from './generatorConfig'
import { chunkIndex, tileOffset, type LandArea } from './landArea'
import { DERIVE_MARGIN, deriveChunk } from './terrainRelief'
import { generateChunk, sampleTerrain } from './terrainGeneration'
import { Biome, CHUNK_SIZE, CLIFF_BIT, DUNE_SHIFT, Dunes, FOOT_BIT, PEAK_RADIUS_SCALE, TILE_BYTES, Terrain, peakOffset, radiusByte, tileKey, writeStoredTile } from './terrainTile'

const MAX_CACHED_CHUNKS = 4096

/** Внутри area чанки принадлежат миру и сохраняются. За её краем хранится кэш генератора. */
export interface Land {
  /** Прочитана из файла. У только что загруженной карты revision тоже начинается с нуля. */
  loaded?: true
  config: GeneratorConfig
  /** Область карты мира; null — карты нет, вся местность из генератора (предпросмотр, отладка). */
  area: LandArea | null
  /** Чанки карты по номеру (y * width + x) в области; undefined — ещё не собран. */
  owned: (Uint8Array | undefined)[]
  /** Кэш чанков вне области. Ключ — координаты чанка одним числом, см. tileKey. */
  chunks: Map<number, Uint8Array>
  /** Чанк, к которому обращались последним: соседние тайлы спрашивают подряд. */
  last: Uint8Array | null
  lastKey: number
  /** Растёт с каждой правкой карты; по revisions — у каких чанков: окно на видеокарте перечитывает только их. */
  revision: number
  revisions: Map<number, number>
  /** Идёт пакетная правка (см. batchLand): чанки, которые пересчитать в её конце, по tileKey. null — правок пакетом нет. */
  pending?: Map<number, [number, number]> | null
}

export function createLand(config: GeneratorConfig, area: LandArea | null = null): Land {
  const owned: (Uint8Array | undefined)[] = area ? new Array(area.width * area.height) : []
  return { config, area, owned, chunks: new Map(), last: null, lastKey: 0, revision: 0, revisions: new Map() }
}

export function isBuildable(terrain: Terrain): boolean {
  return terrain === Terrain.Rock
}

/** Пройти по тайлу может наземный юнит: всюду, кроме гор. Болото и песок замедляют, см. Rules. */
export function isPassable(terrain: Terrain): boolean {
  return terrain !== Terrain.Mountain
}

/** Для мини-карты: использует готовый чанк с правками, а несобранный чанк не загружает ради одной точки. */
export function sampleLand(land: Land, x: number, y: number): { terrain: Terrain; biome: Biome } {
  const chunkX = Math.floor(x / CHUNK_SIZE)
  const chunkY = Math.floor(y / CHUNK_SIZE)
  const chunk = land.owned[chunkIndex(land.area, chunkX, chunkY)]
  if (!chunk) return sampleTerrain(land.config, x, y)
  const index = tileOffset(Math.floor(x), Math.floor(y), chunkX, chunkY)
  return { terrain: chunk[index] as Terrain, biome: (chunk[index + 1] >> 6) as Biome }
}

/** Возвращает чанк по его координатам (в чанках), собирая при первом обращении. */
export function getChunk(land: Land, chunkX: number, chunkY: number): Uint8Array {
  const key = tileKey(chunkX, chunkY)
  if (land.last && land.lastKey === key) return land.last
  const owned = chunkIndex(land.area, chunkX, chunkY)
  let chunk = owned >= 0 ? land.owned[owned] : land.chunks.get(key)
  if (!chunk) {
    chunk = generateChunk(land.config, chunkX, chunkY)
    if (owned >= 0) land.owned[owned] = chunk
    deriveChunk(land, chunk, chunkX, chunkY)
    if (owned < 0) {
      land.chunks.set(key, chunk)
      if (land.chunks.size > MAX_CACHED_CHUNKS) {
        // Самый старый чанк можно выбросить: он детерминированно сгенерируется заново.
        land.chunks.delete(land.chunks.keys().next().value!)
      }
    }
  }
  land.last = chunk
  land.lastKey = key
  return chunk
}

/** Основной биом в точке. */
export function biomeAt(land: Land, x: number, y: number): Biome {
  const chunkX = Math.floor(x / CHUNK_SIZE)
  const chunkY = Math.floor(y / CHUNK_SIZE)
  const chunk = getChunk(land, chunkX, chunkY)
  const index = tileOffset(Math.floor(x), Math.floor(y), chunkX, chunkY)
  return (chunk[index + 1] >> 6) as Biome
}

/** Тайл у подножия обрыва, см. FOOT_BIT. */
export function isCliffFoot(land: Land, x: number, y: number): boolean {
  const chunkX = Math.floor(x / CHUNK_SIZE)
  const chunkY = Math.floor(y / CHUNK_SIZE)
  const chunk = getChunk(land, chunkX, chunkY)
  const index = tileOffset(Math.floor(x), Math.floor(y), chunkX, chunkY)
  return chunk[index] !== Terrain.Mountain && (chunk[index + 3] & FOOT_BIT) !== 0
}

/** Проходимость местности, без учёта зданий. Пехота может пройти по кромке обрыва. */
export function isPassableAt(land: Land, x: number, y: number, foot: boolean): boolean {
  const chunkX = Math.floor(x / CHUNK_SIZE)
  const chunkY = Math.floor(y / CHUNK_SIZE)
  const chunk = getChunk(land, chunkX, chunkY)
  const index = tileOffset(Math.floor(x), Math.floor(y), chunkX, chunkY)
  return isPassable(chunk[index] as Terrain) && (foot || (chunk[index + 3] & FOOT_BIT) === 0)
}

export function terrainAt(land: Land, x: number, y: number): Terrain {
  const chunkX = Math.floor(x / CHUNK_SIZE)
  const chunkY = Math.floor(y / CHUNK_SIZE)
  const chunk = getChunk(land, chunkX, chunkY)
  const index = tileOffset(Math.floor(x), Math.floor(y), chunkX, chunkY)
  return chunk[index] as Terrain
}

/** Номер правки чанка: окно на видеокарте сравнивает его с тем, что уже загрузило. 0 — чанк не правили. */
export const chunkRevision = (land: Land, chunkX: number, chunkY: number) => land.revisions.get(tileKey(chunkX, chunkY)) ?? 0

/** Каким становится тайл: тип (кроме гор), биом в упаковке packBiome, ярус, обрывистость кромки и барханы песка. */
export interface TileEdit {
  terrain: Terrain
  biome: number
  tier: number
  cliff: boolean
  dunes?: Dunes
}

/**
 * Меняет тайл карты. Вне области карты ничего не делает: край мира — из генератора. Пересчитывает глубину в песках
 * и STEP_BIT соседей. Правки мира идут через editTile (landMemory.ts): он помнит, кто из игроков что знает.
 */
export function setTile(land: Land, x: number, y: number, edit: TileEdit) {
  if (edit.terrain === Terrain.Mountain) return
  const dunes = edit.terrain === Terrain.Sand ? (edit.dunes ?? Dunes.Natural) << DUNE_SHIFT : 0
  writeTile(land, x, y, [edit.terrain, edit.biome, 0, (edit.tier & 3) | (edit.cliff ? CLIFF_BIT : 0) | dunes])
}

/**
 * Ставит на тайл (x, y) часть горы с вершиной в (peakX, peakY) радиуса radius тайлов. Вершина — не дальше 4 тайлов
 * от тайла по каждой оси, радиус — до PEAK_RADIUS_SCALE: так они укладываются в байты тайла, см. generateChunk.
 */
export function setPeakTile(land: Land, x: number, y: number, biome: number, peakX: number, peakY: number, radius: number) {
  const offset = peakOffset(x, y, peakX, peakY)
  if (offset >= 0) writeTile(land, x, y, [Terrain.Mountain, biome, radiusByte(radius), offset])
}

/** Вершина горы, частью которой стоит тайл (x, y): центр и радиус в тайлах. null — тайл не гора. */
export function peakOf(land: Land, x: number, y: number): { x: number; y: number; radius: number } | null {
  const [terrain, , radius, offset] = tileBytes(land, x, y)
  if (terrain !== Terrain.Mountain) return null
  return { x: x + 0.5 + ((offset >> 4) - 8) / 2, y: y + 0.5 + ((offset & 15) - 8) / 2, radius: (radius / 255) * PEAK_RADIUS_SCALE }
}

/** Самый большой радиус вершины, при котором все её тайлы укладываются в смещение до 4 тайлов, см. setPeakTile. */
export const MAX_PEAK_RADIUS = 2.75

/**
 * Записывает хранимые байты тайла (см. tileBytes). Вне области карты ничего не делает: край мира — из генератора.
 * Пересчитывает глубину в песках и STEP_BIT соседей.
 */
function writeTile(land: Land, x: number, y: number, bytes: number[], offset = 0) {
  const chunkX = Math.floor(x / CHUNK_SIZE)
  const chunkY = Math.floor(y / CHUNK_SIZE)
  if (chunkIndex(land.area, chunkX, chunkY) < 0) return
  // Соседи, которые выводят что-то из этого тайла, собираются до правки: несобранный посчитал бы его по генератору.
  const touched: [number, number][] = []
  for (let cy = Math.floor((y - DERIVE_MARGIN) / CHUNK_SIZE); cy <= Math.floor((y + DERIVE_MARGIN) / CHUNK_SIZE); cy++) {
    for (let cx = Math.floor((x - DERIVE_MARGIN) / CHUNK_SIZE); cx <= Math.floor((x + DERIVE_MARGIN) / CHUNK_SIZE); cx++) {
      if (chunkIndex(land.area, cx, cy) < 0) continue
      getChunk(land, cx, cy)
      touched.push([cx, cy])
    }
  }
  const chunk = getChunk(land, chunkX, chunkY)
  const index = tileOffset(x, y, chunkX, chunkY)
  for (let plane = 0; plane < TILE_BYTES; plane++) chunk[index + plane] = bytes[offset + plane]
  land.revision++
  if (land.pending) for (const [cx, cy] of touched) land.pending.set(tileKey(cx, cy), [cx, cy])
  else derive(land, touched)
}

/** Пересчитывает выводимое у чанков карты и отмечает их правку. */
function derive(land: Land, chunks: Iterable<[number, number]>) {
  for (const [cx, cy] of chunks) {
    deriveChunk(land, land.owned[chunkIndex(land.area, cx, cy)]!, cx, cy)
    land.revisions.set(tileKey(cx, cy), land.revision)
  }
}

/**
 * Правит карту пакетом: правки внутри edit пишутся сразу, а выводимое (глубина песков, перепады, подножия) соседние
 * чанки пересчитывают один раз в конце. Так кисть на сотню тайлов не пересчитывает чанки сотню раз. Внутри пакета
 * выводимое у правленых тайлов ещё прежнее.
 */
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

/**
 * Хранимые байты тайла: тип, биом, байт вершины и рельеф без выводимого (у не-гор третий байт и STEP_BIT — 0).
 * Так тайл лежит в saveLand и ходит в правках.
 */
export function tileBytes(land: Land, x: number, y: number): number[] {
  const chunkX = Math.floor(x / CHUNK_SIZE)
  const chunkY = Math.floor(y / CHUNK_SIZE)
  const chunk = getChunk(land, chunkX, chunkY)
  const index = tileOffset(x, y, chunkX, chunkY)
  const bytes = new Array<number>(TILE_BYTES)
  writeStoredTile(chunk, index, bytes, 0, 1)
  return bytes
}

/** Накладывает правки: x, y и хранимые байты тайла (см. tileBytes) подряд. */
export function applyEdits(land: Land, edits: number[]) {
  batchLand(land, () => {
    for (let i = 0; i + 5 < edits.length; i += 6) writeTile(land, edits[i], edits[i + 1], edits, i + 2)
  })
}
