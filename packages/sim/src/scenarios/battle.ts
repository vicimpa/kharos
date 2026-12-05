import type { Entity } from '@kharos/engine/ecs'
import { TRAINING_PLAYER, orderAttack } from '../combat/fight'
import { Armed, Owner, Path, Position, Unit } from '../components'
import { setStance } from '../units/tactics'
import { canHitLayer, turretsOf } from '../combat/turrets'
import { DEFAULT_BATTLE_CONFIG } from '../settings'
import type { Sim } from '../state'
import { UNITS, UNIT_TYPES, flies, isFighter, unitSpec, type UnitType } from '../units/unitTypes'
import { canStand } from '../units/passability'
import { spawnUnit } from '../units/spawn'

/**
 * Случайная армия из боевых юнитов на budget кредитов, без машин снабжения: юниты добираются по одному, пока хватает денег хотя бы
 * на самого дешёвого из разрешённых. weights — насколько часто берётся каждый тип: 0 — не берётся совсем, тип без
 * веса берётся с весом 1; если все веса нулевые, типы равноправны. random — источник случайных чисел от 0 до 1.
 */
export function randomArmy(budget = DEFAULT_BATTLE_CONFIG.budget, weights: Partial<Record<UnitType, number>> = {}, random: () => number = Math.random) {
  const weightOf = (type: UnitType) => Math.max(0, weights[type] ?? 1)
  // Машина снабжения в бою армий не нужна: патронов там не тратят.
  let armed = UNIT_TYPES.filter((type) => isFighter(type) && !unitSpec(type).supplies)
  if (armed.some((type) => weightOf(type) > 0)) armed = armed.filter((type) => weightOf(type) > 0)
  else weights = {}
  const army: UnitType[] = []
  for (;;) {
    const affordable = armed.filter((type) => UNITS[type].cost <= budget)
    if (!affordable.length) return army
    let pick = random() * affordable.reduce((sum, type) => sum + weightOf(type), 0)
    let type = affordable[affordable.length - 1]
    for (const candidate of affordable) {
      pick -= weightOf(candidate)
      if (pick < 0) {
        type = candidate
        break
      }
    }
    army.push(type)
    budget -= UNITS[type].cost
  }
}

/** Шаг строя в тайлах и сколько колонн в глубину под него ищется место. */
const FORMATION_SPACING = 2
const FORMATION_DEPTH = 200

/**
 * Места для строя из count юнитов: колонны от тайла (x, y) в сторону side (-1 — влево, 1 — вправо), ближняя
 * к противнику заполняется первой, каждая — от середины к краям. Тайлы, где стоять нельзя, пропускаются.
 * Возвращает x, y подряд; мест меньше count, если строй упёрся в край карты.
 */
function formation(sim: Sim, x: number, y: number, side: number, count: number, air: boolean) {
  const rows = Math.max(3, Math.ceil(Math.sqrt(count * 2)))
  const tiles: number[] = []
  for (let column = 0; column < FORMATION_DEPTH && tiles.length < count * 2; column++) {
    for (let row = 0; row < rows && tiles.length < count * 2; row++) {
      // 0, 1, -1, 2, -2…
      const offset = row % 2 ? (row + 1) / 2 : -row / 2
      const tileX = x + side * column * FORMATION_SPACING
      const tileY = y + offset * FORMATION_SPACING
      if (canStand(sim, air, tileX, tileY)) tiles.push(tileX, tileY)
    }
  }
  return tiles
}

/**
 * Показательный бой: две армии по обе стороны от тайла (x, y) — own игрока player слева, foe учебного противника
 * справа; передний ряд каждой — в gap тайлах от него, остальные строятся за ним. Без составов каждая сторона
 * получает свою случайную армию той же цены. Сами они не сойдутся: вести их в бой должен driveBattle.
 */
export function spawnBattle(sim: Sim, player: number, x: number, y: number, own = randomArmy(), foe = randomArmy(), gap = DEFAULT_BATTLE_CONFIG.gap) {
  for (const [owner, side, army] of [[player, -1, own], [TRAINING_PLAYER, 1, foe]] as const) {
    for (const air of [false, true]) {
      const types = army.filter((type) => flies(type) === air)
      const tiles = formation(sim, x + side * gap, y, side, types.length, air)
      const units: Entity[] = []
      for (let i = 0; i < types.length && i * 2 < tiles.length; i++) units.push(spawnUnit(sim, types[i], owner, tiles[i * 2], tiles[i * 2 + 1]))
      // Обе армии агрессивны: увидел врага — идёт на него. В обороне юнит под огнём издалека стоял бы и молчал.
      setStance(sim, owner, units, 'aggressive')
    }
  }
}

/**
 * Ведёт показательный бой: каждому вооружённому юниту без цели указывает ближайшего врага, которого тот может достать.
 * Возвращает false, когда бой кончился: хотя бы у одной из сторон не осталось юнитов или ни одна не может достать
 * другую — например, бомбардировщики против бомбардировщиков: в воздух бьёт только оружие с air, и такой бой шёл бы вечно.
 */
export function driveBattle(sim: Sim, player: number) {
  const { world } = sim
  const units: { entity: Entity; player: number; x: number; y: number; air: boolean; hitsGround: boolean; hitsAir: boolean }[] = []
  for (const [entity, unit, position, owner] of world.query(Unit, Position, Owner)) {
    units.push({
      entity, player: owner.player, x: position.x, y: position.y, air: flies(unit.type),
      hitsGround: canHitLayer(sim, entity, false), hitsAir: canHitLayer(sim, entity, true),
    })
  }
  const engaged = (gunner: Entity) => {
    const armed = world.get(gunner, Armed)
    return !!armed && world.has(armed.target as Entity, Position)
  }
  const reaches = (from: (typeof units)[number], to: (typeof units)[number]) =>
    from.player !== to.player && (to.air ? from.hitsAir : from.hitsGround)
  for (const self of units) {
    if ((!self.hitsGround && !self.hitsAir) || world.has(self.entity, Path)) continue
    // Уже занятый стрелок или его турель продолжает бой с прежней целью.
    if (engaged(self.entity) || turretsOf(sim, self.entity).some(engaged)) continue
    let nearest: Entity | null = null
    let best = Infinity
    for (const other of units) {
      if (!reaches(self, other)) continue
      const distance = (other.x - self.x) ** 2 + (other.y - self.y) ** 2
      if (distance < best) {
        best = distance
        nearest = other.entity
      }
    }
    if (nearest !== null) orderAttack(sim, self.player, [self.entity], nearest)
  }
  return units.some((unit) => unit.player === player) && units.some((unit) => unit.player !== player) && units.some((from) => units.some((to) => reaches(from, to)))
}
