import type { Entity, Time, WorldView } from '@kharos/engine/ecs'
import { Owner, Player, Unit } from './components'
import type { GameView, Sim } from './state'

/** Значение поля-ссылки на сущность, когда ссылаться не на кого. */
export const NONE = -1

/** Полный оборот в радианах. */
export const TURN = Math.PI * 2

/** Угол, приведённый к промежутку от -π до π. */
export const wrap = (angle: number) => angle - TURN * Math.round(angle / TURN)

/** Куда будет смотреть тот, кто поворачивается от facing к wanted не больше чем на maxTurn радиан. */
export function turnToward(facing: number, wanted: number, maxTurn: number) {
  const off = wrap(wanted - facing)
  return Math.abs(off) <= maxTurn ? wanted : wrap(facing + Math.sign(off) * maxTurn)
}

/** Расстояние от точки до прямоугольника в тайлах; внутри него — ноль. */
export function rectDistance(left: number, top: number, width: number, height: number, x: number, y: number) {
  return Math.hypot(Math.max(left - x, 0, x - left - width), Math.max(top - y, 0, y - top - height))
}

/** Первая запись игрока в порядке мира. Поля отслеживаемого Player действуют до следующего world.set. */
export function findPlayer(world: WorldView, player: number) {
  for (const [entity, account] of world.query(Player)) {
    if (account.id === player) return { entity, account }
  }
}

/** Чья это сущность. Ничья и та, у которой владельца нет вовсе, — игрока 0. */
export const ownerOf = (sim: GameView, entity: Entity) => sim.world.get(entity, Owner)?.player ?? 0

/** Принадлежит ли сущность игроку. */
export const isOwn = (sim: GameView, player: number, entity: Entity) => sim.world.get(entity, Owner)?.player === player

/** Свои живые юниты в порядке выбора. Повторный номер не добавляет второго получателя приказа. */
export function ownUnits(sim: Sim, player: number, selection: readonly number[]) {
  return [...new Set(selection as readonly Entity[])].filter(entity => sim.world.has(entity, Unit) && isOwn(sim, player, entity))
}

/**
 * Пришла ли очередь сущности делать то, что делается раз в ticks тиков. Очередь у каждой своя:
 * так дорогая работа не достаётся всем в один тик.
 */
export const onTurn = (time: Time, entity: Entity, ticks: number) => (time.tick + entity) % ticks === 0
