import type { Entity, World } from '@kharos/engine/ecs'
import { tileKey } from '@kharos/engine/terrain'
import { alliesIn } from './allies'
import { BUILDINGS, buildingSpec } from './buildingTypes'
import { Attached, Building, Glare, Off, Owner, Position, Scan, Site, Unit } from './components'
import { seesFootprint, sightFootprint } from './entityVision'
import type { Bounds } from './sim'
import { TURRETS } from './turrets'
import { unitSpec, type UnitType } from './unitTypes'
import { WEAPONS, type UnitClass } from './weapons'

export { shownBy, shownTo, sightingOf, type Sighting } from './entityVision'

/** Сколько тайлов от своего центра видит юнит каждого класса, если у вида нет своего числа. */
const CLASS_SIGHT: Record<UnitClass, number> = { infantry: 7, vehicle: 8, heavy: 8, air: 10 }
/** Насколько обзор дальше самого дальнобойного оружия: стрелок видит, в кого стреляет, с запасом. */
const SIGHT_OVER_RANGE = 1.5
/** Сколько тайлов от края видит готовое здание и стройка, если у вида нет своего числа. */
const BUILDING_SIGHT = 4
const SITE_SIGHT = 2
/** Вспышка разведки радара: радиус в тайлах и сколько тиков она светит (20 тиков в секунду), см. radar.ts. */
export const SCAN_SIZE = 6
const SCAN_TICKS = 30
/** Раз во сколько тиков пересчитывается обзор игрока. */
const VISION_TICKS = 4

/** Дальность самого дальнобойного оружия у вида — своего или на турелях. */
function longestRange(weapon: keyof typeof WEAPONS | undefined, mounts: readonly { turret: keyof typeof TURRETS }[] = []) {
  let range = weapon ? WEAPONS[weapon].range : 0
  for (const { turret } of mounts) {
    const own = TURRETS[turret].weapon
    if (own) range = Math.max(range, WEAPONS[own].range)
  }
  return range
}

const sights = new Map<UnitType, number>()

/** Сколько тайлов от своего центра видит юнит вида type. Описания видов не меняются, и число считается раз. */
export function unitSight(type: UnitType) {
  let sight = sights.get(type)
  if (sight === undefined) {
    const spec = unitSpec(type)
    const range = longestRange(spec.weapon, spec.mounts)
    sight = Math.max(spec.sight ?? CLASS_SIGHT[spec.kind], range ? range + SIGHT_OVER_RANGE : 0)
    sights.set(type, sight)
  }
  return sight
}

const buildingSights = new Map<keyof typeof BUILDINGS, number>()

/**
 * Сколько тайлов от своего центра видит здание вида type; стройка видит меньше. off — здание выключено или ему не
 * хватает энергии (Scan.dark у радара). Готовое — число считается раз на вид.
 */
export function buildingSight(type: keyof typeof BUILDINGS, site = false, off = false) {
  const spec = buildingSpec(type)
  const half = Math.max(spec.width, spec.height) / 2
  if (site) return half + SITE_SIGHT
  // Радар без тока видит как обычное здание.
  if (off) return half + BUILDING_SIGHT
  let sight = buildingSights.get(type)
  if (sight === undefined) {
    const range = longestRange(undefined, spec.mounts)
    sight = Math.max(spec.sight ?? half + BUILDING_SIGHT, range ? range + SIGHT_OVER_RANGE : 0)
    buildingSights.set(type, sight)
  }
  return sight
}

/**
 * Что видит игрок: тайл открыт сейчас, разведан раньше или ещё не разведан. Считается по его юнитам и зданиям
 * на хосте. Реплика рисует туман по присланной маске того же кадра, что и сущности.
 */
export interface Vision {
  /** Видит ли игрок тайл сейчас. */
  sees(player: number, x: number, y: number): boolean
  /** То же, что sees, для одного игрока и только до конца этого тика: когда спрашивать приходится тысячи раз подряд. */
  seer(player: number): (x: number, y: number) => boolean
  /** Бывал ли тайл в виду игрока. */
  explored(player: number, x: number, y: number): boolean
  /** Видит ли игрок сущность сейчас: юнит — по его тайлу, здание — по любому тайлу основания. Своё видно всегда. */
  seesEntity(player: number, entity: Entity): boolean
  /**
   * Тайлы карты построчно, начиная с левого верхнего: 0 — не разведан, 1 — разведан, 2 — виден сейчас.
   * Для отрисовки тумана; changed растёт, когда что-то в них поменялось.
   */
  cells(player: number): { cells: Uint8Array; changed: number }
  /** Состояние тайлов и границы последней правки для тумана и мини-карты. */
  field(player: number): VisionField
  /** Изменения битовой маски для подключения, получившего указанную ревизию. */
  sightSince(player: number, revision?: number): SightPatch | undefined
  receiveSight(player: number, patch: SightPatch): void
  /**
   * Ячейки стороной size тайлов, в которых игрок сейчас видит хоть один тайл, — ключами tileKey от номера ячейки.
   * Так хост проверяет не всё разложенное по ячейкам, а только то, что игрок может видеть.
   */
  seenCells(player: number, size: number): ReadonlySet<number>
  /** Разведано ли хоть что-то в прямоугольнике тайлов: так скрывают месторождения, которых игрок не нашёл. */
  exploredIn(player: number, x: number, y: number, width: number, height: number): boolean
  /**
   * Разведанное игроком — длины чередующихся отрезков «не разведано», «разведано» по тайлам построчно. Его кладут
   * в сохранение и шлют клиенту при подключении: карта, раз открытая, остаётся открытой.
   */
  map(player: number): number[]
  /** Отмечает разведанным всё, что разведано в map. */
  explore(player: number, map: number[]): void
  /** Игроки, для которых что-то считалось. */
  players(): number[]
  /**
   * Пересчитывает обзор всех, у кого что-то есть на карте. Последняя система тика: так разведанное копится
   * и у игроков, которые сейчас не подключены.
   */
  update(): void
  /** Пересчитывает уже открытый обзор сразу при смене союзников, сохраняя разведанную карту. */
  refresh(player: number): void
  /** Забывает всё: разведанное в том числе. */
  reset(): void
  /** Забывает обзор и разведанное одного игрока: он начинает заново и карту открывает снова. */
  forget(player: number): void
}

const HIDDEN = 0
const EXPLORED = 1
const VISIBLE = 2

/** Номер слова и 32 бита текущего обзора подряд. При пропуске ревизий передаётся также разведанное между кадрами. */
export interface SightPatch {
  words: number[]
  reset?: true
  explored?: number[]
}

export interface VisionField {
  readonly changed: number
  at(index: number): number
  dirtySince(changed: number): Bounds | null
}

const has = (bits: Uint32Array, index: number) => (bits[index >>> 5] & (1 << (index & 31))) !== 0
const set = (bits: Uint32Array, index: number) => { bits[index >>> 5] |= 1 << (index & 31) }
const unset = (bits: Uint32Array, index: number) => { bits[index >>> 5] &= ~(1 << (index & 31)) }

/** Номера тайлов, для которых установлен бит в слове маски. */
function eachBit(word: number, bits: number, visit: (index: number) => void) {
  while (bits) {
    visit(word * 32 + 31 - Math.clz32(bits & -bits))
    bits &= bits - 1
  }
}

interface Sight {
  explored: Uint32Array
  visible: Uint32Array
  /** Тайлы, открытые при прошлом подсчёте: их при следующем гасят до «разведан». */
  lit: number[]
  tick: number
  changed: number
  dirty: Bounds
  field: VisionField
  changedWords: Set<number>
  lastSightChange: number
  /** Плотная копия только для тех, кому нужен старый интерфейс cells(). */
  dense?: { cells: Uint8Array; changed: number }
  /** Видимые ячейки каждой используемой сетки, пока маска обзора та же. */
  seen: Map<number, Set<number>>
}

/**
 * Хост пересчитывает обзор в системе vision. Реплика получает битовую маску того же тика вместе с сущностями.
 */
export function createVision(world: World, bounds: Bounds, tick: () => number, fog = true, source: 'simulation' | 'replica' = 'simulation'): Vision {
  const width = bounds.right - bounds.left
  const height = bounds.bottom - bounds.top
  const words = fog ? Math.ceil(width * height / 32) : 0
  const sights = new Map<number, Sight>()
  let nextVisible: Uint32Array = new Uint32Array(words)
  let nextLit: number[] = []
  const rememberLit = (index: number) => nextLit.push(index)

  const changes = () => {
    let left = bounds.right
    let top = bounds.bottom
    let right = bounds.left
    let bottom = bounds.top
    return {
      add(index: number) {
        const x = (index % width) + bounds.left
        const y = Math.floor(index / width) + bounds.top
        left = Math.min(left, x)
        top = Math.min(top, y)
        right = Math.max(right, x + 1)
        bottom = Math.max(bottom, y + 1)
      },
      finish(sight: Sight) {
        if (right <= left || bottom <= top) return
        sight.dirty = { left, top, right, bottom }
        sight.changed++
      },
    }
  }

  /** Открывает тайлы в круге радиуса radius вокруг точки (x, y). */
  const stamp = (x: number, y: number, radius: number) => {
    const reach = radius * radius
    const fromY = Math.max(bounds.top, Math.floor(y - radius))
    const toY = Math.min(bounds.bottom - 1, Math.floor(y + radius))
    for (let tileY = fromY; tileY <= toY; tileY++) {
      const dy = tileY + 0.5 - y
      const span = Math.sqrt(Math.max(0, reach - dy * dy))
      const fromX = Math.max(bounds.left, Math.floor(x - span))
      const toX = Math.min(bounds.right - 1, Math.floor(x + span))
      if (fromX > toX) continue
      const row = (tileY - bounds.top) * width - bounds.left
      const first = row + fromX
      const last = row + toX
      const firstWord = first >>> 5
      const lastWord = last >>> 5
      for (let word = firstWord; word <= lastWord; word++) {
        const left = word === firstWord ? -1 << (first & 31) : -1
        const right = word === lastWord ? -1 >>> (31 - (last & 31)) : -1
        const added = left & right & ~nextVisible[word]
        if (!added) continue
        nextVisible[word] |= added
        eachBit(word, added, rememberLit)
      }
    }
  }

  // Индекс строится один раз на пересчёт обзора. Порядок источников сохраняет порядок тайлов в сетевой правке.
  type Light = { x: number; y: number; radius: number; order: number }
  const collectLight = (now: number) => {
    const owned = new Map<number, Light[]>()
    const glare: Light[] = []
    let order = 0
    const add = (player: number, x: number, y: number, radius: number) => {
      let lights = owned.get(player)
      if (!lights) owned.set(player, (lights = []))
      lights.push({ x, y, radius, order: order++ })
    }
    for (const [entity, unit, owner, position] of world.query(Unit, Owner, Position)) {
      if (!world.has(entity, Attached)) add(owner.player, position.x, position.y, unitSight(unit.type))
    }
    for (const [entity, building, owner, position] of world.query(Building, Owner, Position)) {
      if (world.has(entity, Attached)) continue
      const { width, height } = BUILDINGS[building.type]
      add(owner.player, position.x + width / 2, position.y + height / 2, buildingSight(building.type, world.has(entity, Site), world.has(entity, Off) || world.get(entity, Scan)?.dark))
    }
    for (const [, flash, owner] of world.query(Scan, Owner)) {
      if (flash.tick >= 0 && now - flash.tick < SCAN_TICKS) add(owner.player, flash.x, flash.y, SCAN_SIZE)
    }
    for (const [, flash, position] of world.query(Glare, Position)) {
      if (now < flash.until) glare.push({ x: position.x, y: position.y, radius: flash.radius, order: order++ })
    }
    return { owned, glare }
  }

  /**
   * Обзор игрока; settle — пересчитать, если с прошлого подсчёта прошло VISION_TICKS тиков. Новый игрок считается
   * сразу, при первом вопросе.
   */
  const sightOf = (player: number, settle = false, sources = collectLight) => {
    let sight = sights.get(player)
    if (!sight) {
      const current: Sight = {
        explored: new Uint32Array(words), visible: new Uint32Array(words), lit: [], tick: -1, changed: 0, dirty: bounds,
        changedWords: new Set(), lastSightChange: -1, seen: new Map(),
        field: {
          get changed() { return current.changed },
          at: fog ? (index) => has(current.visible, index) ? VISIBLE : has(current.explored, index) ? EXPLORED : HIDDEN : () => VISIBLE,
          dirtySince: (changed) => changed === current.changed ? null : changed === current.changed - 1 ? current.dirty : bounds,
        },
      }
      sight = current
      sights.set(player, sight)
      settle = true
    }
    if (!settle || source === 'replica') return sight
    const now = tick()
    if (!fog) {
      sight.tick = now
      return sight
    }
    // Обзор тысяч юнитов — тысячи кругов тайлов: он пересчитывается не каждый тик. За VISION_TICKS юнит сдвигается
    // на полтайла, а туман и решения хоста запаздывают на долю секунды.
    if (sight.tick >= 0 && now >= sight.tick && now - sight.tick < VISION_TICKS) return sight
    sight.tick = now
    const { owned, glare } = sources(now)
    const team = alliesIn(world, player)
    const own = owned.get(player) ?? []
    const lights = team.length ? [...own, ...team.flatMap(other => owned.get(other) ?? [])].sort((a, b) => a.order - b.order) : own
    for (const { x, y, radius } of lights) stamp(x, y, radius)
    for (const { x, y, radius } of glare) stamp(x, y, radius)
    const dirty = changes()
    const changedWords = new Set<number>()
    // Сравниваем только открытые раньше или сейчас тайлы. Старый набор освобождает рабочий буфер для следующего игрока.
    for (const index of nextLit) {
      if (!has(sight.visible, index)) {
        dirty.add(index)
        changedWords.add(index >>> 5)
      }
      set(sight.explored, index)
    }
    for (const index of sight.lit) {
      if (!has(nextVisible, index)) {
        dirty.add(index)
        changedWords.add(index >>> 5)
      }
      unset(sight.visible, index)
    }
    const visible = sight.visible
    sight.visible = nextVisible
    nextVisible = visible
    const lit = sight.lit
    sight.lit = nextLit
    nextLit = lit
    nextLit.length = 0
    dirty.finish(sight)
    if (changedWords.size) {
      sight.seen.clear()
      sight.changedWords = changedWords
      sight.lastSightChange = sight.changed
    }
    return sight
  }

  const indexOf = (x: number, y: number) => {
    const tileX = Math.floor(x)
    const tileY = Math.floor(y)
    if (tileX < bounds.left || tileX >= bounds.right || tileY < bounds.top || tileY >= bounds.bottom) return -1
    return (tileY - bounds.top) * width + tileX - bounds.left
  }

  /** Точки основания смещены от позиции сущности, в том числе дробной. Берём маску один раз, при первом тайле на карте. */
  const anyTileIn = (player: number, mask: 'visible' | 'explored', x: number, y: number, w: number, h: number) => {
    let bits: Uint32Array | undefined
    return seesFootprint((tileX, tileY) => {
      const index = indexOf(tileX, tileY)
      return index >= 0 && (!fog || has(bits ??= sightOf(player)[mask], index))
    }, x, y, w, h)
  }

  const vision: Vision = {
    sees(player, x, y) {
      const index = indexOf(x, y)
      return index >= 0 && (!fog || has(sightOf(player).visible, index))
    },
    seer(player) {
      const { visible } = sightOf(player)
      return (x, y) => {
        const index = indexOf(x, y)
        return index >= 0 && (!fog || has(visible, index))
      }
    },
    explored(player, x, y) {
      const index = indexOf(x, y)
      return index >= 0 && (!fog || has(sightOf(player).explored, index))
    },
    seesEntity(player, entity) {
      const parent = world.get(entity, Attached)?.parent
      const target = parent === undefined ? entity : (parent as Entity)
      if (world.get(target, Owner)?.player === player) return true
      const position = world.get(target, Position)
      if (!position) return false
      const { width, height } = sightFootprint(world, target)
      return anyTileIn(player, 'visible', position.x, position.y, width, height)
    },
    seenCells(player, size) {
      const sight = sightOf(player)
      const cached = sight.seen.get(size)
      if (cached) return cached
      const cells = new Set<number>()
      if (!fog) {
        for (let y = Math.floor(bounds.top / size); y <= Math.floor((bounds.bottom - 1) / size); y++) {
          for (let x = Math.floor(bounds.left / size); x <= Math.floor((bounds.right - 1) / size); x++) cells.add(tileKey(x, y))
        }
      } else {
        let rowFrom = 0
        let rowTo = 0
        const add = (index: number) => {
          // Подряд открытые тайлы одной строки часто относятся к той же ячейке.
          if (index >= rowFrom && index < rowTo) return
          const column = index % width
          const x = column + bounds.left
          const y = Math.floor(index / width) + bounds.top
          const cellX = Math.floor(x / size)
          const left = cellX * size - bounds.left
          rowFrom = index - column + Math.max(0, left)
          rowTo = index - column + Math.min(width, left + size)
          cells.add(tileKey(cellX, Math.floor(y / size)))
        }
        if (source === 'replica') {
          for (let word = 0; word < sight.visible.length; word++) {
            eachBit(word, sight.visible[word], add)
          }
        } else for (const index of sight.lit) add(index)
      }
      sight.seen.set(size, cells)
      return cells
    },
    cells(player) {
      const sight = sightOf(player)
      sight.dense ??= { cells: new Uint8Array(width * height), changed: -2 }
      const { cells } = sight.dense
      const dirty = sight.field.dirtySince(sight.dense.changed)
      if (dirty) for (let y = dirty.top; y < dirty.bottom; y++) {
        const row = (y - bounds.top) * width - bounds.left
        for (let x = dirty.left; x < dirty.right; x++) cells[row + x] = sight.field.at(row + x)
      }
      sight.dense.changed = sight.changed
      return { cells, changed: sight.changed }
    },
    field(player) {
      return sightOf(player).field
    },
    sightSince(player, revision) {
      if (!fog) return
      const sight = sightOf(player)
      if (revision === sight.changed) return
      const words: number[] = []
      if (revision === sight.changed - 1 && sight.lastSightChange === sight.changed) {
        for (const word of sight.changedWords) words.push(word, sight.visible[word])
        return { words }
      }
      for (let word = 0; word < sight.visible.length; word++) {
        if (sight.visible[word]) words.push(word, sight.visible[word])
      }
      // Первый кадр следует сразу за сообщением explored. При догоняющем кадре разведка могла измениться дважды.
      return { words, reset: true, ...(revision !== undefined && { explored: vision.map(player) }) }
    },
    receiveSight(player, patch) {
      const sight = sightOf(player)
      if (patch.explored) vision.explore(player, patch.explored)
      const dirty = changes()
      const write = (word: number, value: number) => {
        const changed = sight.visible[word] ^ value
        sight.visible[word] = value
        sight.explored[word] |= value
        eachBit(word, changed, dirty.add)
      }
      if (patch.reset) {
        for (let word = 0; word < sight.visible.length; word++) if (sight.visible[word]) write(word, 0)
      }
      for (let i = 0; i < patch.words.length; i += 2) {
        const word = patch.words[i], value = patch.words[i + 1]
        if (!Number.isInteger(word) || word < 0 || word >= words || !Number.isInteger(value) || value < 0 || value > 0xffffffff) throw new RangeError('Некорректное слово обзора')
        write(word, value)
      }
      sight.seen.clear()
      dirty.finish(sight)
    },
    exploredIn(player, x, y, w, h) {
      const left = Math.floor(x)
      const top = Math.floor(y)
      return anyTileIn(player, 'explored', left, top, x + w - left, y + h - top)
    },
    map(player) {
      const { explored } = sightOf(player)
      const runs: number[] = []
      let value = 0
      let run = 0
      for (let i = 0; i < width * height; i++) {
        const next = !fog || has(explored, i) ? 1 : 0
        if (next !== value) {
          runs.push(run)
          value = next
          run = 0
        }
        run++
      }
      runs.push(run)
      return runs
    },
    explore(player, map) {
      if (!fog) return
      const sight = sightOf(player)
      const dirty = changes()
      let index = 0
      map.forEach((run, i) => {
        const end = Math.min(width * height, index + run)
        if (i % 2) for (let j = index; j < end; j++) if (!has(sight.explored, j)) {
          set(sight.explored, j)
          dirty.add(j)
        }
        index = end
      })
      dirty.finish(sight)
    },
    players: () => [...sights.keys()],
    refresh(player) {
      const sight = sights.get(player)
      if (!sight) return
      sight.tick = -1
      sightOf(player, true)
    },
    update() {
      const players = new Set<number>()
      for (const [, owner] of world.query(Owner, Position)) if (owner.player) players.add(owner.player)
      // Без ленивого пересчёта обзор игрока без юнитов и зданий (видит союзное и вспышки) обновляет тоже update.
      for (const player of sights.keys()) players.add(player)
      let light: ReturnType<typeof collectLight> | undefined
      const sources = (now: number) => light ??= collectLight(now)
      for (const player of players) sightOf(player, true, sources)
    },
    reset() {
      sights.clear()
    },
    forget(player) {
      sights.delete(player)
    },
  }
  return vision
}
