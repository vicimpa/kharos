import { chunkIndex, tileKey, type LandArea } from './area'
import { generateChunk } from './generation/chunk'
import type { GeneratorConfig } from './generation/config'
import { deriveChunk } from './relief'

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

/** Номер правки чанка: окно на видеокарте сравнивает его с тем, что уже загрузило. 0 — чанк не правили. */
export const chunkRevision = (land: Land, chunkX: number, chunkY: number) => land.revisions.get(tileKey(chunkX, chunkY)) ?? 0

/** Все соседние чанки загружены до вычисления рельефа. Так он не зависит от порядка загрузки. */
export function deriveOwned(land: Land, index: number) {
  const { left, top, width } = land.area!
  deriveChunk(land, land.owned[index]!, left + index % width, top + Math.floor(index / width))
}

/** Перед сохранением материализуем только недостающие чанки карты. */
export function prepareLand(land: Land) {
  const { area, owned } = land
  if (!area) throw new Error('У местности нет карты мира')
  const fresh: number[] = []
  for (let i = 0; i < owned.length; i++) {
    if (owned[i]) continue
    const x = area.left + i % area.width
    const y = area.top + Math.floor(i / area.width)
    owned[i] = generateChunk(land.config, x, y)
    fresh.push(i)
  }
  for (const index of fresh) deriveOwned(land, index)
  return area
}
