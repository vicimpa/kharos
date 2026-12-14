import type { Entity } from '@kharos/engine/ecs'
import { unitSpec, type UnitType } from './unitTypes'
import { keyTile, tileKey } from '@kharos/engine/terrain'
import { BUILDINGS, CORE } from '../base/buildings'
import { Armed, Flight, Hauler, Health, Magazine, Owner, Repair, Position, Producer, Unit } from '../components'
import { STARTING_CREDITS, addCredits } from '../economy/credits'
import { equipStorage } from '../economy/storage'
import type { Sim } from '../state'
import { mountTurrets } from '../combat/turrets'
import { freeTilesNear, isWalkable, vehicleReach } from './passability'

/** Какую долю прочности пехотинец восстанавливает сам за секунду. */
export const INFANTRY_REGEN = 0.02

/**
 * С чем игрок появляется в мире: MCV, две багги и взвод пехоты — отбиться от первого налёта. Строителей нет: их
 * заказывают в развёрнутом главном здании, на это есть кредиты (STARTING_CREDITS).
 */
export const STARTING_UNITS: readonly UnitType[] = ['mcv', 'buggy', 'buggy', 'infantry', 'infantry', 'infantry']

/** Сколько тайлов вокруг точки появления должно быть доступно технике: иначе база заперта обрывами. */
const SPAWN_ROOM = 2000

/** Не заперто ли место (x, y): техника отсюда доедет хотя бы до SPAWN_ROOM тайлов. */
export const notWalledIn = (sim: Sim, x: number, y: number) => isWalkable(sim, x, y) && vehicleReach(sim, x, y, SPAWN_ROOM).size >= SPAWN_ROOM

type SpawnTile = { x: number; y: number }

/** Ближайшая пригодная точка с выездом для техники. В тесном мире выбираем крупнейший доступный карман. */
export function openSpawn(sim: Sim, x: number, y: number, radius?: number): SpawnTile
export function openSpawn(sim: Sim, x: number, y: number, radius: number, fits: (x: number, y: number) => boolean): SpawnTile | undefined
export function openSpawn(sim: Sim, x: number, y: number, radius = 64, fits?: (x: number, y: number) => boolean): SpawnTile | undefined {
  const { left, top, right, bottom } = sim.bounds
  const checked = new Set<number>()
  let best: SpawnTile | undefined
  let bestRoom = 0
  const consider = (tileX: number, tileY: number) => {
    if (checked.has(tileKey(tileX, tileY)) || !isWalkable(sim, tileX, tileY) || (fits && !fits(tileX, tileY))) return false
    const room = vehicleReach(sim, tileX, tileY, SPAWN_ROOM)
    if (room.size >= SPAWN_ROOM) return true
    if (room.size > bestRoom) {
      bestRoom = room.size
      best = { x: tileX, y: tileY }
    }
    for (const key of room) checked.add(key)
    return false
  }
  if (consider(x, y)) return { x, y }
  for (let ring = 1; ring <= radius; ring++) {
    for (let cx = Math.max(left, x - ring); cx <= Math.min(right - 1, x + ring); cx++) {
      if (y - ring >= top && consider(cx, y - ring)) return { x: cx, y: y - ring }
      if (y + ring < bottom && consider(cx, y + ring)) return { x: cx, y: y + ring }
    }
    for (let cy = Math.max(top, y - ring + 1); cy <= Math.min(bottom - 1, y + ring - 1); cy++) {
      if (x - ring >= left && consider(x - ring, cy)) return { x: x - ring, y: cy }
      if (x + ring < right && consider(x + ring, cy)) return { x: x + ring, y: cy }
    }
  }
  return best ?? (fits ? undefined : { x, y })
}

/** Создаёт юнит в центре тайла (x, y). */
export function spawnUnit(sim: Sim, type: UnitType, player: number, x: number, y: number) {
  const position = { x: x + 0.5, y: y + 0.5 }
  const { world } = sim
  const spec = unitSpec(type)
  // Пехоту не чинят: она поправляется сама.
  const infantry = spec.kind === 'infantry'
  const entity = world.spawn(Position(position), Unit({ type, prevX: position.x, prevY: position.y }), Owner({ player }), Health(infantry ? { repairable: false, regen: INFANTRY_REGEN } : {}))
  if (type === 'mcv') world.add(entity, Producer)
  if (spec.flight) world.add(entity, Flight({ seconds: spec.flight.seconds }))
  if (spec.hauls) world.add(entity, Hauler)
  if (spec.weapon) world.add(entity, Armed)
  if (spec.ammo) world.add(entity, Magazine({ ammo: spec.ammo }))
  if (spec.repair) world.add(entity, Repair({ radius: spec.repair }))
  equipStorage(world, entity, spec)
  mountTurrets(sim.world, entity)
  return entity
}

/** Выбирает проходимые позиции MCV и охраны, учитывая место для будущего основания. */
export function startingFormation(sim: Sim, x: number, y: number) {
  if (!isWalkable(sim, x, y)) return
  const { width, height } = BUILDINGS[CORE]
  const left = x - Math.floor(width / 2)
  const top = y - Math.floor(height / 2)
  // Охрана стоит за пределами основания в том же проходимом кармане. На узкой карте допустим строй плотнее.
  const room = vehicleReach(sim, x, y, width * height + STARTING_UNITS.length * 5)
  const usual = freeTilesNear(sim, x, y, STARTING_UNITS.length)
  if (usual.length === STARTING_UNITS.length * 2 && usual.every((v, i) => i % 2 !== 0 || room.has(tileKey(v, usual[i + 1])))) return usual
  const tiles = [[x, y]]
  const compact: number[][] = []
  for (const key of room) {
    const cell = keyTile(key)
    if (cell.x >= left && cell.x < left + width && cell.y >= top && cell.y < top + height) continue
    const list = (cell.x - x) % 2 === 0 && (cell.y - y) % 2 === 0 ? tiles : compact
    list.push([cell.x, cell.y])
    if (tiles.length === STARTING_UNITS.length) break
  }
  tiles.push(...compact.slice(0, STARTING_UNITS.length - tiles.length))
  if (tiles.length === STARTING_UNITS.length) return tiles.flat()
}

/**
 * Стартовый набор игрока вокруг тайла (x, y) и стартовые кредиты.
 * Возвращает созданных юнитов; их меньше, если места не хватило.
 */
export function spawnStartingUnits(sim: Sim, player: number, x: number, y: number) {
  addCredits(sim, player, STARTING_CREDITS)
  const tiles = startingFormation(sim, x, y) ?? freeTilesNear(sim, x, y, STARTING_UNITS.length)
  const units: Entity[] = []
  for (let i = 0; i < STARTING_UNITS.length && i * 2 < tiles.length; i++) {
    units.push(spawnUnit(sim, STARTING_UNITS[i], player, tiles[i * 2], tiles[i * 2 + 1]))
  }
  return units
}
