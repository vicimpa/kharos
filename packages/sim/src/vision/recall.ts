import { keyTile, tileKey } from '@kharos/engine/terrain'
import { alliesIn } from '../players/allies'
import type { Sim } from '../state'
import { TRACE_CELL } from '../terrain/traces'

/**
 * Память запоминаемого слоя мира: слой у всех один, но его изменения игрок узнаёт, только увидев,
 * — в тумане войны тайл остаётся для него таким, каким он его видел последним. Своё и союзное он знает всегда. Так
 * помнятся правки земли (landMemory.ts) и покрытие (paveMemory.ts): одно правило на все такие слои.
 *
 * Значение тайла — одно число (у земли — хранимые байты тайла, у покрытия — его код). Помнится только расхождение с
 * общим (RecallLayer.common): тем, что игрок знает, ничего не видев.
 */
export interface Recall {
  /** Что знает игрок иначе, чем общее: тайл (tileKey) → значение. */
  known: Map<number, Map<number, number>>
  /**
   * Где знание игрока может расходиться со слоем: изменилось с тех пор, как он смотрел. Разложено по ячейкам
   * RECALL_CELL: сверяются только ячейки в его обзоре, а изменённого вдали у него могут быть десятки тысяч тайлов.
   */
  stale: Map<number, Map<number, Set<number>>>
  /** Что игрок узнал с прошлого раза: по ним хост шлёт ему изменения, см. packages/session/src/replication/map.ts. */
  learned: Map<number, Set<number>>
  /** По какой ревизии обзора и составу союза уже сверялись отложенные изменения. */
  checked: Map<number, { sight: number; allies: readonly number[] }>
}

/** Запоминаемый слой: как его читает память. */
export interface RecallLayer {
  /** Значение тайла сейчас. */
  actual(x: number, y: number): number
  /** Что знает о тайле игрок, ничего о нём не узнававший: исходное у правок земли, «ничего» у покрытия. */
  common(key: number, actual: number): number
  /** Чьё это значение — тогда хозяин и союзники знают его сразу; undefined — ничьё. */
  owner?(value: number): number | undefined
  /** Тайлы, где слой может расходиться с общим: их сверяет новый игрок. */
  tiles(): Iterable<number>
}

/** Сторона ячейки, по которым разложено несверенное, — как у следов: ячейки обзора хост считает той же стороны. */
const RECALL_CELL = TRACE_CELL

export const createRecall = (known = new Map<number, Map<number, number>>()): Recall => ({ known, stale: new Map(), learned: new Map(), checked: new Map() })

/** После нового старта слой будет сверяться по новому обзору игрока. */
export function forgetRecall(recall: Recall, player: number) {
  recall.known.delete(player)
  recall.stale.delete(player)
  recall.learned.delete(player)
  recall.checked.delete(player)
}

/** Ячейка RECALL_CELL тайла с ключом key, ключом tileKey от номера ячейки. */
function cellOf(key: number) {
  const { x, y } = keyTile(key)
  return tileKey(Math.floor(x / RECALL_CELL), Math.floor(y / RECALL_CELL))
}

/** Тайл ждёт сверки у игрока. */
function addStale(stale: Map<number, Set<number>>, key: number) {
  const cell = cellOf(key)
  const keys = stale.get(cell)
  if (keys) keys.add(key)
  else stale.set(cell, new Set([key]))
}

/** Что знает игрок о тайле. */
export const knownValue = (recall: Recall, layer: RecallLayer, player: number, key: number) => {
  const value = recall.known.get(player)?.get(key)
  if (value !== undefined) return value
  const { x, y } = keyTile(key)
  return layer.common(key, layer.actual(x, y))
}

/**
 * Заводит игроку сверку: сверить со слоем надо и то, что он знает, и всё, где слой расходится с общим. Новый игрок не
 * знает ничего и узнаёт своё сразу, чужое — увидев.
 */
function track(recall: Recall, layer: RecallLayer, player: number) {
  let stale = recall.stale.get(player)
  if (stale) return stale
  let known = recall.known.get(player)
  if (!known) recall.known.set(player, (known = new Map()))
  stale = new Map()
  for (const key of known.keys()) addStale(stale, key)
  for (const key of layer.tiles()) addStale(stale, key)
  recall.stale.set(player, stale)
  return stale
}

/**
 * Сверка после обзора: changed — тайлы слоя, изменившиеся с прошлого раза, — ждут сверки у каждого игрока. Своё и
 * союзное игрок узнаёт в тот же тик. Чужое сверяется при изменении тайла или обзора.
 */
export function updateRecall(sim: Sim, recall: Recall, layer: RecallLayer, changed: ReadonlySet<number>) {
  for (const stale of recall.stale.values()) for (const key of changed) addStale(stale, key)
  for (const player of sim.vision.players()) track(recall, layer, player)
  for (const [player, stale] of recall.stale) {
    if (!stale.size) continue
    const sight = sim.vision.field(player).changed
    const allies = layer.owner ? alliesIn(sim.world, player) : []
    const checked = recall.checked.get(player)
    const teamChanged = layer.owner && (!checked || checked.allies.length !== allies.length || allies.some((id, i) => id !== checked.allies[i]))
    if (teamChanged) {
      for (const keys of stale.values()) learn(sim, recall, layer, player, stale, keys, allies)
    } else {
      if (changed.size) learn(sim, recall, layer, player, stale, changed, allies)
      if (checked?.sight === sight) continue
      for (const cell of sim.vision.seenCells(player, RECALL_CELL)) {
        const keys = stale.get(cell)
        if (keys) learn(sim, recall, layer, player, stale, keys, allies)
      }
    }
    recall.checked.set(player, { sight, allies })
  }
}

/** Игрок узнаёт тайлы из своего обзора и изменения собственности союза. */
function learn(sim: Sim, recall: Recall, layer: RecallLayer, player: number, stale: Map<number, Set<number>>, keys: Iterable<number>, team: readonly number[]) {
  const known = recall.known.get(player)!
  const ours = (value: number) => {
    const owner = layer.owner?.(value)
    return owner !== undefined && (owner === player || team.includes(owner))
  }
  const sees = sim.vision.seer(player)
  let learned = recall.learned.get(player)
  /** Тайл сверен: из несверенного уходит, а пустая ячейка — вместе с ним. */
  const settle = (key: number) => {
    const cell = cellOf(key)
    const keys = stale.get(cell)
    if (!keys) return
    keys.delete(key)
    if (!keys.size) stale.delete(cell)
  }
  for (const key of keys) {
    if (!stale.get(cellOf(key))?.has(key)) continue
    const { x, y } = keyTile(key)
    const actual = layer.actual(x, y)
    const common = layer.common(key, actual)
    const was = known.get(key) ?? common
    if (actual === was) {
      settle(key)
      continue
    }
    // Потерю своей дороги видно сразу. Какое чужое покрытие её заменило, игрок узнаёт при разведке.
    let value = actual
    if (!ours(actual) && !sees(x, y)) {
      if (!ours(was)) continue
      value = common
    }
    if (value === common) known.delete(key)
    else known.set(key, value)
    if (value === actual) settle(key)
    if (!learned) recall.learned.set(player, (learned = new Set()))
    learned.add(key)
  }
}
