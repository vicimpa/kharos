import type { Entity } from '@kharos/engine/ecs'
import { NONE, onTurn, ownUnits } from '../common'
import { Beam, Hauler, Inventory, Position, Unreachable } from '../components'
import { POCKET_TILES } from '../units/interaction'
import { amountOf, approach } from '../economy/inventory'
import { vehicleReach } from '../units/passability'
import { SEARCH_LIMIT, searchCut, searchedTiles, withSearchQuota } from '../units/path'
import { GOODS, type Good } from '../economy/resources'
import type { GameView, Sim } from '../state'

/** Подъезды ищутся отдельно после маршрутов, ручных приказов и автоматических рейсов. */
export type HaulPhase = 'mines' | 'trips' | 'routes' | 'carry' | 'drops' | 'dispatch' | 'paths'

/** Раз во сколько тиков грузовик, не дотянувшийся до луча или не нашедший, куда выгрузиться, пробует снова. */
export const HAUL_RETRY_TICKS = 20
/**
 * После скольких промахов подъезда подряд грузовик решает, что подъезда нет: первый промах бывает и от затора.
 * С отсрочкой seekDue это около 15 секунд.
 */
export const MAX_APPROACH_MISSES = 3
/** Сколько секунд здание, к которому не подъехать, не получает работы: потом диспетчер пробует снова. */
const UNREACHABLE_SECONDS = 120
const EPSILON = 1e-9

/** Не подъехать грузовикам игрока к зданию или дропу: отметка Unreachable ещё действует, см. hauling.ts. */
export const unreachable = (sim: GameView, entity: Entity) => (sim.world.get(entity, Unreachable)?.until ?? 0) > sim.time.tick

/** Заперт ли грузовик: из его тайла технике не выехать дальше кармана. */
export function walledIn(sim: Sim, truck: Entity) {
  const position = sim.world.get(truck, Position)
  return !!position && vehicleReach(sim, Math.floor(position.x), Math.floor(position.y), POCKET_TILES).size < POCKET_TILES
}

/** Грузовики из выбранных юнитов игрока. */
export const ownTrucks = (sim: Sim, player: number, units: Entity[]) =>
  ownUnits(sim, player, units).filter(entity => sim.world.has(entity, Hauler))

/** Что лежит в кузове: первый груз, которого там есть хоть сколько-то; undefined — пусто. */
export const carriedBy = (sim: Sim, truck: Entity): Good | undefined => {
  const cargo = sim.world.get(truck, Inventory)
  return cargo && GOODS.find((resource) => amountOf(cargo, resource) > EPSILON)
}

/** Бросает работу. Груз остаётся в кузове: грузовик сначала отвезёт его в хранилище или на переработку. */
export function dropJob(sim: Sim, truck: Entity) {
  const hauler = sim.world.get(truck, Hauler)!
  hauler.from = hauler.to = NONE
  hauler.amount = 0
  hauler.full = hauler.loading = hauler.waiting = false
}

/**
 * Снимает грузовик с работы, с шахты и с маршрута. Дальше он свободен: работу ему даст диспетчер зон (см. logistics/dispatch.ts),
 * а груз в кузове он сначала отвезёт в хранилище или на переработку.
 */
export function releaseHauler(sim: Sim, truck: Entity) {
  const hauler = sim.world.get(truck, Hauler)
  if (!hauler) return
  hauler.mine = NONE
  hauler.pickup = NONE
  hauler.salvage = undefined
  hauler.serve = []
  hauler.supply = NONE
  hauler.route = []
  hauler.stop = 0
  hauler.order = null
  dropJob(sim, truck)
}

/** Самая долгая отсрочка подъезда после промахов — в HAUL_RETRY_TICKS: 2^5, около полуминуты. */
const MAX_BACKOFF = 5

/**
 * Пора ли грузовику, который не дотягивается до здания, снова искать подъезд: только что получивший работу трогается
 * сразу, остальные — раз в HAUL_RETRY_TICKS, а после промахов — всё реже. Поиск подъезда к недоступному зданию может исчерпать норму тика.
 */
export function seekDue(sim: Sim, truck: Entity, hauler: { waiting: boolean; misses: number }) {
  if (!hauler.waiting) return true
  return onTurn(sim.time, truck, HAUL_RETRY_TICKS << Math.min(hauler.misses, MAX_BACKOFF))
}

/**
 * Норма на все виды грузовых рейсов вместе. Подготовка даже короткого подъезда стоит работы,
 * поэтому кроме посещённых тайлов ограничено число запусков.
 */
const SEEK_SEARCHES = 80
const seekSpent = new WeakMap<Sim, { tick: number; tiles: number; searches: number }>()

/** Подводит грузовик на длину луча. Когда закончилась норма тика, он повторит попытку в свою очередь. */
export function seekBeam(sim: Sim, truck: Entity, building: Entity, beam: Entity | undefined) {
  if (beam === undefined) return
  let spent = seekSpent.get(sim)
  if (spent?.tick !== sim.time.tick) {
    spent = { tick: sim.time.tick, tiles: 0, searches: 0 }
    seekSpent.set(sim, spent)
  }
  const left = SEARCH_LIMIT - spent.tiles
  if (left <= 0 || spent.searches >= SEEK_SEARCHES) return
  spent.searches++
  const { world } = sim
  const hauler = world.get(truck, Hauler)!
  const radius = world.get(beam, Beam)!.radius
  const before = searchedTiles()
  const found = withSearchQuota(left, () => approach(sim, truck, building, radius))
  spent.tiles += searchedTiles() - before
  // Поиск, которому достался только остаток нормы, ещё ничего не сказал о доступности здания.
  if (!found && left < SEARCH_LIMIT && searchCut()) return
  if (found) {
    hauler.misses = 0
    hauler.trapped = false
    if (world.has(building, Unreachable)) world.remove(building, Unreachable)
  } else if (++hauler.misses >= MAX_APPROACH_MISSES) {
    if (walledIn(sim, truck)) hauler.trapped = true
    else world.add(building, Unreachable({ until: sim.time.tick + Math.round(UNREACHABLE_SECONDS / sim.time.step) }))
  }
}
