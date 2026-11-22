import type { Entity, World } from '@kharos/ecs'
import { tileKey } from '@kharos/shared/terrain'
import { alliesIn } from './allies'
import { BUILDINGS, buildingSpec } from './buildingTypes'
import { Attached, Batch, Building, Chaser, Deposit, Glare, Mark, Missile, Off, Owner, Player, Position, Scan, Shot, Site, Unit } from './components'
import { DEPOSIT_SIZE } from './deposits'
import type { Bounds, Sim } from './sim'
import { TURRETS } from './turrets'
import { unitSpec, type UnitType } from './unitTypes'
import { WEAPONS, type UnitClass } from './weapons'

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
      const row = (tileY - bounds.top) * width - bounds.left
      for (let tileX = fromX; tileX <= toX; tileX++) {
        const index = row + tileX
        if (has(nextVisible, index)) continue
        set(nextVisible, index)
        nextLit.push(index)
      }
    }
  }

  /**
   * Обзор игрока; settle — пересчитать, если с прошлого подсчёта прошло VISION_TICKS тиков. Новый игрок считается
   * сразу, при первом вопросе.
   */
  const sightOf = (player: number, settle = false) => {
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
    // Разведка у союзников общая: игрок видит и то, что видят их юниты, здания и радары, см. allies.ts.
    const team = alliesIn(world, player)
    const ours = (owner: { player: number }) => owner.player === player || team.includes(owner.player)
    // Юниты и здания — отдельными обходами: остальное с хозяином (покрытие, пачки в трубах) не видит, а его на большой
    // базе в разы больше.
    for (const [entity, unit, owner, position] of world.query(Unit, Owner, Position)) {
      if (ours(owner) && !world.has(entity, Attached)) stamp(position.x, position.y, unitSight(unit.type))
    }
    for (const [entity, building, owner, position] of world.query(Building, Owner, Position)) {
      if (!ours(owner) || world.has(entity, Attached)) continue
      const { width: w, height: h } = BUILDINGS[building.type]
      stamp(position.x + w / 2, position.y + h / 2, buildingSight(building.type, world.has(entity, Site), world.has(entity, Off) || world.get(entity, Scan)?.dark))
    }
    // Вспышки разведки своих радаров, пока не погасли, см. radar.ts.
    for (const [, flash, owner] of world.query(Scan, Owner)) {
      if (ours(owner) && flash.tick >= 0 && now - flash.tick < SCAN_TICKS) stamp(flash.x, flash.y, SCAN_SIZE)
    }
    // Вспышка ядерного взрыва открывает свой круг всем, см. silos.ts.
    for (const [, glare, position] of world.query(Glare, Position)) if (now < glare.until) stamp(position.x, position.y, glare.radius)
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
      const { width: w, height: h } = sightFootprint(world, target)
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (vision.sees(player, position.x + x, position.y + y)) return true
      return false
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
        const add = (index: number) => {
          const x = (index % width) + bounds.left
          const y = Math.floor(index / width) + bounds.top
          cells.add(tileKey(Math.floor(x / size), Math.floor(y / size)))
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
      for (let tileY = Math.floor(y); tileY < y + h; tileY++) for (let tileX = Math.floor(x); tileX < x + w; tileX++) if (vision.explored(player, tileX, tileY)) return true
      return false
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
      for (const player of players) sightOf(player, true)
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

const EVERYONE = 0
const ALLIES = 1
const SEEN = 2
const LISTED = 3
const NOBODY = -1

/**
 * Кому сущность видна — всё, что для этого нужно знать о ней самой, без игрока. Хост собирает это раз за тик
 * и спрашивает shownBy у каждого игрока: так тысячи сущностей на десяток игроков не разбираются заново для каждого.
 * rule: EVERYONE — всем; ALLIES — игроку owner и его союзникам, см. allies.ts; SEEN — игроку owner всегда,
 * остальным — пока в их обзоре хоть один тайл прямоугольника (x, y, width, height) или точка из points (x, y подряд);
 * LISTED — игроку owner, его союзникам и тем, кто в viewers, где бы это ни было.
 * width 0 — места на карте нет.
 */
export interface Sighting {
  rule: number
  owner: number
  x: number
  y: number
  width: number
  height: number
  points?: number[]
  viewers?: readonly number[]
}

const TO_EVERYONE: Sighting = { rule: EVERYONE, owner: NOBODY, x: 0, y: 0, width: 0, height: 0 }

const SINGLE_TILE = { width: 1, height: 1 }
const DEPOSIT_TILES = { width: DEPOSIT_SIZE, height: DEPOSIT_SIZE }
function sightFootprint(world: World, entity: Entity) {
  const type = world.get(entity, Building)?.type ?? world.get(entity, Site)?.type
  if (type) return BUILDINGS[type]
  return world.has(entity, Deposit) ? DEPOSIT_TILES : SINGLE_TILE
}

/**
 * Кому сущность видна, см. Sighting. Своё — всегда; счёт игрока и поток в его трубе — ему и его союзникам, см.
 * allies.ts; выстрел — если виден снаряд, стрелок или место попадания: по выстрелу из тумана видно, откуда бьют.
 * Метки ядерного удара — по своему списку, сама ракета — всем (silos.ts).
 * Остальное с местом на карте — пока оно в обзоре; без места — всегда.
 */
export function sightingOf(world: World, entity: Entity): Sighting {
  const account = world.get(entity, Player)
  if (account) return { rule: ALLIES, owner: account.id, x: 0, y: 0, width: 0, height: 0 }
  // Что течёт по трубам, видит хозяин и его союзники: видно, куда и что он возит.
  if (world.has(entity, Batch)) return { rule: ALLIES, owner: world.get(entity, Owner)?.player ?? NOBODY, x: 0, y: 0, width: 0, height: 0 }
  const shot = world.get(entity, Shot)
  if (shot) {
    const at = world.get(entity, Position)
    const points = [shot.fromX, shot.fromY, shot.toX, shot.toY]
    if (at) points.push(at.x, at.y)
    return { rule: SEEN, owner: shot.player, x: 0, y: 0, width: 0, height: 0, points }
  }
  // Вспышку ядерного взрыва видят все: по ней каждый открывает её круг.
  if (world.has(entity, Glare)) return TO_EVERYONE
  // Метки ядерного удара — по списку, мимо тумана: место пуска видно с радаром, точку удара — тем, чьё под ней.
  const mark = world.get(entity, Mark)
  if (mark) {
    const at = world.get(entity, Position)
    return { rule: LISTED, owner: mark.player, x: Math.floor(at?.x ?? 0), y: Math.floor(at?.y ?? 0), width: 1, height: 1, viewers: mark.viewers }
  }
  // Ядерную ракету весь полёт видят все, мимо тумана: о ней должен знать каждый. Куда она упадёт, чужим не уходит.
  if (world.has(entity, Missile)) return TO_EVERYONE
  // Ракета-перехватчик видна, где видно её старт, встречу или середину пути: летит она секунду-другую.
  const chaser = world.get(entity, Chaser)
  if (chaser) {
    const points = [chaser.fromX, chaser.fromY, chaser.toX, chaser.toY, (chaser.fromX + chaser.toX) / 2, (chaser.fromY + chaser.toY) / 2]
    return { rule: SEEN, owner: chaser.player, x: 0, y: 0, width: 0, height: 0, points }
  }
  if (!world.has(entity, Position)) return TO_EVERYONE
  // Турель видна там же и тем же, что её носитель.
  const parent = world.get(entity, Attached)?.parent
  const target = parent === undefined ? entity : (parent as Entity)
  const owner = world.get(target, Owner)?.player ?? NOBODY
  const position = world.get(target, Position)
  if (!position) return { rule: SEEN, owner, x: 0, y: 0, width: 0, height: 0 }
  const { width, height } = sightFootprint(world, target)
  return { rule: SEEN, owner, x: position.x, y: position.y, width, height }
}

/**
 * Узнаёт ли игрок о сущности с таким Sighting; sees — видит ли он точку, см. Vision.seer; friends — союзники
 * игрока, см. allies.ts: им видно то же, что хозяину.
 */
export function shownBy(player: number, sees: (x: number, y: number) => boolean, sighting: Sighting, friends: readonly number[] = []) {
  if (sighting.rule === EVERYONE || sighting.owner === player) return true
  if (sighting.rule === ALLIES) return friends.includes(sighting.owner)
  if (sighting.rule === LISTED) return friends.includes(sighting.owner) || !!sighting.viewers?.includes(player)
  const { x, y, width, height, points } = sighting
  for (let dy = 0; dy < height; dy++) for (let dx = 0; dx < width; dx++) if (sees(x + dx, y + dy)) return true
  if (points) for (let i = 0; i + 1 < points.length; i += 2) if (sees(points[i], points[i + 1])) return true
  return false
}

/** Узнаёт ли игрок о сущности: так хост решает, что слать клиенту, см. sightingOf. */
export function shownTo(sim: Sim, player: number, entity: Entity) {
  return shownBy(player, sim.vision.seer(player), sightingOf(sim.world, entity), alliesIn(sim.world, player))
}
