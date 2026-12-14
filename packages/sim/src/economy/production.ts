import type { Entity, Time } from '@kharos/engine/ecs'
import { tileKey } from '@kharos/engine/terrain'
import { buildingSpec, missingBuildings, type BuildingType } from '../base/buildings'
import { isOwn, ownerOf } from '../common'
import { Building, Converting, Doomed, Inventory, Off, Owner, Passenger, Position, Producer, Site, Unit } from '../components'
import { addCredits, pay, reward } from './credits'
import { powerSupply } from './income'
import { unloadCargo } from '../logistics/drops'
import { take } from './inventory'
import { MAX_UNIT_RADIUS } from '../units/unitTypes'
import { missingFor } from '../logistics/requests'
import { hasResearch, type Topic } from './topics'
import { entriesOf } from './resources'
import type { GameView, Sim } from '../state'
import { UNITS, flies, onFoot, unitSpec, type UnitType } from '../units/unitTypes'
import { canStand } from '../units/passability'
import { orderGroupMove } from '../units/destination'
import { spawnUnit } from '../units/spawn'

const NOTHING: UnitType[] = []

/**
 * Кого сейчас производит эта сущность: готовое здание — тех, кто записан в его виде (пехоту — казармы, технику —
 * машинный завод, летающих — космопорт). Здание под разбором не производит. MCV — свёрнутая база — не производит
 * никого: очередь главного здания едет в нём и стоит до разворота (isPacked).
 */
export function producibleBy(sim: GameView, entity: Entity): readonly UnitType[] {
  const { world } = sim
  if (!world.has(entity, Producer) || world.has(entity, Site)) return NOTHING
  const type = world.get(entity, Building)?.type
  const options = (type && buildingSpec(type).produces) || NOTHING
  return sim.rules.unitAmmo ? options : options.filter(unit => !unitSpec(unit).fieldService)
}

/** Свёрнутая ли это база: машина с очередью главного здания. Очередь у неё стоит, отменить заказ можно. */
export const isPacked = (sim: GameView, entity: Entity) => sim.world.has(entity, Unit) && sim.world.has(entity, Producer)
/** Каких зданий из требований юнита у игрока нет готовыми: пусто — заказывать можно. */
export const missingRequirements = (sim: GameView, player: number, unit: UnitType): BuildingType[] =>
  missingBuildings(sim, player, unitSpec(unit).requires)

/** Тема, которую игроку надо исследовать, чтобы заказать юнит; undefined — исследовать нечего или уже открыто. */
export function missingResearch(sim: GameView, player: number, unit: UnitType): Topic | undefined {
  const topic = unitSpec(unit).research
  return hasResearch(sim, player, topic) ? undefined : topic
}

/** Сколько заказов помещается в очередь. */
export const QUEUE_LIMIT = 5

/** Сколько места в лимите армии занято у игрока: его юниты и заказы во всех его очередях, см. Rules.armyLimit. */
export function armyOf(sim: GameView, player: number) {
  let used = 0
  for (const [, passenger, owner] of sim.world.query(Passenger, Owner)) if (owner.player === player) used += UNITS[passenger.unit.type].supply
  for (const [, unit, owner] of sim.world.query(Unit, Owner)) if (owner.player === player) used += UNITS[unit.type].supply
  for (const [, producer, owner] of sim.world.query(Producer, Owner)) {
    if (owner.player === player) for (const unit of producer.queue) used += UNITS[unit].supply
  }
  return used
}

/** Не влезет ли юнит в лимит армии игрока. */
export function overLimit(sim: GameView, player: number, unit: UnitType, used?: number) {
  const { armyLimit } = sim.rules
  return armyLimit > 0 && (used ?? armyOf(sim, player)) + UNITS[unit].supply > armyLimit
}

/** Сколько тиков строится юнит. */
export const buildTicks = (unit: UnitType, step: number) => Math.round(UNITS[unit].buildTime / step)

/**
 * Заказывает юнит, если он влезает в лимит армии (overLimit). Кредиты списываются сразу; материалы (UnitSpec.materials) производитель заказывает у своей
 * зоны, когда заказ дойдёт до начала очереди, и тратит их в начале работы. Возвращает, принят ли заказ.
 */
export function orderUnit(sim: Sim, player: number, entity: Entity, unit: UnitType) {
  const producer = sim.world.get(entity, Producer)
  if (!producer || !isOwn(sim, player, entity)) return false
  if (!producibleBy(sim, entity).includes(unit) || producer.queue.length >= QUEUE_LIMIT) return false
  if (missingRequirements(sim, player, unit).length || missingResearch(sim, player, unit)) return false
  if (overLimit(sim, player, unit) || !pay(sim, player, UNITS[unit].cost)) return false
  producer.queue.push(unit)
  return true
}

/** Отменяет последний заказ в очереди и возвращает за него кредиты. */
export function cancelUnit(sim: Sim, player: number, entity: Entity) {
  const producer = sim.world.get(entity, Producer)
  if (!producer || !isOwn(sim, player, entity)) return false
  const started = producer.queue.length === 1 && producer.progress > 0
  const unit = producer.queue.pop()
  if (!unit) return false
  if (!producer.queue.length) producer.progress = 0
  addCredits(sim, player, UNITS[unit].cost)
  // Начатый заказ уже забрал материалы: они возвращаются на склад производителя.
  if (started) {
    unloadCargo(sim, entity, producer.paid ?? unitSpec(unit).materials ?? {})
    producer.paid = undefined
  }
  return true
}

/**
 * Возвращает всю очередь разобранного здания, как отмена каждого заказа: цену — кредитами, материалы начатого — на его
 * склад (оттуда они падают на землю вместе с остальным грузом). Очередь пустеет.
 */
export function refundQueue(sim: Sim, player: number, entity: Entity) {
  const producer = sim.world.get(entity, Producer)
  if (!producer?.queue.length) return
  if (producer.progress > 0) unloadCargo(sim, entity, producer.paid ?? unitSpec(producer.queue[0]).materials ?? {})
  producer.paid = undefined
  for (const unit of producer.queue) addCredits(sim, player, UNITS[unit].cost)
  producer.queue.length = 0
  producer.progress = 0
}

interface Exit {
  x: number
  y: number
  radius: number
  air: boolean
  blocked: boolean
}

/** Тайлы выхода хранятся в ячейках 4×4. Проверяем только ячейки, которых может достать юнит. */
const EXIT_CELL = 4

/** Готовые заказы выпускаются в порядке очередей ECS. Каждый вышедший занимает место в этом же тике. */
function releaseUnits(sim: Sim, ready: Entity[]) {
  const { world } = sim
  const cells = new Map<number, Exit[]>()
  let open = 0
  const exits = ready.map(entity => {
    const { x, y } = world.get(entity, Position)!
    const { width, height } = buildingSpec(world.get(entity, Building)!.type)
    const type = world.get(entity, Producer)!.queue[0]
    const radius = UNITS[type].radius
    const air = flies(type)
    const foot = onFoot(type)
    const candidates: Exit[] = []
    const add = (x: number, y: number) => {
      if (!canStand(sim, air, x, y, foot)) return
      const tile = { x, y, radius, air, blocked: false }
      candidates.push(tile)
      open++
      const key = tileKey(Math.floor(x / EXIT_CELL), Math.floor(y / EXIT_CELL))
      const cell = cells.get(key)
      if (cell) cell.push(tile)
      else cells.set(key, [tile])
    }
    for (let dx = 0; dx < width; dx++) {
      add(x + dx, y - 1)
      add(x + dx, y + height)
    }
    for (let dy = 0; dy < height; dy++) {
      add(x - 1, y + dy)
      add(x + width, y + dy)
    }
    return { entity, candidates }
  })
  if (!open) return

  const occupy = (x: number, y: number, type: UnitType) => {
    const radius = UNITS[type].radius
    const air = flies(type)
    const reach = radius + MAX_UNIT_RADIUS
    const left = Math.floor((x - reach) / EXIT_CELL)
    const right = Math.floor((x + reach) / EXIT_CELL)
    const bottom = Math.floor((y + reach) / EXIT_CELL)
    for (let cy = Math.floor((y - reach) / EXIT_CELL); cy <= bottom; cy++) {
      for (let cx = left; cx <= right; cx++) {
        const candidates = cells.get(tileKey(cx, cy))
        if (!candidates) continue
        for (const tile of candidates) {
          if (tile.blocked || tile.air !== air) continue
          const dx = tile.x + 0.5 - x
          const dy = tile.y + 0.5 - y
          const clearance = radius + tile.radius
          if (dx * dx + dy * dy < clearance * clearance) {
            tile.blocked = true
            open--
          }
        }
      }
    }
  }
  // Идущие тоже занимают место. Воздушный и наземный слои независимы.
  for (const [, position, unit] of world.query(Position, Unit)) {
    occupy(position.x, position.y, unit.type)
    if (!open) return
  }
  for (const { entity, candidates } of exits) {
    const tile = candidates.find(exit => !exit.blocked)
    if (!tile) continue
    const producer = world.get(entity, Producer)!
    const type = producer.queue.shift()!
    const player = ownerOf(sim, entity)
    const unit = spawnUnit(sim, type, player, tile.x, tile.y)
    occupy(tile.x + 0.5, tile.y + 0.5, type)
    if (producer.rally.length) orderGroupMove(sim, [unit], producer.rally[0], producer.rally[1])
    reward(sim, player, 'unit')
    producer.progress = 0
    producer.paid = undefined
  }
}

/** Раз в тик: продвигает производство и выпускает готовых юнитов рядом с производителем. */
export function produceUnits(sim: Sim, time: Time) {
  const { world } = sim
  const ready: Entity[] = []
  // Считается недёшево, поэтому только когда производит здание-потребитель, и один раз за тик.
  let supply: ReadonlyMap<Entity, number> | undefined
  /** Скорость производства: потребителю энергии при её нехватке — доля, вне зоны строительства — ноль. */
  const speedOf = (entity: Entity) => {
    const type = world.get(entity, Building)?.type
    if (!type || (buildingSpec(type).power ?? 0) >= 0) return 1
    return (supply ??= powerSupply(sim)).get(entity) ?? 0
  }
  world.batch([Producer], (entity, producer) => {
    // Пока здание сворачивается, разбирается, свёрнуто в MCV или машина разворачивается, производство стоит.
    if (!producer.queue.length || world.has(entity, Converting) || world.has(entity, Site) || isPacked(sim, entity)) return
    if (world.has(entity, Doomed) || world.has(entity, Off)) return
    const needed = buildTicks(producer.queue[0], time.step)
    if (producer.progress <= 0) {
      // Заказ начинается, когда его материалы на месте, и сразу их тратит.
      if (Object.keys(missingFor(sim, entity)).length) return
      producer.paid = unitSpec(producer.queue[0]).materials
      const materials = entriesOf(producer.paid ?? {})
      const inventory = world.get(entity, Inventory)
      if (inventory) for (const [resource, amount] of materials) take(inventory, resource, amount)
      // Материалы потрачены — заказ начат, даже если энергии сейчас нет.
      if (materials.length) producer.progress = 1e-9
    }
    if (producer.progress < needed) producer.progress += speedOf(entity)
    if (producer.progress >= needed) ready.push(entity)
  })

  // Юниты создаются после обхода: во время него состав мира менять нельзя.
  if (ready.length) releaseUnits(sim, ready)
}
