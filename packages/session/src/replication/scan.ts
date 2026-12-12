import type { Entity } from '@kharos/engine/ecs'
import { tileKey } from '@kharos/engine/terrain'
import { createWireFrame } from '../wire'
import type { Sim } from '@kharos/sim'
import { Armed, Blast, Health, Landing, Owner, Player, Shot } from '@kharos/sim/components'
import { type Sighting, shownBy, sightingOf } from '@kharos/sim/vision'

/** Сколько тиков после попадания сущность считается «в бою». */
const HOT_TICKS = 20
/** Сторона ячейки рассылки в тайлах. Точный обзор проверяется внутри ячейки. */
const CELL = 16
/** При малом числе получателей дешевле проверить готовые сведения напрямую. */
const INDEX_VIEWERS = 8

function sightIndex(sightings: readonly Sighting[]) {
  const publicIndices: number[] = []
  const byOwner = new Map<number, number[]>()
  const byAlly = new Map<number, number[]>()
  const byViewer = new Map<number, number[]>()
  const byCell = new Map<number, number[]>()
  const add = (index: Map<number, number[]>, key: number, at: number) => {
    let list = index.get(key)
    if (!list) index.set(key, (list = []))
    if (list[list.length - 1] !== at) list.push(at)
  }
  const cell = (x: number) => Math.floor(x / CELL)
  for (let at = 0; at < sightings.length; at++) {
    const sight = sightings[at]
    if (sight.rule === 'everyone') {
      publicIndices.push(at)
      continue
    }
    add(byOwner, sight.owner, at)
    if (sight.rule === 'allies' || sight.rule === 'listed') add(byAlly, sight.owner, at)
    if (sight.rule === 'listed') for (const player of sight.viewers ?? []) add(byViewer, player, at)
    if (sight.rule !== 'seen') continue
    const { x, y, width, height, points } = sight
    if (points) for (let i = 0; i + 1 < points.length; i += 2) {
      add(byCell, tileKey(cell(points[i]), cell(points[i + 1])), at)
    }
    if (width > 0) for (let cy = cell(y); cy <= cell(y + height - 1); cy++) {
      for (let cx = cell(x); cx <= cell(x + width - 1); cx++) add(byCell, tileKey(cx, cy), at)
    }
  }
  return { publicIndices, byOwner, byAlly, byViewer, byCell }
}

/** Что о сущности нужно очереди рассылки — одно на всех игроков, раз за тик. */
interface Brief {
  /** Есть ли у неё место на карте и где оно, в тайлах; у турели на носителе — место носителя. */
  placed: boolean
  x: number
  y: number
  /** Борт снижается или набирает высоту на месте. */
  vertical?: boolean
  /** В бою: целится, недавно получила попадание или сама выстрел. */
  hot: boolean
  /** Чей это счёт игрока; 0 — это не счёт. */
  account: number
  /** Выстрел или взрыв: живёт несколько тиков. aim — в чьё оно летит; 0 — ни в чьё. */
  fleeting: boolean
  aim: number
}

/** Один обход мира для рассылки тика. Вкладки одного игрока делят обзор, все получатели делят сведения о сущностях. */
export function scanWorld(sim: Sim, viewers = 1) {
  const { world } = sim
  const { tick } = sim.time
  const ids: Entity[] = []
  const sightings: Sighting[] = []
  for (const entity of world.all) {
    ids.push(entity)
    sightings.push(sightingOf(world, entity))
  }
  const briefs: (Brief | undefined)[] = new Array(ids.length)
  const landings = world.count(Landing)
  const visibleByPlayer = new Map<number, number[]>()

  /** Что о сущности нужно очереди. Берётся из её Sighting, где можно: он уже собран, а сущностей тысячи. */
  const briefOf = (at: number) => {
    const known = briefs[at]
    if (known) return known
    let brief: Brief
    const entity = ids[at]
    const sighting = sightings[at]
    if (sighting.points) {
      // Выстрел: его место — последняя точка, если оно есть, см. sightingOf.
      const { points } = sighting
      const placed = points.length > 4
      const shot = world.get(entity, Shot)
      brief = { placed, x: placed ? points[4] : points[0], y: placed ? points[5] : points[1], hot: true, account: 0, fleeting: true, aim: shot ? (world.get(shot.target as Entity, Owner)?.player ?? 0) : 0 }
    } else if (sighting.width === 0) {
      // Без места на карте: счёт игрока, поток в трубе, заказ.
      brief = { placed: false, x: 0, y: 0, hot: false, account: world.get(entity, Player)?.id ?? 0, fleeting: false, aim: 0 }
    } else {
      const armed = world.get(entity, Armed)
      const hit = world.get(entity, Health)?.hit ?? -1
      const fleeting = world.has(entity, Blast)
      brief = { placed: true, x: sighting.x, y: sighting.y, hot: fleeting || (armed !== undefined && armed.target >= 0) || (hit >= 0 && tick - hit < HOT_TICKS), account: 0, fleeting, aim: 0 }
      if (landings) {
        const landing = world.get(entity, Landing)
        if (landing && (landing.rising || landing.height > 0)) brief.vertical = true
      }
    }
    briefs[at] = brief
    return brief
  }

  // Редакторы видят весь мир. Вкладки одного игрока делят его список под туманом.
  let allVisible: number[] | undefined
  let indexed: ReturnType<typeof sightIndex> | undefined
  let checked: Uint32Array | undefined
  let selected: Uint32Array | undefined
  let pass = 0
  const visible = (player: number, friends: readonly number[], editor: boolean) => {
    if (editor) return allVisible ??= ids.map((_, at) => at)
    const known = visibleByPlayer.get(player)
    if (known) return known
    const found: number[] = []
    const sees = sim.vision.seer(player)
    if (viewers < INDEX_VIEWERS || sim.options.fog === false) {
      for (let at = 0; at < sightings.length; at++) if (shownBy(player, sees, sightings[at], friends)) found.push(at)
    } else {
      const { publicIndices, byOwner, byAlly, byViewer, byCell } = indexed ??= sightIndex(sightings)
      const seen = checked ??= new Uint32Array(ids.length)
      const bits = selected ??= new Uint32Array(Math.ceil(ids.length / 32))
      const revision = ++pass
      const include = (list: readonly number[] | undefined, checkSight = false) => {
        if (!list) return
        for (const at of list) {
          if (seen[at] === revision) continue
          seen[at] = revision
          if (!checkSight || shownBy(player, sees, sightings[at], friends)) bits[at >>> 5] |= 1 << (at & 31)
        }
      }
      include(publicIndices)
      include(byOwner.get(player))
      include(byViewer.get(player))
      for (const friend of friends) include(byAlly.get(friend))
      for (const cell of sim.vision.seenCells(player, CELL)) include(byCell.get(cell), true)
      // При равном приоритете важен порядок мира. Читаем биты от младших к старшим и освобождаем
      // буфер перед следующим игроком. Готовый список остаётся у всех вкладок этого игрока.
      for (let word = 0; word < bits.length; word++) {
        let mask = bits[word]
        if (!mask) continue
        bits[word] = 0
        while (mask) {
          found.push(word * 32 + 31 - Math.clz32(mask & -mask))
          mask &= mask - 1
        }
      }
    }
    visibleByPlayer.set(player, found)
    return found
  }

  return { tick, ids, sightings, briefOf, visible, wire: createWireFrame(world, tick) }
}

export type WorldScan = ReturnType<typeof scanWorld>
