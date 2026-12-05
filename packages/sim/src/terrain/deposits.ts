import type { Entity, WorldView } from '@kharos/engine/ecs'
import { layers } from '../data/layers'
import { DEPOSIT_KINDS, type DepositKind, type BiomeName } from '../data/deposits'
import { Biome, DEFAULT_CONFIG, biomeAt, hash, isBuildable, isCliffFoot, terrainAt, keyTile, tileKey } from '@kharos/engine/terrain'
import { Deposit, Position } from '../components'
import type { GameView, Sim } from '../state'
import type { VisionField } from '../vision/field'

export { DEPOSIT_KINDS, type DepositSpec, type DepositKind } from '../data/deposits'

/** Сторона клетки в тайлах: в каждой клетке мира не больше одного месторождения. */
export const DEPOSIT_CELL = layers.deposits.cell
/** Сторона месторождения в тайлах. Шахта встаёт ровно на него. */
export const DEPOSIT_SIZE = 2
/** Индекс — постоянный код вида. По тому же порядку генератор обходит доли биома. */
export const DEPOSIT_TYPES = (Object.keys(DEPOSIT_KINDS) as DepositKind[]).sort((a, b) => DEPOSIT_KINDS[a].code - DEPOSIT_KINDS[b].code)

const BIOME_NAMES: Record<Biome, BiomeName> = { [Biome.Erg]: 'erg', [Biome.SaltFlats]: 'saltFlats', [Biome.RedWastes]: 'redWastes', [Biome.Marsh]: 'marsh' }

/** Вид месторождения по биому и случайному числу от 0 до 1. */
function kindIn(biome: Biome, pick: number): DepositKind {
  const name = BIOME_NAMES[biome] ?? BIOME_NAMES[Biome.Erg]
  for (const kind of DEPOSIT_TYPES) {
    pick -= DEPOSIT_KINDS[kind].biomes[name]
    if (pick < 0) return kind
  }
  return 'metal'
}
/** Сколько мест в клетке пробуется, прежде чем решить, что скалы под месторождение в ней нет. */
const ATTEMPTS = 6
/** Сдвиг сида, чтобы месторождения не повторяли узор местности. */
const SALT = 17011

/** Месторождение: левый верхний тайл, что в нём лежит и какой запас был изначально. */
export interface DepositSpot {
  x: number
  y: number
  kind: DepositKind
  reserve: number
  /**
   * Кто его нашёл после появления или правки редактора. Такое месторождение могло встать там,
   * где игрок уже бывал, и знает о нём только тот, кто с тех пор видел его место. Нет поля — знает всякий, кто разведал.
   */
  found?: number[]
}

/**
 * Ушедшее месторождение, которое игроки ещё помнят: им оно шлётся, как прежде, пока они не увидят его место снова.
 * Так туман не выдаёт, что месторождение выработали.
 */
export interface DepositGhost extends DepositSpot {
  players: number[]
}

/**
 * Слой месторождений карты. Клетку генератор считает один раз — при первом обращении к ней или перед первой правкой
 * земли рядом (см. prepareDeposits), — и дальше она хранится: правки карты месторождения не создают и не двигают, а
 * правки редактора меняют сам слой. В сохранение слой ложится целиком, см. saveDeposits.
 */
export interface DepositLayer {
  /** Месторождения взятых клеток по ключу клетки tileKey(cellX, cellY), левым верхним тайлом в клетке. */
  cells: Map<number, DepositSpot[]>
  /** Слой полный: клетки, которой в нём нет, генератор не считает — она пуста. Так у клиента: слой шлёт хост. */
  complete: boolean
  /**
   * Слой этого мира ещё не пришёл: у клиента — от приветствия и до сообщения хоста. Пусто в нём потому, что шлётся, а
   * не потому, что игрок ничего не знает: уведомления по такому слою не судят о находках.
   */
  pending: boolean
  /** Номер правки: растёт с каждой. По нему хост узнаёт, что слой пора разослать заново. */
  revision: number
  /** Ушедшие месторождения, которые кто-то ещё помнит. */
  ghosts: DepositGhost[]
  /** Последний увиденный остаток по игроку и тайлу месторождения. Переживает удаление месторождения в тумане. */
  reserves: Map<number, Map<number, number>>
  /** Тики, к которым должны появиться новые месторождения на смену выработанным, по возрастанию. */
  due: number[]
  /** Сколько мест перепробовано под новые месторождения: от этого числа идёт их случайный выбор. */
  spawned: number
}

/**
 * Слой в сохранении: взятые клетки — cellX, cellY подряд; месторождения — x, y, номер вида в DEPOSIT_TYPES и запас
 * подряд. Остальное — для смены месторождений, см. renewal.ts: found — x, y, число нашедших и они сами подряд;
 * ghosts — как spots, и следом число помнящих и они сами.
 */
export interface DepositsSave {
  cells: number[]
  spots: number[]
  found?: number[]
  ghosts?: number[]
  /** Игрок, ключ тайла и последний увиденный остаток подряд. В старых сохранениях этих наблюдений нет. */
  reserves?: number[]
  due?: number[]
  spawned?: number
}

export function createDeposits(save?: DepositsSave, complete = false): DepositLayer {
  const layer: DepositLayer = { cells: new Map(), complete, pending: false, revision: 0, ghosts: [], reserves: new Map(), due: [], spawned: 0 }
  if (save) loadDeposits(layer, save)
  return layer
}

/** Заменяет слой сохранённым. */
export function loadDeposits(layer: DepositLayer, save: DepositsSave) {
  layer.cells.clear()
  for (let i = 0; i + 1 < save.cells.length; i += 2) layer.cells.set(tileKey(save.cells[i], save.cells[i + 1]), [])
  for (let i = 0; i + 3 < save.spots.length; i += 4) {
    const [x, y, kind, reserve] = save.spots.slice(i, i + 4)
    const key = cellOf(x, y)
    if (!layer.cells.has(key)) layer.cells.set(key, [])
    layer.cells.get(key)!.push({ x, y, kind: DEPOSIT_TYPES[kind] ?? 'metal', reserve })
  }
  const found = save.found ?? []
  for (let i = 0; i + 2 < found.length; i += 3 + found[i + 2]) {
    const [x, y, count] = found.slice(i, i + 3)
    const spot = layer.cells.get(cellOf(x, y))?.find((spot) => spot.x === x && spot.y === y)
    if (spot) spot.found = found.slice(i + 3, i + 3 + count)
  }
  layer.ghosts = []
  layer.reserves.clear()
  const reserves = save.reserves ?? []
  for (let i = 0; i + 2 < reserves.length; i += 3) rememberReserve(layer, reserves[i], reserves[i + 1], reserves[i + 2])
  const ghosts = save.ghosts ?? []
  for (let i = 0; i + 4 < ghosts.length; i += 5 + ghosts[i + 4]) {
    const [x, y, kind, reserve, count] = ghosts.slice(i, i + 5)
    layer.ghosts.push({ x, y, kind: DEPOSIT_TYPES[kind] ?? 'metal', reserve, players: ghosts.slice(i + 5, i + 5 + count) })
  }
  layer.due = [...(save.due ?? [])]
  layer.spawned = save.spawned ?? 0
  layer.pending = false
  layer.revision++
}

export function saveDeposits(layer: DepositLayer): DepositsSave {
  const cells: number[] = []
  const spots: number[] = []
  const found: number[] = []
  for (const [key, list] of layer.cells) {
    const { x, y } = keyTile(key)
    cells.push(x, y)
    for (const spot of list) {
      spots.push(spot.x, spot.y, DEPOSIT_KINDS[spot.kind].code, spot.reserve)
      if (spot.found) found.push(spot.x, spot.y, spot.found.length, ...spot.found)
    }
  }
  const ghosts = layer.ghosts.flatMap((ghost) => [ghost.x, ghost.y, DEPOSIT_KINDS[ghost.kind].code, ghost.reserve, ghost.players.length, ...ghost.players])
  const reserves: number[] = []
  for (const [player, known] of layer.reserves) for (const [tile, left] of known) reserves.push(player, tile, left)
  return { cells, spots, ...(found.length && { found }), ...(ghosts.length && { ghosts }), ...(reserves.length && { reserves }), ...(layer.due.length && { due: [...layer.due] }), ...(layer.spawned && { spawned: layer.spawned }) }
}

function rememberReserve(layer: DepositLayer, player: number, tile: number, left: number) {
  let observed = layer.reserves.get(player)
  if (!observed) layer.reserves.set(player, (observed = new Map()))
  observed.set(tile, left)
}

/**
 * Знает ли игрок о месторождении: нашёл ли его, а для положенного генератором — разведал ли его место. Без тумана
 * знают все.
 */
export function knowsDeposit(sim: GameView, player: number, spot: DepositSpot) {
  if (spot.found && sim.options.fog !== false) return spot.found.includes(player)
  return sim.vision.exploredIn(player, spot.x, spot.y, DEPOSIT_SIZE, DEPOSIT_SIZE)
}

/** Возрождённый игрок снова ищет новые месторождения и забывает давно выработанные. */
export function forgetDeposits(layer: DepositLayer, player: number) {
  layer.reserves.delete(player)
  for (const spots of layer.cells.values()) {
    for (const spot of spots) if (spot.found?.includes(player)) spot.found = spot.found.filter(id => id !== player)
  }
  for (const ghost of layer.ghosts) if (ghost.players.includes(player)) ghost.players = ghost.players.filter(id => id !== player)
  layer.ghosts = layer.ghosts.filter(ghost => ghost.players.length)
  layer.revision++
}

/** Видит ли игрок сейчас хоть тайл месторождения. */
export function seesDeposit(sim: GameView, player: number, spot: { x: number; y: number }) {
  for (let y = spot.y; y < spot.y + DEPOSIT_SIZE; y++) for (let x = spot.x; x < spot.x + DEPOSIT_SIZE; x++) if (sim.vision.sees(player, x, y)) return true
  return false
}

const surveyed = new WeakMap<DepositLayer, Map<number, { field: VisionField; sight: number; layer: number; visible: DepositSpot[] }>>()

/** Смена обзора или слоя: сверяет известные места и запоминает остаток у найденных. */
export function surveyDeposits(sim: Sim, player: number) {
  if (sim.options.fog === false) return []
  const layer = sim.deposits
  let revisions = surveyed.get(layer)
  if (!revisions) surveyed.set(layer, (revisions = new Map()))
  const field = sim.vision.field(player)
  const sight = field.changed
  const previous = revisions.get(player)
  if (previous?.field === field && previous.sight === sight && previous.layer === layer.revision) return previous.visible
  for (let i = layer.ghosts.length - 1; i >= 0; i--) {
    const ghost = layer.ghosts[i]
    if (!ghost.players.includes(player) || !seesDeposit(sim, player, ghost)) continue
    ghost.players = ghost.players.filter(id => id !== player)
    if (!ghost.players.length) layer.ghosts.splice(i, 1)
    layer.reserves.get(player)?.delete(tileKey(ghost.x, ghost.y))
  }
  const visible = [...visibleDeposits(sim, player)]
  revisions.set(player, { field, sight, layer: layer.revision, visible })
  for (const spot of visible) {
    if (spot.found && !spot.found.includes(player)) spot.found.push(player)
    rememberReserve(layer, player, tileKey(spot.x, spot.y), reserveLeft(sim, spot.x, spot.y))
  }
  return visible
}

/** Видимые залежи, включая те, у которых виден только край в соседней клетке. */
export function* visibleDeposits(sim: Sim, player: number) {
  const cells = new Set<number>()
  for (const key of sim.vision.seenCells(player, DEPOSIT_CELL)) {
    const { x, y } = keyTile(key)
    for (let dy = -1; dy <= 0; dy++) for (let dx = -1; dx <= 0; dx++) cells.add(tileKey(x + dx, y + dy))
  }
  for (const key of cells) {
    const { x, y } = keyTile(key)
    for (const spot of depositsIn(sim, x, y)) if (seesDeposit(sim, player, spot)) yield spot
  }
}

export function observeDeposits(sim: Sim) {
  if (sim.options.fog === false) return
  // При неизменном обзоре запас сверяется только у найденных игроком месторождений, из которых уже добывали.
  for (const player of sim.vision.players()) for (const spot of surveyDeposits(sim, player)) {
    const entity = depositEntity(sim, spot.x, spot.y)
    if (entity === undefined) continue
    const { mined } = sim.world.get(entity, Deposit)!
    rememberReserve(sim.deposits, player, tileKey(spot.x, spot.y), Math.max(0, spot.reserve - mined))
  }
}

/** Ключ клетки, в которой лежит тайл (x, y). */
export const cellOf = (x: number, y: number) => tileKey(Math.floor(x / DEPOSIT_CELL), Math.floor(y / DEPOSIT_CELL))

/**
 * Месторождение клетки (cellX, cellY) или null: первое из её месторождений — то, что положил генератор, если его не
 * убрали. Все месторождения клетки — depositsIn.
 */
export function depositIn(sim: Sim, cellX: number, cellY: number): DepositSpot | null {
  return depositsIn(sim, cellX, cellY)[0] ?? null
}

/**
 * Месторождения клетки (cellX, cellY), левым верхним тайлом в ней. Генератор кладёт в клетку не больше одного, на
 * скалу — туда, где можно строить; что в нём, решает биом. Редактор может убрать, поменять и положить ещё.
 */
export function depositsIn(sim: GameView, cellX: number, cellY: number): DepositSpot[] {
  const layer = sim.deposits
  const key = tileKey(cellX, cellY)
  let spots = layer.cells.get(key)
  if (spots) return spots
  if (layer.complete) return []
  const generated = generatedIn(sim, cellX, cellY)
  spots = generated ? [generated] : []
  layer.cells.set(key, spots)
  return spots
}

/**
 * Берёт у генератора клетки с месторождениями, которые зависят от тайлов прямоугольника: перед правкой земли в нём,
 * чтобы генератор считал их по прежней карте. С запасом в тайл: подножие обрыва зависит от соседей.
 */
export function prepareDeposits(sim: Sim, left: number, top: number, right: number, bottom: number) {
  for (let cellY = Math.floor((top - 1) / DEPOSIT_CELL); cellY <= Math.floor((bottom + 1) / DEPOSIT_CELL); cellY++) {
    for (let cellX = Math.floor((left - 1) / DEPOSIT_CELL); cellX <= Math.floor((right + 1) / DEPOSIT_CELL); cellX++) depositsIn(sim, cellX, cellY)
  }
}

/** Берёт у генератора все клетки карты: слой становится полным, и его можно отдать клиенту. */
export function fillDeposits(sim: Sim) {
  const { left, top, right, bottom } = sim.bounds
  prepareDeposits(sim, left + 1, top + 1, right - 2, bottom - 2)
}

/** Кладёт месторождение в слой. */
export function addDeposit(sim: Sim, spot: DepositSpot) {
  const found = sim.vision.players().filter(player => seesDeposit(sim, player, spot))
  const placed = { ...spot, found }
  for (const player of found) rememberReserve(sim.deposits, player, tileKey(spot.x, spot.y), spot.reserve)
  depositsIn(sim, Math.floor(spot.x / DEPOSIT_CELL), Math.floor(spot.y / DEPOSIT_CELL)).push(placed)
  sim.deposits.revision++
}

/** Убирает из слоя месторождение с левым верхним тайлом (x, y) и забывает, сколько из него добыли. */
export function dropDeposit(sim: Sim, x: number, y: number) {
  const spots = depositsIn(sim, Math.floor(x / DEPOSIT_CELL), Math.floor(y / DEPOSIT_CELL))
  const at = spots.findIndex((spot) => spot.x === x && spot.y === y)
  if (at < 0) return
  const spot = spots[at]
  const players = sim.vision.players().filter(player => knowsDeposit(sim, player, spot) && !seesDeposit(sim, player, spot))
  if (players.length) sim.deposits.ghosts.push({ x, y, kind: spot.kind, reserve: spot.reserve, players })
  for (const player of sim.vision.players()) if (seesDeposit(sim, player, spot)) sim.deposits.reserves.get(player)?.delete(tileKey(x, y))
  spots.splice(at, 1)
  const mined = depositEntity(sim, x, y)
  if (mined !== undefined) sim.world.destroy(mined)
  sim.deposits.revision++
}

/**
 * Правки месторождений из прежних сохранений: тогда они лежали в сущностях Deposit (kind, reserve, gone). Переносит их
 * в слой; сущности остаются со своим mined.
 */
export function adoptLegacyDeposits(sim: Sim) {
  type Legacy = { mined: number; kind?: DepositKind | ''; reserve?: number; gone?: boolean }
  const edits: (Legacy & { x: number; y: number })[] = []
  for (const [, position, deposit] of sim.world.query(Position, Deposit)) {
    const old = deposit as Legacy
    if (old.kind || old.gone || (old.reserve ?? -1) >= 0) edits.push({ x: position.x, y: position.y, ...old })
    delete old.kind
    delete old.reserve
    delete old.gone
  }
  for (const { x, y, kind, reserve = -1, gone } of edits) {
    const spots = depositsIn(sim, Math.floor(x / DEPOSIT_CELL), Math.floor(y / DEPOSIT_CELL))
    const at = spots.findIndex((spot) => spot.x === x && spot.y === y)
    if (gone) {
      if (at >= 0) spots.splice(at, 1)
    } else if (at >= 0) {
      if (kind) spots[at].kind = kind
      if (reserve >= 0) spots[at].reserve = reserve
    } else if (kind) spots.push({ x, y, kind, reserve: Math.max(0, reserve) })
  }
}

/** Месторождение, которое генератор кладёт в клетку, без правок. */
function generatedIn(sim: GameView, cellX: number, cellY: number): DepositSpot | null {
  const seed = sim.land.config.seed + SALT
  if (hash(cellX, cellY, seed) >= (sim.land.config.depositChance ?? DEFAULT_CONFIG.depositChance)) return null
  return placeIn(sim, cellX, cellY, (k) => hash(cellX, cellY, seed + k))
}

/**
 * Месторождение в клетке (cellX, cellY) по случайным числам random(k): место — первое из ATTEMPTS, где можно строить
 * и где fits не против; вид — по биому; запас — по виду. Нет такого места — null.
 */
export function placeIn(sim: GameView, cellX: number, cellY: number, random: (k: number) => number, fits = (_x: number, _y: number) => true): DepositSpot | null {
  const { land, bounds } = sim
  const room = DEPOSIT_CELL - DEPOSIT_SIZE
  search: for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
    const x = cellX * DEPOSIT_CELL + Math.floor(random(1 + attempt * 2) * room)
    const y = cellY * DEPOSIT_CELL + Math.floor(random(2 + attempt * 2) * room)
    if (x < bounds.left || y < bounds.top || x + DEPOSIT_SIZE > bounds.right || y + DEPOSIT_SIZE > bounds.bottom) continue
    for (let tileY = y; tileY < y + DEPOSIT_SIZE; tileY++) {
      for (let tileX = x; tileX < x + DEPOSIT_SIZE; tileX++) {
        // Шахта встаёт на месторождение: тайлы те же, что годятся под здание, — скала не у подножия обрыва.
        if (!isBuildable(terrainAt(land, tileX, tileY)) || isCliffFoot(land, tileX, tileY)) continue search
      }
    }
    if (!fits(x, y)) continue
    const kind = kindIn(biomeAt(land, x, y), random(53))
    const { min, max } = DEPOSIT_KINDS[kind]
    const richness = land.config.depositRichness ?? DEFAULT_CONFIG.depositRichness
    return { x, y, kind, reserve: Math.round((min + random(97) * (max - min)) * richness) }
  }
  return null
}

/** Месторождение с левым верхним тайлом ровно в (x, y) или null. */
export function depositAt(sim: GameView, x: number, y: number): DepositSpot | null {
  return depositsIn(sim, Math.floor(x / DEPOSIT_CELL), Math.floor(y / DEPOSIT_CELL)).find((spot) => spot.x === x && spot.y === y) ?? null
}

/** Ближайшее к точке месторождение не дальше reach тайлов (от точки до его центра) или null. */
export function depositNear(sim: GameView, x: number, y: number, reach: number): DepositSpot | null {
  let best: DepositSpot | null = null
  let bestDistance = reach
  const from = Math.floor((x - reach - DEPOSIT_SIZE) / DEPOSIT_CELL)
  const to = Math.floor((x + reach) / DEPOSIT_CELL)
  const top = Math.floor((y - reach - DEPOSIT_SIZE) / DEPOSIT_CELL)
  const bottom = Math.floor((y + reach) / DEPOSIT_CELL)
  for (let cellY = top; cellY <= bottom; cellY++) {
    for (let cellX = from; cellX <= to; cellX++) {
      for (const spot of depositsIn(sim, cellX, cellY)) {
        const distance = Math.hypot(spot.x + DEPOSIT_SIZE / 2 - x, spot.y + DEPOSIT_SIZE / 2 - y)
        if (distance <= bestDistance) {
          best = spot
          bestDistance = distance
        }
      }
    }
  }
  return best
}

/**
 * Сущность, которая помнит, сколько из месторождения уже добыто. Появляется, только когда на месторождении
 * закладывают шахту: нетронутые месторождения в мире не хранятся.
 */
function depositEntity(sim: GameView, x: number, y: number): Entity | undefined {
  let index = minedAt.get(sim.world)
  if (!index) {
    const fresh = new Map<number, Entity>()
    // Месторождение с места не сходит: тайл, на котором оно появилось, — его тайл навсегда.
    sim.world.observe([Position, Deposit], (entity, position) => {
      const key = tileKey(position.x, position.y)
      fresh.set(key, entity)
      return () => void (fresh.get(key) === entity && fresh.delete(key))
    })
    minedAt.set(sim.world, (index = fresh))
  }
  return index.get(tileKey(x, y))
}

/** Сущности месторождений по тайлу, см. depositEntity: о них спрашивает каждая шахта каждый тик. */
const minedAt = new WeakMap<WorldView, Map<number, Entity>>()

/** Сколько осталось в месторождении с левым верхним тайлом в (x, y). Где месторождения нет — ноль. */
export function reserveLeft(sim: GameView, x: number, y: number) {
  const spot = depositAt(sim, x, y)
  if (!spot) return 0
  const entity = depositEntity(sim, x, y)
  return Math.max(0, spot.reserve - (entity === undefined ? 0 : sim.world.get(entity, Deposit)!.mined))
}

/** Забирает из месторождения до amount. Возвращает, сколько удалось забрать. */
export function takeReserve(sim: Sim, x: number, y: number, amount: number) {
  const taken = Math.min(amount, reserveLeft(sim, x, y))
  if (taken <= 0) return 0
  let entity = depositEntity(sim, x, y)
  if (entity === undefined) entity = sim.world.spawn(Position({ x, y }), Deposit())
  sim.world.get(entity, Deposit)!.mined += taken
  return taken
}
