import type { Entity } from '@kharos/engine/ecs'
import { tileKey } from '@kharos/engine/terrain'
import { alliances } from '../players/allies'
import { BUILDINGS, isWall } from '../base/buildings'
import { buildingHp } from '../base/buildingTypes'
import { rectDistance } from '../common'
import { Building, Health, Owner, Position, Unit } from '../components'
import { protectedPlayers } from '../players/shelter'
import type { Sim } from '../state'
import { canHitLayer } from './turrets'
import { airborne, MAX_UNIT_RADIUS, unitSpec } from '../units/unitTypes'
import { hitsLayer, type Armor, type WeaponSpec } from './weapons'

/** Враги ли игроки. Игрок 0 — ничей: он ни с кем не воюет. */
export const hostile = (a: number, b: number) => a !== b && a !== 0 && b !== 0

/** Всё, во что можно попасть: юнит или здание. Собирается раз в тик. */
export interface Mark {
  entity: Entity
  player: number
  /** Центр. */
  x: number
  y: number
  /** Прямоугольник основания у здания; у юнита — нулевой, в его центре. */
  left: number
  top: number
  width: number
  height: number
  /** Радиус юнита; у здания ноль. */
  radius: number
  air: boolean
  armor: Armor
  /** Стена: остановленный ею выстрел достаётся только стенам. */
  wall: boolean
  hp: number
  /** Компонент прочности: урон пишется прямо в него, туда же — тик попадания. */
  health: { value: number; hit: number }
  /** Слои, в которые могут стрелять юнит и его турели. Считаются при первом запросе в этом тике. */
  threatensAir?: boolean
  threatensGround?: boolean
  /** Номер последнего поиска по сетке, нашедшего метку: здание лежит в нескольких ячейках, а найтись должно раз. */
  seen: number
}

/** Сторона ячейки сетки меток, в тайлах. */
const MARK_CELL = 8
/** Два тайла сохраняют порядок обхода равных целей на границе ячеек. Крупному корпусу нужен весь его радиус. */
const MARK_PAD = Math.max(2, MAX_UNIT_RADIUS)

/**
 * Метки по ячейкам: стрелку, взрыву и разряду нужны только те, что рядом, а перебирать на каждого все метки мира —
 * квадрат от численности армий. Здание лежит во всех ячейках, которые накрывает.
 */
function gridOf(marks: Map<Entity, Mark>) {
  const cells = new Map<number, { marks: Mark[]; owner?: number }>()
  const put = (key: number, mark: Mark) => {
    const cell = cells.get(key)
    if (!cell) cells.set(key, { marks: [mark], owner: mark.player })
    else {
      cell.marks.push(mark)
      if (cell.owner !== mark.player) cell.owner = undefined
    }
  }
  for (const mark of marks.values()) {
    const left = Math.floor(mark.left / MARK_CELL)
    const top = Math.floor(mark.top / MARK_CELL)
    const right = Math.floor((mark.left + mark.width) / MARK_CELL)
    const bottom = Math.floor((mark.top + mark.height) / MARK_CELL)
    for (let y = top; y <= bottom; y++) for (let x = left; x <= right; x++) put(tileKey(x, y), mark)
  }
  let query = 0
  const found: Mark[] = []
  /**
   * Метки, край которых может оказаться не дальше radius от точки: каждая по разу, в порядке ячеек. Массив один
   * на все поиски — его обходят сразу, до следующего поиска.
   */
  return function near(x: number, y: number, radius: number, excludeOwner?: number): readonly Mark[] {
    const current = ++query
    found.length = 0
    const reach = radius + MARK_PAD
    const bottom = Math.floor((y + reach) / MARK_CELL)
    const right = Math.floor((x + reach) / MARK_CELL)
    for (let cellY = Math.floor((y - reach) / MARK_CELL); cellY <= bottom; cellY++) {
      for (let cellX = Math.floor((x - reach) / MARK_CELL); cellX <= right; cellX++) {
        const cell = cells.get(tileKey(cellX, cellY))
        if (!cell || (excludeOwner !== undefined && cell.owner === excludeOwner)) continue
        for (const mark of cell.marks) {
          if (excludeOwner === mark.player) continue
          if (mark.radius) {
            // Юнит лежит только в ячейке центра. Если до края корпуса далеко хотя бы по одной
            // оси, точная проверка уже не нужна. Касание границы оставляем в выборке.
            if (Math.abs(mark.x - x) - mark.radius > radius || Math.abs(mark.y - y) - mark.radius > radius) continue
          } else {
            // Основание здания может накрывать несколько ячеек.
            if (mark.seen === current) continue
            mark.seen = current
          }
          found.push(mark)
        }
      }
    }
    return found
  }
}

/** Расстояние от точки до края цели в тайлах. */
export function distanceTo(mark: Mark, x: number, y: number) {
  return Math.max(0, rectDistance(mark.left, mark.top, mark.width, mark.height, x, y) - mark.radius)
}

function collectMarks(sim: Sim) {
  const marks = new Map<Entity, Mark>()
  sim.world.batch([Position, Unit, Owner, Health], (entity, position, unit, owner, health) => {
    const spec = unitSpec(unit.type)
    marks.set(entity, {
      entity, player: owner.player, x: position.x, y: position.y, left: position.x, top: position.y, width: 0, height: 0,
      radius: spec.radius, air: airborne(sim, entity, unit.type), armor: spec.kind, wall: false, hp: spec.hp, health, seen: 0,
    })
  })
  sim.world.batch([Position, Building, Owner, Health], (entity, position, building, owner, health) => {
    const { width, height } = BUILDINGS[building.type]
    marks.set(entity, {
      entity, player: owner.player, x: position.x + width / 2, y: position.y + height / 2, left: position.x, top: position.y, width, height,
      radius: 0, air: false, armor: 'building', wall: isWall(sim, entity), hp: buildingHp(building.type), health, seen: 0,
    })
  })
  return marks
}

/** Индекс целей действителен до конца одного боевого тика. Погибшие остаются в нём до разбора последствий. */
export function combatTargets(sim: Sim) {
  const marks = collectMarks(sim)
  const near = gridOf(marks)
  const dead = new Set<Entity>()
  const safe = protectedPlayers(sim)
  const friends = alliances(sim)
  const enemy = (player: number, mark: Mark) =>
    hostile(player, mark.player) && !friends.get(player)?.includes(mark.player) && !dead.has(mark.entity)
  const canHit = (weapon: WeaponSpec, player: number, mark: Mark) =>
    enemy(player, mark) && !safe.has(player) && !safe.has(mark.player) && hitsLayer(weapon, mark.air)
  const threatens = (mark: Mark, air: boolean) => {
    const field = air ? 'threatensAir' : 'threatensGround'
    return mark[field] ??= canHitLayer(sim, mark.entity, air)
  }
  return { marks, near, dead, safe, friends, enemy, canHit, threatens }
}

export type CombatTargets = ReturnType<typeof combatTargets>
