import type { Entity } from '@kharos/ecs'
import { NONE, onTurn, ownUnits } from './common'
import { Beam, Hauler, Inventory, Position, Unreachable } from './components'
import { POCKET, amountOf, approach } from './inventory'
import { vehicleReach } from './units'
import { SEARCH_LIMIT, searchedTiles, withSearchQuota } from './path'
import { GOODS, type Good } from './resources'
import type { Sim } from './sim'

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
export const unreachable = (sim: Sim, entity: Entity) => (sim.world.get(entity, Unreachable)?.until ?? 0) > sim.time.tick

/** Заперт ли грузовик: из его тайла технике не выехать дальше кармана в POCKET тайлов. */
export function walledIn(sim: Sim, truck: Entity) {
  const position = sim.world.get(truck, Position)
  return !!position && vehicleReach(sim, Math.floor(position.x), Math.floor(position.y), POCKET).size < POCKET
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
 * Снимает грузовик с работы, с шахты и с маршрута. Дальше он свободен: работу ему даст диспетчер зон (см. logistics.ts),
 * а груз в кузове он сначала отвезёт в хранилище или на переработку.
 */
export function releaseHauler(sim: Sim, truck: Entity) {
  const hauler = sim.world.get(truck, Hauler)
  if (!hauler) return
  hauler.mine = NONE
  hauler.pickup = NONE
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
 * сразу, остальные — раз в HAUL_RETRY_TICKS, а после промахов — всё реже. Поиск подъезда к недоступному зданию — с десяток
 * поисков пути, и без отсрочки несколько таких грузовиков съедали весь тик сервера.
 */
export function seekDue(sim: Sim, truck: Entity, hauler: { waiting: boolean; misses: number }) {
  if (!hauler.waiting) return true
  return onTurn(sim.time, truck, HAUL_RETRY_TICKS << Math.min(hauler.misses, MAX_BACKOFF))
}

/**
 * Сколько тайлов за тик вместе осматривают поиски подъезда всех грузовиков. Отсрочка seekDue бережёт тик от частых
 * попыток, а норма — от дорогих: к зданию за стеной труб каждая попытка — с десяток поисков по сотне тысяч тайлов,
 * и на сервере грузовики такой шахты замирали мир на секунды.
 */
const SEEK_TILES = SEARCH_LIMIT

/** Сколько тайлов поиски подъезда осмотрели в этом тике: тик и счётчик поисков на его начало, см. searchedTiles. */
const seekSpent = new WeakMap<Sim, { tick: number; from: number }>()

/**
 * Подводит грузовик к зданию на длину луча; не нашёл подъезда — промах, следующая попытка позже, см. seekDue. Норма
 * тика вышла — грузовик ищет в свою следующую очередь, и это не промах. Поиск, который норма оборвала, — промах:
 * подъезд, которого не найти за целую норму, ищется реже, как недоступный. После MAX_APPROACH_MISSES промахов подряд подъезда
 * нет на деле: заперт сам грузовик — он отмечается запертым, иначе здание — недоступным для грузовиков игрока
 * (Unreachable). Так же и с подъездом, до которого путь длиннее, чем ищет поиск. Подъехал — отметки снимаются.
 */
export function seekBeam(sim: Sim, truck: Entity, building: Entity, beam: Entity | undefined) {
  if (beam === undefined) return
  let spent = seekSpent.get(sim)
  if (spent?.tick !== sim.time.tick) {
    spent = { tick: sim.time.tick, from: searchedTiles() }
    seekSpent.set(sim, spent)
  }
  const left = SEEK_TILES - (searchedTiles() - spent.from)
  if (left <= 0) return
  const { world } = sim
  const hauler = world.get(truck, Hauler)!
  const radius = world.get(beam, Beam)!.radius
  const found = withSearchQuota(left, () => approach(sim, truck, building, radius))
  if (found) {
    hauler.misses = 0
    hauler.trapped = false
    if (world.has(building, Unreachable)) world.remove(building, Unreachable)
  } else if (++hauler.misses >= MAX_APPROACH_MISSES) {
    if (walledIn(sim, truck)) hauler.trapped = true
    else world.add(building, Unreachable({ until: sim.time.tick + Math.round(UNREACHABLE_SECONDS / sim.time.step) }))
  }
}
