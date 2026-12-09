import type { Entity } from '@kharos/engine/ecs'
import { canQueue, type Command } from './command'
import { isOwn, ownUnits } from '../common'
import { Builds, Orders } from '../components'
import { orderBuild } from '../base/construction'
import type { Sim } from '../state'

/** Сколько приказов может ждать в очереди юнита: дальше новые не встают. */
export const ORDERS_LIMIT = 32

/** Юниты, которым адресован приказ: units, а у стройки — builders. */
export function unitsOf(command: Command): Entity[] {
  const units = 'units' in command ? command.units : 'builders' in command ? command.builders : null
  return Array.isArray(units) ? (units as Entity[]) : []
}

/** Приказ без Shift забывает очередь. */
export function clearOrders(sim: Sim, units: Entity[], player?: number) {
  for (const entity of units) {
    // Компонент остаётся после последнего приказа. Владельца проверяем только перед очисткой.
    const list = sim.world.get(entity, Orders)?.list
    if (list?.length && (player === undefined || isOwn(sim, player, entity))) list.length = 0
  }
}

const lastGroup = new WeakMap<Sim, number>()

/** Номера уникальны внутри мира. При первом приказе учитываем очереди, приехавшие с сохранением. */
function nextGroup(sim: Sim) {
  let last = lastGroup.get(sim)
  if (last === undefined) {
    last = -1
    for (const [, orders] of sim.world.query(Orders)) for (const { group } of orders.list) last = Math.max(last, group)
  }
  const group = Math.max(last + 1, sim.time.tick * 1024)
  lastGroup.set(sim, group)
  return group
}

/**
 * Ставит приказ своим юнитам в конец очереди. Стройку закладывает сразу — место и кредиты заняты, — а строителям
 * в очередь идёт помощь на ней: так строитель получает список построек.
 */
export function queueOrder(sim: Sim, player: number, command: Command) {
  if (!canQueue(command)) return false
  // Назначение из меню грузовика принимает только свои цели. При исполнении владелец проверится ещё раз.
  if (command.type === 'haul' && !isOwn(sim, player, command.mine as Entity)) return false
  if (command.type === 'supply' && !isOwn(sim, player, command.target as Entity)) return false
  const { world } = sim
  const full = (entity: Entity) => (world.get(entity, Orders)?.list.length ?? 0) >= ORDERS_LIMIT
  const recipients = unitsOf(command)
  const units = ownUnits(sim, player, recipients).filter(entity => !full(entity))
  // Стройку закладывать некому: очереди всех строителей полны.
  if (command.type === 'build' && !units.length && recipients.length) return false
  if (command.type === 'build') {
    const site = orderBuild(sim, player, command.building, command.x, command.y, [])
    if (site === undefined) return false
    command = { type: 'assist', units, site }
  }
  if (!units.length) return command.type === 'assist'
  const group = nextGroup(sim)
  // Кому приказ, решает номер группы: юнитов followOrders собирает сам. Список юнитов в каждом приказе каждого юнита
  // раздувал бы мир квадратом от их числа.
  const queued = { ...command, units: [], queue: false }
  for (const entity of units) {
    if (!world.has(entity, Orders)) world.add(entity, Orders())
    world.get(entity, Orders)!.list.push({ group, command: { ...queued } })
  }
  return true
}

/** Строитель на работе, которую дал ему игрок, или с приказами в очереди: новую стройку из меню он берёт в очередь. */
export function isBusyBuilder(sim: Sim, entity: Entity) {
  return !!sim.world.get(entity, Builds)?.ordered || !!sim.world.get(entity, Orders)?.list.length
}
