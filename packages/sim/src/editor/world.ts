import type { Entity } from '@kharos/engine/ecs'
import { isBuildable, isCliffFoot, terrainAt, tileKey } from '@kharos/engine/terrain'
import { cancelDeploy } from '../base/conversion'
import { BUILDINGS, canPlace, placeBuilding, type BuildingType, type Occupancy } from '../base/buildings'
import { Attached, Building, Carrier, Ghost, Turret, Health, Inventory, Owner, Path, Player, Position, Unit } from '../components'
import { DEPOSIT_CELL, DEPOSIT_SIZE, addDeposit, depositAt, depositsIn, depositNear, dropDeposit, reserveLeft, type DepositKind, type DepositSpot } from '../terrain/deposits'
import { creditsOf, addCredits } from '../economy/credits'
import { releaseHauler } from '../logistics/haulers'
import { apply } from '../orders/apply'
import type { Command } from '../orders/command'
import { ownerOf, wrap } from '../common'
import { clearOrders } from '../orders/queue'
import { stopUnit } from '../orders/assignments'
import type { Good } from '../economy/resources'
import type { GameView, Sim } from '../state'
import { followCarriers } from '../combat/turrets'
import { UNITS, flies, onFoot, type UnitType } from '../units/unitTypes'
import { canStand } from '../units/passability'
import { spawnUnit } from '../units/spawn'
import { resetZones } from '../economy/zones'

export { brushTiles, describeTile, paint, type Brush, type BrushShape, type EditMode } from './brush'

/**
 * Редактор сохранений — режим бога. Симуляция в нём стоит: тиков нет, мир правится напрямую, и в сохранение ложится
 * ровно то, что поставили. Правки не проверяются на деньги, технологии и строителей, но правила места — те же, что
 * в игре: здание не встаёт туда, где его нельзя построить, юнит — туда, где ему не стоять.
 */

/**
 * Турели встают на носители. Мир стоит, поэтому их прошлое место — нынешнее: иначе турель рисовалась бы на полпути от
 * старого места носителя.
 */
function settle(sim: Sim) {
  followCarriers(sim)
  for (const [, position, turret] of sim.world.query(Position, Turret)) Object.assign(turret, { prevX: position.x, prevY: position.y, prevAngle: turret.angle })
}

/** Игроки мира, по возрастанию номера. */
export function playersOf(sim: GameView): number[] {
  const ids = new Set<number>()
  for (const [, player] of sim.world.query(Player)) if (player.id) ids.add(player.id)
  for (const [, owner] of sim.world.query(Owner)) if (owner.player) ids.add(owner.player)
  return [...ids].sort((a, b) => a - b)
}

/** Заводит нового игрока без кредитов и возвращает его номер. */
export function addPlayer(sim: Sim) {
  const id = Math.max(0, ...playersOf(sim)) + 1
  addCredits(sim, id, 0)
  return id
}

/** Камера игрока в начале игры: середина экрана в тайлах и масштаб; undefined — не задана. */
export function playerCamera(sim: GameView, player: number): { x: number; y: number; zoom: number } | undefined {
  for (const [, data] of sim.world.query(Player)) {
    if (data.id === player && data.camera.length === 3) return { x: data.camera[0], y: data.camera[1], zoom: data.camera[2] }
  }
  return undefined
}

/** Задаёт игроку камеру в начале игры; undefined — убирает: камера встанет у его юнитов. */
export function setPlayerCamera(sim: Sim, player: number, camera: { x: number; y: number; zoom: number } | undefined) {
  if (!player) return
  addCredits(sim, player, 0)
  for (const [entity, data] of sim.world.query(Player)) {
    if (data.id === player) sim.world.set(entity, Player, { camera: camera ? [camera.x, camera.y, camera.zoom] : [] })
  }
}

/** Ставит игроку ровно столько кредитов. */
export function setCredits(sim: Sim, player: number, credits: number) {
  addCredits(sim, player, Math.max(0, Math.round(credits)) - creditsOf(sim, player))
}

/** Ставит готовое здание игроку player (0 — ничьё) левым верхним углом в (x, y), если оно там встанет. */
export function putBuilding(sim: Sim, type: BuildingType, x: number, y: number, player: number): Entity | undefined {
  if (!canPlace(sim, type, x, y)) return undefined
  if (player) addCredits(sim, player, 0)
  return placeBuilding(sim.world, type, x, y, player)
}

/** Может ли юнит вида type стоять на тайле (x, y): наземному — проходимо и не у подножия обрыва (пехоте — можно). */
function canPut(sim: GameView, type: UnitType, x: number, y: number, occupancy: Pick<Occupancy, 'at'> = sim.occupancy) {
  return canStand(sim, flies(type), x, y, onFoot(type), occupancy)
}

/** Ставит юнит игроку player на тайл (x, y), если ему там стоять. */
export function putUnit(sim: Sim, type: UnitType, x: number, y: number, player: number): Entity | undefined {
  if (!canPut(sim, type, x, y)) return undefined
  if (player) addCredits(sim, player, 0)
  const unit = spawnUnit(sim, type, player, x, y)
  settle(sim)
  return unit
}

/** Только после проверки всего переноса. Путь и площадка развёртывания привязаны к прежней позиции. */
function relocateUnit(sim: Sim, entity: Entity, x: number, y: number) {
  const { world } = sim
  cancelDeploy(sim, ownerOf(sim, entity), entity)
  Object.assign(world.get(entity, Position)!, { x, y })
  Object.assign(world.get(entity, Unit)!, { prevX: x, prevY: y })
  world.remove(entity, Path)
}

/** Переносит юнит на тайл (x, y), если ему там стоять. Здания не переносятся: их сносят и ставят заново. */
export function moveUnit(sim: Sim, entity: Entity, x: number, y: number) {
  const { world } = sim
  const unit = world.get(entity, Unit)
  const position = world.get(entity, Position)
  if (!unit || !position || !canPut(sim, unit.type, x, y)) return false
  relocateUnit(sim, entity, x + 0.5, y + 0.5)
  settle(sim)
  return true
}

/** Убирает здание или юнит вместе с его турелями, без взрыва и без груза на земле. */
export function erase(sim: Sim, entity: Entity) {
  const { world } = sim
  if (!world.alive(entity) || world.has(entity, Attached)) return
  releaseHauler(sim, entity)
  for (const turret of world.get(entity, Carrier)?.turrets ?? []) if (world.alive(turret as Entity)) world.destroy(turret as Entity)
  world.destroy(entity)
}

/** Передаёт здание или юнит игроку player вместе с турелями. */
export function setOwner(sim: Sim, entity: Entity, player: number) {
  const { world } = sim
  if (player) addCredits(sim, player, 0)
  for (const target of [entity, ...((world.get(entity, Carrier)?.turrets ?? []) as Entity[])]) {
    if (world.has(target, Owner)) world.set(target, Owner, { player })
  }
  // Кэш сетей следит только за появлением и исчезновением зданий: здание сменило хозяина — сети пересчитываются.
  if (world.has(entity, Building)) resetZones(sim)
}

/** Прочность — доля от полной, от 1% до 100%. */
export function setHealth(sim: Sim, entity: Entity, share: number) {
  const health = sim.world.get(entity, Health)
  if (health) health.value = health.max * Math.min(1, Math.max(0.01, share))
}

/** Кладёт на склад ровно amount груза. Объём и пределы склада не мешают: это бог, а не грузовик. */
export function setStock(sim: Sim, entity: Entity, good: Good, amount: number) {
  const inventory = sim.world.get(entity, Inventory)
  if (!inventory) return
  const value = Math.max(0, Math.round(amount))
  if (value) inventory.items[good] = value
  else delete inventory.items[good]
}

/** Что под тайлом (x, y) для редактора: юнит, если он там стоит, иначе здание. */
export function entityAt(sim: GameView, x: number, y: number): Entity | undefined {
  let best: Entity | undefined
  let nearest = Infinity
  for (const [entity, position, unit] of sim.world.query(Position, Unit)) {
    if (sim.world.has(entity, Ghost)) continue
    const distance = Math.hypot(position.x - x, position.y - y)
    if (distance <= Math.max(0.5, UNITS[unit.type].radius) && distance < nearest) {
      nearest = distance
      best = entity
    }
  }
  return best ?? sim.occupancy.at(Math.floor(x), Math.floor(y))
}

/** Месторождение под точкой (x, y): то, на чьи тайлы она попала, или null. */
export function depositUnder(sim: GameView, x: number, y: number): DepositSpot | null {
  const spot = depositNear(sim, x, y, DEPOSIT_SIZE)
  return spot && x >= spot.x && x < spot.x + DEPOSIT_SIZE && y >= spot.y && y < spot.y + DEPOSIT_SIZE ? spot : null
}

/**
 * Можно ли положить месторождение левым верхним тайлом в (x, y): там, где встала бы шахта, — скала не у подножия
 * обрыва, — и не внахлёст с другим месторождением. ignore — месторождения, которые переносят: они уйдут со своих мест.
 */
export function canPutDeposit(sim: GameView, x: number, y: number, ignore: readonly DepositSpot[] = []) {
  const { bounds, land } = sim
  if (x < bounds.left || y < bounds.top || x + DEPOSIT_SIZE > bounds.right || y + DEPOSIT_SIZE > bounds.bottom) return false
  for (let cellY = Math.floor((y - DEPOSIT_SIZE) / DEPOSIT_CELL); cellY <= Math.floor((y + DEPOSIT_SIZE) / DEPOSIT_CELL); cellY++) {
    for (let cellX = Math.floor((x - DEPOSIT_SIZE) / DEPOSIT_CELL); cellX <= Math.floor((x + DEPOSIT_SIZE) / DEPOSIT_CELL); cellX++) {
      for (const other of depositsIn(sim, cellX, cellY)) {
        if (ignore.some((spot) => spot.x === other.x && spot.y === other.y)) continue
        if (Math.abs(other.x - x) < DEPOSIT_SIZE && Math.abs(other.y - y) < DEPOSIT_SIZE) return false
      }
    }
  }
  for (let tileY = y; tileY < y + DEPOSIT_SIZE; tileY++) {
    for (let tileX = x; tileX < x + DEPOSIT_SIZE; tileX++) if (!isBuildable(terrainAt(land, tileX, tileY)) || isCliffFoot(land, tileX, tileY)) return false
  }
  return true
}

/** Кладёт ещё одно месторождение вида kind с запасом reserve левым верхним тайлом в (x, y); прежние остаются, где были. */
export function putDeposit(sim: Sim, x: number, y: number, kind: DepositKind, reserve: number, ignore: readonly DepositSpot[] = []) {
  if (!canPutDeposit(sim, x, y, ignore)) return false
  addDeposit(sim, { x, y, kind, reserve: Math.max(0, Math.round(reserve)) })
  return true
}

/** Меняет месторождению вид и сколько в нём осталось. */
export function setDeposit(sim: Sim, spot: DepositSpot, kind: DepositKind, left: number) {
  // Добытое забывается: запас — ровно столько, сколько осталось.
  dropDeposit(sim, spot.x, spot.y)
  addDeposit(sim, { x: spot.x, y: spot.y, kind, reserve: Math.max(0, Math.round(left)) })
}

/** Убирает месторождение. */
export function removeDeposit(sim: Sim, spot: DepositSpot) {
  dropDeposit(sim, spot.x, spot.y)
}

/**
 * Призрак юнита под указателем: юнит, который встанет по щелчку, нарисован полупрозрачным. Он в мире, но не в счёт:
 * его не выбрать, а перед сохранением его убирают. Возвращает призрак; undefined — показывать нечего.
 */
export function moveGhost(sim: Sim, ghost: Entity | undefined, type: UnitType, player: number, x: number, y: number): Entity | undefined {
  const { world } = sim
  if (ghost !== undefined && world.alive(ghost) && world.get(ghost, Unit)?.type === type && world.get(ghost, Owner)?.player === player) {
    const position = world.get(ghost, Position)!
    Object.assign(position, { x: x + 0.5, y: y + 0.5 })
    Object.assign(world.get(ghost, Unit)!, { prevX: x + 0.5, prevY: y + 0.5 })
    world.get(ghost, Ghost)!.blocked = !canPut(sim, type, x, y)
    settle(sim)
    return ghost
  }
  if (ghost !== undefined) erase(sim, ghost)
  const entity = spawnUnit(sim, type, player, x, y)
  world.add(entity, Ghost({ blocked: !canPut(sim, type, x, y) }))
  settle(sim)
  return entity
}

/**
 * Сдвигает юниты, здания и месторождения вместе на (dx, dy) тайлов: всё или ничего. Здания встают по правилам места,
 * юниты — где им стоять, месторождения — где их можно положить; друг другу сдвигаемые не мешают — места, откуда они
 * ушли, свободны. Возвращает новые места месторождений или null, если сдвинуть нельзя.
 */
export function moveGroup(sim: Sim, entities: Iterable<Entity>, dx: number, dy: number, deposits: readonly DepositSpot[] = []): DepositSpot[] | null {
  const { world } = sim
  if (!dx && !dy) return [...deposits]
  if (!deposits.every((spot) => canPutDeposit(sim, spot.x + dx, spot.y + dy, deposits))) return null
  const buildings: { entity: Entity; x: number; y: number; type: BuildingType }[] = []
  const units: { entity: Entity; x: number; y: number; type: UnitType }[] = []
  for (const entity of entities) {
    const position = world.get(entity, Position)
    if (!position || !world.alive(entity) || world.has(entity, Ghost)) continue
    const building = world.get(entity, Building)
    if (building) buildings.push({ entity, x: position.x, y: position.y, type: building.type })
    else {
      const unit = world.get(entity, Unit)
      if (unit) units.push({ entity, x: position.x, y: position.y, type: unit.type })
    }
  }
  const vacating = new Set(buildings.map(({ entity }) => entity))
  const destinations = new Map<number, Entity>()
  const afterMove = {
    vacating,
    at(x: number, y: number) {
      const placed = destinations.get(tileKey(x, y))
      if (placed !== undefined) return placed
      const current = sim.occupancy.at(x, y)
      return current !== undefined && vacating.has(current) ? undefined : current
    },
  }
  for (const { entity, x, y, type } of buildings) {
    const left = x + dx
    const top = y + dy
    if (!canPlace(sim, type, left, top, 0, afterMove)) return null
    const { width, height } = BUILDINGS[type]
    for (let ty = top; ty < top + height; ty++) {
      for (let tx = left; tx < left + width; tx++) destinations.set(tileKey(tx, ty), entity)
    }
  }
  for (const { x, y, type } of units) {
    if (!canPut(sim, type, Math.floor(x + dx), Math.floor(y + dy), afterMove)) return null
  }
  // Наблюдатели занятости видят только подтверждённый перенос.
  for (const { entity } of buildings) world.remove(entity, Position)
  for (const { entity, x, y } of buildings) world.add(entity, Position({ x: x + dx, y: y + dy }))
  for (const { entity, x, y } of units) relocateUnit(sim, entity, x + dx, y + dy)
  // Месторождения сначала все уходят, потом все встают: иначе первое встало бы на ещё не освобождённое место второго.
  const moving = deposits.map((spot) => ({ ...spot, left: reserveLeft(sim, spot.x, spot.y) }))
  for (const spot of moving) removeDeposit(sim, spot)
  for (const { x, y, kind, left } of moving) addDeposit(sim, { x: x + dx, y: y + dy, kind, reserve: left })
  // Здания переехали, а кэш сетей следит только за их появлением и исчезновением.
  if (buildings.length) resetZones(sim)
  settle(sim)
  return moving.map((spot) => depositAt(sim, spot.x + dx, spot.y + dy)!)
}

/** Месторождения, середина которых в прямоугольнике в тайлах. */
export function depositsInBox(sim: GameView, left: number, top: number, right: number, bottom: number): DepositSpot[] {
  const found: DepositSpot[] = []
  for (let cellY = Math.floor((top - DEPOSIT_SIZE) / DEPOSIT_CELL); cellY <= Math.floor(bottom / DEPOSIT_CELL); cellY++) {
    for (let cellX = Math.floor((left - DEPOSIT_SIZE) / DEPOSIT_CELL); cellX <= Math.floor(right / DEPOSIT_CELL); cellX++) {
      for (const spot of depositsIn(sim, cellX, cellY)) {
        const x = spot.x + DEPOSIT_SIZE / 2
        const y = spot.y + DEPOSIT_SIZE / 2
        if (x >= left && x <= right && y >= top && y <= bottom) found.push(spot)
      }
    }
  }
  return found
}

/** Куда смотрит юнит, в радианах: корпус поворачивается сразу, без сглаживания. */
export function setFacing(sim: Sim, entity: Entity, facing: number) {
  const unit = sim.world.get(entity, Unit)
  if (!unit) return
  unit.facing = unit.prevFacing = wrap(facing)
  settle(sim)
}

/**
 * Куда смотрят турели юнита или здания, в радианах на карте: турель поворачивается относительно носителя.
 * index — только эта турель по порядку креплений; нет — все.
 */
export function setTurretFacing(sim: Sim, entity: Entity, facing: number, index?: number) {
  const { world } = sim
  const base = world.get(entity, Unit)?.facing ?? 0
  const turrets = (world.get(entity, Carrier)?.turrets ?? []) as Entity[]
  for (const [i, turret] of turrets.entries()) {
    const state = world.get(turret, Turret)
    if (state && (index === undefined || index === i)) state.angle = state.prevAngle = wrap(facing - base)
  }
}

/** Куда смотрит каждая турель юнита или здания, в радианах на карте, по порядку креплений. */
export function turretFacings(sim: GameView, entity: Entity): number[] {
  const { world } = sim
  const base = world.get(entity, Unit)?.facing ?? 0
  const facings: number[] = []
  for (const turret of (world.get(entity, Carrier)?.turrets ?? []) as Entity[]) {
    const state = world.get(turret, Turret)
    if (state) facings.push(wrap(state.angle + base))
  }
  return facings
}

/** Снимает с юнита все задания: путь, стройку, цель, груз, месторождение, патруль и очередь приказов. */
export function clearTasks(sim: Sim, entity: Entity) {
  clearOrders(sim, [entity])
  stopUnit(sim, ownerOf(sim, entity), entity)
}

/** Выполняет приказ игрока player сразу, а не в начале тика: мир в редакторе стоит. */
export function orderNow(sim: Sim, player: number, command: Command) {
  const done = apply(sim, player, command)
  settle(sim)
  return done
}

/** Юниты и здания, середина которых в прямоугольнике в тайлах. */
export function entitiesIn(sim: GameView, left: number, top: number, right: number, bottom: number): Entity[] {
  const { world } = sim
  const found: Entity[] = []
  for (const [entity, position] of world.query(Position)) {
    if (world.has(entity, Ghost)) continue
    const building = world.get(entity, Building)
    if (!building && !world.has(entity, Unit)) continue
    const x = building ? position.x + BUILDINGS[building.type].width / 2 : position.x
    const y = building ? position.y + BUILDINGS[building.type].height / 2 : position.y
    if (x >= left && x <= right && y >= top && y <= bottom) found.push(entity)
  }
  return found
}

/** Переносит месторождение левым верхним тайлом в (x, y) вместе с видом и остатком. Возвращает новое место или null. */
export function moveDeposit(sim: Sim, spot: DepositSpot, x: number, y: number): DepositSpot | null {
  if (spot.x === x && spot.y === y) return spot
  return moveGroup(sim, [], x - spot.x, y - spot.y, [spot])?.[0] ?? null
}
