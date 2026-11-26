import type { Entity } from '@kharos/ecs'
import { createWireFrame } from '@kharos/protocol/wire'
import { shownBy, sightingOf, type Sighting, type Sim } from '@kharos/sim-ts'
import { Armed, Blast, Health, Owner, Player, Shot } from '@kharos/sim-ts/components'

/** Сколько тиков после попадания сущность считается «в бою». */
const HOT_TICKS = 20

/** Что о сущности нужно очереди рассылки — одно на всех игроков, раз за тик. */
interface Brief {
  /** Есть ли у неё место на карте и где оно, в тайлах; у турели на носителе — место носителя. */
  placed: boolean
  x: number
  y: number
  /** В бою: целится, недавно получила попадание или сама выстрел. */
  hot: boolean
  /** Чей это счёт игрока; 0 — это не счёт. */
  account: number
  /** Выстрел или взрыв: живёт несколько тиков. aim — в чьё оно летит; 0 — ни в чьё. */
  fleeting: boolean
  aim: number
}

/** Один обход мира для рассылки тика. Вкладки одного игрока делят обзор, все получатели делят сведения о сущностях. */
export function scanWorld(sim: Sim) {
  const { world } = sim
  const { tick } = sim.time
  const ids: Entity[] = []
  const sightings: Sighting[] = []
  for (const entity of world.all) {
    ids.push(entity)
    sightings.push(sightingOf(world, entity))
  }
  const briefs: (Brief | undefined)[] = []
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
    }
    briefs[at] = brief
    return brief
  }

  // Редакторы видят весь мир. Вкладки одного игрока делят его список под туманом.
  let allVisible: number[] | undefined
  const visible = (player: number, friends: readonly number[], editor: boolean) => {
    if (editor) return allVisible ??= ids.map((_, at) => at)
    const known = visibleByPlayer.get(player)
    if (known) return known
    const found: number[] = []
    const sees = sim.vision.seer(player)
    for (let at = 0; at < sightings.length; at++) if (shownBy(player, sees, sightings[at], friends)) found.push(at)
    visibleByPlayer.set(player, found)
    return found
  }

  return { tick, ids, sightings, briefOf, visible, wire: createWireFrame(world, tick) }
}

export type WorldScan = ReturnType<typeof scanWorld>
