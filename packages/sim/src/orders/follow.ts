import type { Entity } from '@kharos/engine/ecs'
import { servicing } from '../units/unitTypes'
import { apply } from './apply'
import { recipientFilter } from './recipients'
import type { QueuedOrder } from './command'
import { NONE } from '../common'
import { Airlift, Boarding, Passenger, Armed, Builds, Converting, Hauler, Orders, Owner, Path, Tactics } from '../components'
import type { Sim } from '../state'
import { turretsOf } from '../combat/turrets'

/**
 * Занят делом, у которого нет конца: грузовик на маршруте, при шахте или зданиях, боец в патруле. Ждать, пока оно
 * кончится, нечего — приказ из очереди его прерывает, как прервал бы приказ без Shift.
 */
function endless(sim: Sim, entity: Entity) {
  const { world } = sim
  const hauler = world.get(entity, Hauler)
  if (hauler && (hauler.mine !== NONE || hauler.route.length || hauler.serve.length)) return true
  return !!world.get(entity, Tactics)?.patrol.length
}

/** Нечем занят: не едет, не строит, не гонится за целью по приказу и не работает по приказу игрока. Дело без конца — не в счёт. */
function idle(sim: Sim, entity: Entity) {
  const { world } = sim
  if (servicing(sim, entity) || world.has(entity, Airlift) || world.has(entity, Boarding) || world.has(entity, Passenger)) return false
  if (endless(sim, entity)) return true
  if (world.has(entity, Path) || world.has(entity, Builds) || world.has(entity, Converting)) return false
  for (const gunner of [entity, ...turretsOf(sim, entity)]) {
    const armed = world.get(gunner, Armed)
    if (armed?.ordered && armed.target !== NONE) return false
  }
  // Не дошёл, куда шёл: отвлёкся на врага по дороге или возвращается после погони.
  if (world.get(entity, Tactics)?.away) return false
  // Заявки зон грузовик возит и сам, без приказа: их очередь прерывает. Разовое поручение игрока — ждёт.
  const hauler = world.get(entity, Hauler)
  if (hauler && (hauler.pickup !== NONE || hauler.salvage || hauler.supply !== NONE || hauler.order)) return false
  return true
}

interface OrderGroup {
  player: number
  command: QueuedOrder
  units: Entity[]
  ready: boolean
  accepts?: (entity: Entity) => boolean
}

/**
 * Раз в тик: освободившиеся юниты берут следующий приказ из очереди. Приказ группы ждёт, пока освободятся все её
 * юниты, у которых он следующий, — тогда они получают его вместе и встают строем, а не в одну точку. Юнит с делом
 * без конца (см. endless) группу не держит и бросает это дело, когда приказ взят.
 */
export function followOrders(sim: Sim) {
  const { world } = sim
  const groups = new Map<number, OrderGroup>()
  for (const [entity, orders, owner] of world.query(Orders, Owner)) {
    const next = orders.list[0]
    if (!next) continue
    let group = groups.get(next.group)
    if (!group) {
      group = { player: owner.player, command: next.command, units: [], ready: true, accepts: recipientFilter(sim, next.command) }
      groups.set(next.group, group)
    }
    group.units.push(entity)
    // Старые сохранения включали в группу сопровождение, которое не может выполнить приказ.
    if (group.ready && (world.has(entity, Passenger) || (!idle(sim, entity) && (!group.accepts || group.accepts(entity))))) group.ready = false
  }
  for (const { player, command, units, ready } of groups.values()) {
    if (!ready) continue
    for (const entity of units) world.get(entity, Orders)!.list.shift()
    // В старых сохранениях у отложенной атаки отсутствует признак проверки обзора.
    if (command.type === 'attack') apply(sim, player, { ...command, units, visibleOnly: command.visibleOnly ?? true }, 'queue')
    else apply(sim, player, { ...command, units }, 'queue')
  }
}
