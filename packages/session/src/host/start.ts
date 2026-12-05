import { Terrain, terrainAt } from '@kharos/engine/terrain'
import type { Sim } from '@kharos/sim'
import { BUILDINGS, CORE } from '@kharos/sim/base'
import { Owner, Player, Position, Unit } from '@kharos/sim/components'
import { canStartAt, protect, startingSpot, wipePlayer } from '@kharos/sim/players'
import { forgetDeposits, paveOwnerOf } from '@kharos/sim/terrain'
import { isWalkable, notWalledIn, spawnStartingUnits } from '@kharos/sim/units'
import { forgetBuildings, forgetRecall } from '@kharos/sim/vision'

/**
 * Где появляется новый игрок: в случайной точке карты, на скале, где хватит места под базу, и не ближе SPAWN_APART
 * тайлов к чужим юнитам и зданиям. Не нашлось за SPAWN_TRIES попыток — требование к расстоянию слабеет вдвое.
 */
const SPAWN_APART = 96
const SPAWN_TRIES = 400
/** Сколько тайлов скалы должно быть в квадрате SPAWN_AREA вокруг точки появления: MCV есть где развернуться. */
const SPAWN_AREA = 6
const SPAWN_ROCK = 100
/** Отступ точки появления от края карты. */
const SPAWN_MARGIN = 16
/** Запасной круг: если случайной точки не нашлось, поиск площадки расходится от точки на этом круге. */
const SPAWN_RADIUS = 24
/** Сколько игроков помещается на круге появления; следующие встают на круг шире. */
const SPAWN_SLOTS = 8

/** Мир не вмещает ещё один стартовый отряд. Подключение может попробовать снова после освобождения места. */
export class NoStartingSite extends Error {
  constructor() {
    super('Нет свободной площадки для стартовой базы')
  }
}

/** Случайная точка появления: на скале, просторная и подальше от других игроков; undefined — не нашлась. */
function spawnPoint(sim: Sim, who: number, random: () => number) {
  // MCV соседа тоже должен суметь развернуться после появления нашей базы.
  const others: { x: number; y: number; reserve: number }[] = []
  for (const [id, position, owner] of sim.world.query(Position, Owner)) {
    if (owner.player === who) continue
    const reserve = sim.world.get(id, Unit)?.type === 'mcv' ? (BUILDINGS[CORE].zone ?? 0) + 3 : 8
    others.push({ ...position, reserve })
  }
  const clear = (x: number, y: number) => others.every(other => (other.x - x - 0.5) ** 2 + (other.y - y - 0.5) ** 2 >= other.reserve ** 2)
  const { left, top, right, bottom } = sim.bounds
  const halfX = Math.max(0, (right - left) / 2 - SPAWN_MARGIN)
  const halfY = Math.max(0, (bottom - top) / 2 - SPAWN_MARGIN)
  for (let apart = SPAWN_APART; apart >= 8; apart /= 2) {
    for (let attempt = 0; attempt < SPAWN_TRIES; attempt++) {
      const x = Math.floor((left + right) / 2 + (random() * 2 - 1) * halfX)
      const y = Math.floor((top + bottom) / 2 + (random() * 2 - 1) * halfY)
      if (terrainAt(sim.land, x, y) !== Terrain.Rock || !isWalkable(sim, x, y)) continue
      if (others.some((other) => Math.hypot(other.x - x, other.y - y) < apart)) continue
      let rock = 0
      for (let dy = -SPAWN_AREA; dy <= SPAWN_AREA; dy++) {
        for (let dx = -SPAWN_AREA; dx <= SPAWN_AREA; dx++) if (terrainAt(sim.land, x + dx, y + dy) === Terrain.Rock) rock++
      }
      // Обрывы не должны запирать базу: технике надо куда-то выехать.
      if (rock < SPAWN_ROCK || !notWalledIn(sim, x, y)) continue
      // MCV встаёт ровно в точку: развернуться он должен сразу, не ища места.
      if (canStartAt(sim, who, x, y, clear)) return { x, y }
    }
  }
  // На малых, плотно заселённых и отредактированных картах ищем и за пределами случайной выборки.
  const slot = who - 1
  const radius = SPAWN_RADIUS * (1 + Math.floor(slot / SPAWN_SLOTS))
  const angle = slot / SPAWN_SLOTS * Math.PI * 2
  const clamp = (value: number, from: number, to: number) => Math.max(from, Math.min(to - 1, Math.round(value)))
  return startingSpot(sim, who, clamp(Math.cos(angle) * radius, left, right), clamp(Math.sin(angle) * radius, top, bottom), clear)
}

function place(sim: Sim, who: number, spot: { x: number; y: number }) {
  spawnStartingUnits(sim, who, spot.x, spot.y)
  protect(sim, who)
}

/** Выдаёт свободного игрока со стартовым отрядом. При отказе мир и свободный номер сохраняются. */
export function startNewPlayer(sim: Sim, first: number, random: () => number): number {
  // В импортированном редакторском мире у владельца имущества может ещё не быть сетевого токена.
  const occupied = new Set<number>()
  for (const [, owner] of sim.world.query(Owner)) occupied.add(owner.player)
  for (const [, info] of sim.world.query(Player)) occupied.add(info.id)
  let candidate = first
  while (occupied.has(candidate)) candidate++
  const spot = spawnPoint(sim, candidate, random)
  if (!spot) throw new NoStartingSite()
  place(sim, candidate, spot)
  return candidate
}

/** Сначала ищет площадку, затем заменяет базу и разведку игрока. При отказе можно попробовать снова. */
export function restartPlayer(sim: Sim, who: number, random: () => number): boolean {
  const spot = spawnPoint(sim, who, random)
  if (!spot) return false
  wipePlayer(sim, who)
  sim.vision.forget(who)
  forgetBuildings(sim.buildMemory, who)
  forgetRecall(sim.landMemory, who)
  forgetRecall(sim.paveMemory, who)
  // Собственные дороги переживают возрождение и по-прежнему известны хозяину.
  const ownPaving = new Map<number, number>()
  for (const [key, code] of sim.paving.tiles()) if (paveOwnerOf(code) === who) ownPaving.set(key, code)
  sim.paveMemory.known.set(who, ownPaving)
  forgetDeposits(sim.deposits, who)
  place(sim, who, spot)
  return true
}
