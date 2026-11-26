import type { Entity, World } from '@kharos/ecs'
import { alliesIn } from './allies'
import { BUILDINGS } from './buildingTypes'
import { Attached, Batch, Building, Chaser, Deposit, Glare, Mark, Missile, Owner, Player, Position, Shot, Site } from './components'
import { DEPOSIT_SIZE } from './deposits'
import type { Sim } from './sim'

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
export function sightFootprint(world: World, entity: Entity) {
  const type = world.get(entity, Building)?.type ?? world.get(entity, Site)?.type
  if (type) return BUILDINGS[type]
  return world.has(entity, Deposit) ? DEPOSIT_TILES : SINGLE_TILE
}

/** Основание видно, как только в обзор попал хотя бы один его тайл. */
export function seesFootprint(sees: (x: number, y: number) => boolean, x: number, y: number, width: number, height: number) {
  for (let dy = 0; dy < height; dy++) {
    for (let dx = 0; dx < width; dx++) if (sees(x + dx, y + dy)) return true
  }
  return false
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
  if (seesFootprint(sees, sighting.x, sighting.y, sighting.width, sighting.height)) return true
  const { points } = sighting
  if (points) for (let i = 0; i + 1 < points.length; i += 2) if (sees(points[i], points[i + 1])) return true
  return false
}

/** Узнаёт ли игрок о сущности: так хост решает, что слать клиенту, см. sightingOf. */
export function shownTo(sim: Sim, player: number, entity: Entity) {
  return shownBy(player, sim.vision.seer(player), sightingOf(sim.world, entity), alliesIn(sim.world, player))
}
