import type { Entity, Row } from '@kharos/engine/ecs'
import { tileKey } from '@kharos/engine/terrain'
import { distanceTo, type CombatTargets, type Mark } from './targets'
import { NONE, ownerOf } from '../common'
import { Armed, Path, Position, Unit } from '../components'
import type { Sim } from '../state'
import { carrierOf, weaponOf } from './turrets'
import { MAX_UNIT_RADIUS } from '../units/unitTypes'
import { UNITS, flies, onFoot } from '../units/unitTypes'
import { isWalkable } from '../units/passability'
import { WEAPONS, type WeaponSpec } from './weapons'

/**
 * На сколько тайлов ближе дальности выстрела место у цели. Меньше, чем CHASE_MARGIN: стреляющий корпусом по дороге к
 * месту молчит, и место должно быть там, где он и так встал бы, — у края выстрела, а не глубже.
 */
const SLOT_MARGIN = 0.5
/** Сколько тайлов оставляют между собой соседи на местах вокруг цели, сверх своих радиусов. */
const SLOT_GAP = 0.4
/** Сторона ячейки, по которой slotsAround ищет занятые места рядом: не меньше, чем два самых крупных радиуса с зазором. */
const SLOT_CELL = 2 * MAX_UNIT_RADIUS + SLOT_GAP
/** Ближе стольких тайлов к месту за целью не должно быть других врагов: иначе место — в строю чужой армии, см. slotsAround. */
const GUARD_RANGE = 4
/** Насколько кольца мест у разных нападающих могут разниться, чтобы считаться одним: см. slotsAround. */
const FULL_RING = 0.25

/** Гонящийся за целью: носитель, на сколько ему подойти к краю цели и стоит ли он уже на выстреле. */
interface Pursuer {
  entity: Entity
  x: number
  y: number
  radius: number
  reach: number
  foot: boolean
  /** Уже стреляет с места: его место — где стоит. */
  settled: boolean
  player: number
}

/**
 * Места вокруг цели для гонящихся за ней: каждому — точка на расстоянии его выстрела от края цели, как можно ближе
 * к той стороне, с которой он подходит, и не ближе SLOT_GAP к соседям. Немногие с дальним оружием встают дугой со
 * своей стороны, а когда на дуге тесно — лишние занимают места дальше по кругу, и дуга замыкается в кольцо.
 * Без мест все ехали бы в одну ближайшую точку: передние вставали бы стрелять, задние упирались бы в них.
 * За цель — дальше четверти круга от своей стороны — встают, только если там нет других врагов (guarded): одинокую цель
 * толпа обступает, а цель в строю чужой армии — нет, иначе лишние шли бы на места сквозь этот строй.
 * Сначала места занимают уже стреляющие, потом гонящиеся — от ближних к дальним. Кому места не нашлось, в ответе нет.
 */
function slotsAround(sim: Sim, target: Mark, pursuers: readonly Pursuer[], guarded: (x: number, y: number, player: number) => boolean) {
  const slots = new Map<Entity, { x: number; y: number }>()
  // Занятые места — по ячейкам SLOT_CELL: проверять каждое место против всех занятых — квадрат от числа нападающих.
  const taken = new Map<number, { x: number; y: number; radius: number }[]>()
  const take = (x: number, y: number, radius: number) => {
    const key = tileKey(Math.floor(x / SLOT_CELL), Math.floor(y / SLOT_CELL))
    const cell = taken.get(key)
    if (cell) cell.push({ x, y, radius })
    else taken.set(key, [{ x, y, radius }])
  }
  const free = (x: number, y: number, radius: number) => {
    const cellX = Math.floor(x / SLOT_CELL)
    const cellY = Math.floor(y / SLOT_CELL)
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        for (const other of taken.get(tileKey(cellX + dx, cellY + dy)) ?? []) {
          if (Math.hypot(other.x - x, other.y - y) < other.radius + radius + SLOT_GAP) return false
        }
      }
    }
    return true
  }
  const centerX = target.left + target.width / 2
  const centerY = target.top + target.height / 2
  const order = [...pursuers].sort((a, b) => Number(b.settled) - Number(a.settled) || Math.hypot(a.x - centerX, a.y - centerY) - Math.hypot(b.x - centerX, b.y - centerY))
  // Кольца, на которых места уже не нашлось: занятых мест только прибавляется, и такому же или крупнее там его не найти.
  // Без этого в толпе каждый следующий перебирал бы весь круг впустую.
  const full: { ring: number; radius: number }[] = []
  for (const pursuer of order) {
    if (pursuer.settled) {
      take(pursuer.x, pursuer.y, pursuer.radius)
      continue
    }
    const bearing = Math.atan2(pursuer.y - centerY, pursuer.x - centerX)
    const ring = pursuer.reach + target.radius + Math.min(target.width, target.height) / 2
    if (full.some((other) => Math.abs(other.ring - ring) < FULL_RING && other.radius <= pursuer.radius)) continue
    // Шаг по кругу — полместа: так соседи встают плотно, но друг в друга не заходят.
    const step = (pursuer.radius + SLOT_GAP / 2) / Math.max(1, ring)
    for (let k = 0; k * step <= Math.PI; k++) {
      let found: { x: number; y: number } | undefined
      for (const angle of k ? [bearing + k * step, bearing - k * step] : [bearing]) {
        const dx = Math.cos(angle)
        const dy = Math.sin(angle)
        // Точка, где луч из центра выходит из основания цели, и от неё — на выстрел наружу.
        const edge = Math.min(dx ? target.width / 2 / Math.abs(dx) : Infinity, dy ? target.height / 2 / Math.abs(dy) : Infinity)
        const out = (Number.isFinite(edge) ? edge : 0) + target.radius + pursuer.reach
        const x = centerX + dx * out
        const y = centerY + dy * out
        if (!isWalkable(sim, Math.floor(x), Math.floor(y), pursuer.foot) || !free(x, y, pursuer.radius)) continue
        if (k * step > Math.PI / 2 && guarded(x, y, pursuer.player)) continue
        found = { x, y }
        break
      }
      if (!found) continue
      slots.set(pursuer.entity, found)
      take(found.x, found.y, pursuer.radius)
      break
    }
    if (!slots.has(pursuer.entity)) full.push({ ring, radius: pursuer.radius })
  }
  return slots
}

/** На начало стрельбы собирает носителей в погоне. Позиции для каждой цели подбирает при первом запросе. */
export function attackPositions(sim: Sim, shooters: readonly Row<[typeof Armed]>[], targets: CombatTargets) {
  const { world } = sim

  /**
   * Кто за какой целью гонится — наземные носители, на начало тика: им раздаются места вокруг цели, см. slotsAround.
   * У носителя с несколькими турелями подход — по самой короткой из погонь: на месте должны доставать все.
   */
  const pursuers = new Map<Entity, Map<Entity, Pursuer>>()
  for (const [entity, armed] of shooters) {
    if (!armed.chase || armed.target === NONE) continue
    const carrier = carrierOf(sim, entity)
    const unit = world.get(carrier, Unit)
    const position = world.get(carrier, Position)
    const weapon = weaponOf(sim, entity)
    if (!unit || !position || !weapon || flies(unit.type)) continue
    const spec: WeaponSpec = WEAPONS[weapon]
    const reach = Math.max((spec.minRange ?? 0) + SLOT_MARGIN, spec.range - SLOT_MARGIN)
    const target = targets.marks.get(armed.target as Entity)
    let around = pursuers.get(armed.target as Entity)
    if (!around) pursuers.set(armed.target as Entity, (around = new Map()))
    const known = around.get(carrier)
    if (known && known.reach <= reach) continue
    const settled = !world.has(carrier, Path) && !!target && distanceTo(target, position.x, position.y) <= spec.range
    around.set(carrier, { entity: carrier, x: position.x, y: position.y, radius: UNITS[unit.type].radius, reach, foot: onFoot(unit.type), settled, player: ownerOf(sim, carrier) })
  }
  /** Места вокруг целей; раздаются, когда за местом впервые в тике обращаются. */
  const slots = new Map<Entity, Map<Entity, { x: number; y: number }>>()
  return (target: Mark, carrier: Entity) => {
    let around = slots.get(target.entity)
    if (!around) {
      // Есть ли у места другие враги, кроме самой цели.
      const guarded = (x: number, y: number, player: number) =>
        targets.near(x, y, GUARD_RANGE).some((mark) => mark.entity !== target.entity && targets.enemy(player, mark) && distanceTo(mark, x, y) <= GUARD_RANGE)
      slots.set(target.entity, (around = slotsAround(sim, target, [...(pursuers.get(target.entity)?.values() ?? [])], guarded)))
    }
    return around.get(carrier)
  }
}
