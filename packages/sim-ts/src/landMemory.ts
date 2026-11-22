import { patchSavedTile, saveLand, setTile, tileBytes, keyTile, tileKey, type TileEdit } from '@kharos/shared/terrain'
import { prepareDeposits } from './deposits'
import { createRecall, knownValue, updateRecall, type Recall, type RecallLayer } from './recall'
import type { Sim } from './sim'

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
  original: Map<number, { x: number; y: number; tile: number[] }>
  /** Тайлы, изменённые с прошлой сверки. */
  edited: Set<number>
}

/** В сохранении: изменённые тайлы — x, y и исходные байты подряд; знание игроков — x, y и байты подряд. */
export interface LandMemorySave {
  original: number[]
  known: Record<string, number[]>
}

/** Хранимые байты тайла одним числом и обратно. */
export const packTile = (tile: readonly number[]) => (tile[0] | (tile[1] << 8) | (tile[2] << 16) | (tile[3] << 24)) >>> 0
const unpackTile = (value: number) => [value & 255, (value >>> 8) & 255, (value >>> 16) & 255, value >>> 24]

export function createLandMemory(save?: LandMemorySave): LandMemory {
  const memory: LandMemory = { ...createRecall(), original: new Map(), edited: new Set() }
  if (!save) return memory
  for (let i = 0; i + 5 < save.original.length; i += 6) {
    const [x, y, ...tile] = save.original.slice(i, i + 6)
    memory.original.set(tileKey(x, y), { x, y, tile })
  }
  for (const [player, flat] of Object.entries(save.known)) {
    const known = new Map<number, number>()
    for (let i = 0; i + 5 < flat.length; i += 6) known.set(tileKey(flat[i], flat[i + 1]), packTile(flat.slice(i + 2, i + 6)))
    memory.known.set(Number(player), known)
  }
  return memory
}

export function saveLandMemory(memory: LandMemory): LandMemorySave {
  const original: number[] = []
  for (const { x, y, tile } of memory.original.values()) original.push(x, y, ...tile)
  const known: Record<string, number[]> = {}
  for (const [player, tiles] of memory.known) {
    const flat: number[] = []
    for (const [key, value] of tiles) {
      const { x, y } = keyTile(key)
      flat.push(x, y, ...unpackTile(value))
    }
    known[player] = flat
  }
  return { original, known }
}

/** Земля как запоминаемый слой: общее — тайл до первой правки, правки ничьи. */
const landLayer = (sim: Sim): RecallLayer => ({
  actual: (x, y) => packTile(tileBytes(sim.land, x, y)),
  common(key, actual) {
    const original = sim.landMemory.original.get(key)
    return original ? packTile(original.tile) : actual
  },
  tiles: () => sim.landMemory.original.keys(),
})

/** Перед записью в живом мире запоминает исходные байты тайла и ставит его на сверку обзора. */
export function recordLandEdit(sim: Sim, x: number, y: number) {
  const key = tileKey(x, y)
  if (!sim.landMemory.original.has(key)) sim.landMemory.original.set(key, { x, y, tile: tileBytes(sim.land, x, y) })
  sim.landMemory.edited.add(key)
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
  const edited = [...memory.edited]
  memory.edited.clear()
  updateRecall(sim, memory, landLayer(sim), edited)
}

/** Правки, которые игрок узнал с прошлого вызова: x, y и байты тайла подряд, см. applyEdits. */
export function takeLearned(sim: Sim, player: number): number[] {
  const memory = sim.landMemory
  const learned = memory.learned.get(player)
  if (!learned?.size) return []
  memory.learned.delete(player)
  const layer = landLayer(sim)
  const edits: number[] = []
  for (const key of learned) {
    const { x, y } = keyTile(key)
    edits.push(x, y, ...unpackTile(knownValue(memory, layer, player, key)))
  }
  return edits
}

/** Всё, что игрок знает об изменённых тайлах иначе, чем исходная карта: правки поверх pristineLand при подключении. */
export function knownEdits(memory: LandMemory, player: number): number[] {
  const edits: number[] = []
  for (const [key, value] of memory.known.get(player) ?? []) {
    const original = memory.original.get(key)
    if (original && value === packTile(original.tile)) continue
    const { x, y } = keyTile(key)
    edits.push(x, y, ...unpackTile(value))
  }
  return edits
}

/** Карта, какой её знают все до правок: saveLand с изменёнными тайлами в исходном виде. Её шлют всем одинаковой. */
export function pristineLand(sim: Sim): Uint8Array {
  const bytes = saveLand(sim.land)
  for (const { x, y, tile } of sim.landMemory.original.values()) patchSavedTile(bytes, x, y, tile)
  return bytes
}
