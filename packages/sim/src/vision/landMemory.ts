import { patchSavedTile, saveLand, setTile, tileBytes, keyTile, tileKey, type TileEdit } from '@kharos/engine/terrain'
import { prepareDeposits } from '../terrain/deposits'
import { createRecall, knownValue, updateRecall, type Recall, type RecallLayer } from './recall'
import type { Sim } from '../state'

/**
 * Что игроки знают о карте. Карта у всех одна, но её правки (снесли гору, проложили пандус) игрок узнаёт, только
 * увидев: в тумане войны тайл остаётся для него таким, каким он его знал. Это память запоминаемого слоя (recall.ts):
 * помнится, каким был каждый изменённый тайл до первой правки, — это знают все, — и что из правок знает каждый игрок.
 * Неизменённые тайлы у всех одинаковы и не помнятся.
 *
 * Тайлы здесь — хранимые байты (см. tileBytes), в памяти — одним числом (packTile).
 */
export interface LandMemory extends Recall {
  /** Каким был изменённый тайл до первой правки, по tileKey. */
  original: Map<number, number>
  /** Тайлы, изменённые с прошлой сверки. */
  forVision: Set<number>
  /** Тайлы для полной видимости редактора с предыдущей рассылки хоста, в том числе между тиками. */
  forEditor: Set<number>
}

/** В сохранении: изменённые тайлы — x, y и исходные байты подряд; знание игроков — x, y и байты подряд. */
export interface LandMemorySave {
  original: number[]
  known: Record<string, number[]>
}

/** Хранимые байты тайла одним числом и обратно. */
export const packTile = (tile: readonly number[], at = 0) => (tile[at] | (tile[at + 1] << 8) | (tile[at + 2] << 16) | (tile[at + 3] << 24)) >>> 0
const unpackTile = (value: number) => [value & 255, (value >>> 8) & 255, (value >>> 16) & 255, value >>> 24]

function loadTiles(flat: readonly number[]) {
  const tiles = new Map<number, number>()
  for (let i = 0; i + 5 < flat.length; i += 6) tiles.set(tileKey(flat[i], flat[i + 1]), packTile(flat, i + 2))
  return tiles
}

function appendTile(edits: number[], key: number, value: number) {
  const { x, y } = keyTile(key)
  edits.push(x, y, ...unpackTile(value))
}

function saveTiles(tiles: ReadonlyMap<number, number>) {
  const flat: number[] = []
  for (const [key, value] of tiles) appendTile(flat, key, value)
  return flat
}

export function createLandMemory(save?: LandMemorySave): LandMemory {
  const memory: LandMemory = { ...createRecall(), original: loadTiles(save?.original ?? []), forVision: new Set(), forEditor: new Set() }
  if (save) for (const [player, flat] of Object.entries(save.known)) memory.known.set(Number(player), loadTiles(flat))
  return memory
}

export function saveLandMemory(memory: LandMemory): LandMemorySave {
  const known: Record<string, number[]> = {}
  for (const [player, tiles] of memory.known) known[player] = saveTiles(tiles)
  return { original: saveTiles(memory.original), known }
}

/** Земля как запоминаемый слой: общее — тайл до первой правки, правки ничьи. */
const landLayer = (sim: Sim): RecallLayer => ({
  actual: (x, y) => packTile(tileBytes(sim.land, x, y)),
  common: (key, actual) => sim.landMemory.original.get(key) ?? actual,
  tiles: () => sim.landMemory.original.keys(),
})

export type EditMode = 'map' | 'game'

/** Правка исходной карты сразу известна всем. Правку в идущей партии игрок узнаёт по обзору. */
export function recordLandEdit(sim: Sim, x: number, y: number, mode: EditMode = 'game') {
  const memory = sim.landMemory
  const key = tileKey(x, y)
  if (mode === 'map') {
    memory.original.delete(key)
    for (const known of memory.known.values()) known.delete(key)
    return
  }
  if (!memory.original.has(key)) memory.original.set(key, packTile(tileBytes(sim.land, x, y)))
  memory.forVision.add(key)
  memory.forEditor.add(key)
}

/** Меняет тайл мира. Кто из игроков видит его сейчас, узнает об этом при сверке, см. updateLandMemory. */
export function editTile(sim: Sim, x: number, y: number, edit: TileEdit) {
  // Месторождения вокруг считаются по карте до правки: правка их не создаёт и не двигает.
  prepareDeposits(sim, x, y, x, y)
  recordLandEdit(sim, x, y)
  setTile(sim.land, x, y, edit)
}

/** Система тика, после обзора: игроки узнают изменённые тайлы, которые видят, см. recall.ts. */
export function updateLandMemory(sim: Sim) {
  const memory = sim.landMemory
  if (!memory.original.size) return
  updateRecall(sim, memory, landLayer(sim), memory.forVision)
  memory.forVision.clear()
}

/** Правки, которые игрок узнал с прошлого вызова: x, y и байты тайла подряд, см. applyEdits. */
export function takeLearned(sim: Sim, player: number): number[] {
  const memory = sim.landMemory
  const learned = memory.learned.get(player)
  if (!learned?.size) return []
  memory.learned.delete(player)
  const layer = landLayer(sim)
  const edits: number[] = []
  for (const key of learned) appendTile(edits, key, knownValue(memory, layer, player, key))
  return edits
}

/** Всё, что игрок знает об изменённых тайлах иначе, чем исходная карта: правки поверх pristineLand при подключении. */
export function knownEdits(memory: LandMemory, player: number): number[] {
  const edits: number[] = []
  for (const [key, value] of memory.known.get(player) ?? []) {
    if (value !== memory.original.get(key)) appendTile(edits, key, value)
  }
  return edits
}

/** Забирает правки для одной рассылки всем редакторам. Новые правки копятся до следующей. */
export function takeEditorTiles(memory: LandMemory): ReadonlySet<number> | undefined {
  if (!memory.forEditor.size) return
  const tiles = memory.forEditor
  memory.forEditor = new Set()
  return tiles
}

/** Указанные тайлы в их текущем виде. При входе редактора нужны все правки мира. */
export function currentEdits(sim: Sim, keys: Iterable<number> = sim.landMemory.original.keys()): number[] {
  const edits: number[] = []
  for (const key of keys) {
    const { x, y } = keyTile(key)
    edits.push(x, y, ...tileBytes(sim.land, x, y))
  }
  return edits
}

/** Карта, какой её знают все до правок: saveLand с изменёнными тайлами в исходном виде. Её шлют всем одинаковой. */
export function pristineLand(sim: Sim): Uint8Array {
  const bytes = saveLand(sim.land)
  for (const [key, value] of sim.landMemory.original) {
    const { x, y } = keyTile(key)
    patchSavedTile(bytes, x, y, unpackTile(value))
  }
  return bytes
}
