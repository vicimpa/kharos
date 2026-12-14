import { servicing } from './unitTypes'
import type { Entity } from '@kharos/engine/ecs'
import { NONE, isOwn, onTurn } from '../common'
import { Landing, Armed, Path, Position, Tactics, Unit } from '../components'
import type { GameView, Sim } from '../state'
import { canFight, stopAttack, turretsOf, weaponOf } from '../combat/turrets'
import { inBounds } from './passability'
import { orderMove } from './destination'

/**
 * Стойка — как юнит воюет без приказа:
 * - aggressive — высматривает врага на всю дальность обзора и гонится за ним, сколько бы ни пришлось; посланный
 *   идти — бьёт по дороге тех, кто может ему навредить, и идёт дальше (поход, см. startMarch);
 * - defensive — бьёт тех, до кого достаёт с места, на огонь отвечает погоней, но не дальше LEASH от места, где стоял,
 *   и потом возвращается туда;
 * - hold — с места не сходит: бьёт только тех, до кого достаёт, и под огнём тоже;
 * - passive — огонь сам не открывает и не отвечает: стреляет только по прямому приказу атаки.
 */
export type Stance = 'aggressive' | 'defensive' | 'hold' | 'passive'
export const STANCES: readonly Stance[] = ['aggressive', 'defensive', 'hold', 'passive']

/** Дальше этого от места, где стоял, юнит в обороне за врагом не гонится, в тайлах. */
export const LEASH = 8
/** Сколько точек может быть в патруле. */
const PATROL_LIMIT = 8
/** Раз во сколько тиков вставший юнит вспоминает о патруле и о месте, куда вернуться. */
const RESUME_TICKS = 10
/** Ближе скольких тайлов к своему месту юнит считается пришедшим: само место мог занять сосед. */
const HOME_REACH = 1.5

/** Стойка юнита: без тактики — оборона. */
export const stanceOf = (sim: GameView, entity: Entity): Stance => sim.world.get(entity, Tactics)?.stance ?? 'defensive'

/** Тактика юнита: заводит её, если её ещё не было. */
function tacticsOf(sim: Sim, entity: Entity) {
  if (!sim.world.has(entity, Tactics)) sim.world.add(entity, Tactics)
  return sim.world.get(entity, Tactics)!
}

/** Свои вооружённые юниты из списка — им и их турелям раздаются стойка и патруль. Безоружные носители — тоже. */
function fightersOf(sim: Sim, player: number, units: Entity[]) {
  return [...new Set(units)].filter((entity) => {
    if (!sim.world.has(entity, Unit) || !isOwn(sim, player, entity)) return false
    return [entity, ...turretsOf(sim, entity)].some((gunner) => sim.world.has(gunner, Armed) && weaponOf(sim, gunner) !== undefined)
  })
}

/** Ставит своим вооружённым юнитам стойку. Неизвестная стойка — ничего. */
export function setStance(sim: Sim, player: number, units: Entity[], stance: Stance) {
  if (!STANCES.includes(stance)) return false
  const fighters = fightersOf(sim, player, units)
  for (const entity of fighters) {
    const tactics = tacticsOf(sim, entity)
    // Прежние KHRS хранили у агрессивного юнита одну точку для похода и возврата. Сохраняем возможный приказ игрока.
    if (tactics.march === undefined) tactics.march = tactics.away && tactics.stance === 'aggressive' && !tactics.resupply && !tactics.patrol.length
    tactics.stance = stance
    if (stance !== 'hold' && stance !== 'passive') continue
    let cancelledChase = false
    let orderedChase = false
    for (const gunner of [entity, ...turretsOf(sim, entity)]) {
      const armed = sim.world.get(gunner, Armed)
      if (!armed) continue
      if (stance === 'hold' && armed.ordered) {
        orderedChase ||= armed.chase
        continue
      }
      cancelledChase ||= armed.chase
      armed.chase = false
      if (stance === 'passive') {
        armed.target = NONE
        armed.ordered = false
      }
    }
    const stopReturn = stance === 'hold' && (tactics.resupply || (tactics.away && !tactics.march))
    if (orderedChase || (!cancelledChase && !stopReturn)) continue
    sim.world.remove(entity, Path)
    // Если бой прервал заданный игроком марш, он всё ещё ждёт отряд у названной точки.
    if (tactics.march && tactics.away) orderMove(sim, entity, tactics.homeX, tactics.homeY)
    tactics.away = false
    tactics.march = false
    if (stance === 'hold') {
      tactics.resupply = false
      tactics.supplyTried.length = 0
    }
  }
  return fighters.length > 0
}

/**
 * Посылает своих вооружённых юнитов в патруль: каждый ходит по кругу от тайла, где стоит, через точки (x, y подряд)
 * и обратно. По пути бьёт врагов по своей стойке, а после боя продолжает обход. append — точки добавляются к уже
 * идущему патрулю; кто не патрулировал, начинает патруль от своего места.
 */
export function orderPatrol(sim: Sim, player: number, units: Entity[], points: number[], append = false) {
  const stops: number[] = []
  for (let i = 0; i + 1 < points.length && stops.length < PATROL_LIMIT * 2; i += 2) {
    if (Number.isInteger(points[i]) && Number.isInteger(points[i + 1]) && inBounds(sim, points[i], points[i + 1])) stops.push(points[i], points[i + 1])
  }
  if (!stops.length) return false
  const fighters = fightersOf(sim, player, units)
  for (const entity of fighters) {
    const { x, y } = sim.world.get(entity, Position)!
    const tactics = tacticsOf(sim, entity)
    if (append && tactics.patrol.length) {
      tactics.patrol.push(...stops.slice(0, Math.max(0, (PATROL_LIMIT + 1) * 2 - tactics.patrol.length)))
      continue
    }
    stopAttack(sim, entity)
    clearTactics(sim, entity)
    tactics.patrol = [Math.floor(x), Math.floor(y), ...stops]
    tactics.leg = 1
    orderMove(sim, entity, stops[0], stops[1])
  }
  return fighters.length > 0
}

/** Снимает патруль и возвращение на место (оно же — место назначения похода): юнит слушает приказ игрока. Стойка остаётся. */
export function clearTactics(sim: Sim, entity: Entity) {
  const tactics = sim.world.get(entity, Tactics)
  if (!tactics) return
  tactics.patrol = []
  tactics.leg = 0
  tactics.away = false
  tactics.march = false
  tactics.resupply = false
  tactics.supplyTried.length = 0
}

/**
 * Поход: свои вооружённые юниты в агрессивной стойке, посланные идти, запоминают, куда идут (у каждого — конец его
 * пути). По дороге они бьют тех, кто им опасен, и гонятся за ними, а потом идут дальше, см. fight и patrol. В других
 * стойках приказ идти — просто идти.
 */
export function startMarch(sim: Sim, units: Entity[]) {
  const { world } = sim
  // Без компонента тактики юнит в обороне. Путь нужен только для агрессивной стойки.
  if (!world.count(Tactics)) return
  for (const entity of units) {
    const tactics = world.get(entity, Tactics)
    if (tactics?.stance !== 'aggressive') continue
    const path = world.get(entity, Path)
    if (!path || !canFight(sim, entity)) continue
    Object.assign(tactics, { away: true, march: true, homeX: path.goalX, homeY: path.goalY })
  }
}

/** Юнит уходит в погоню без приказа: запоминает, откуда, чтобы вернуться. В патруле возвращаться некуда — он продолжит обход. */
export function leaveHome(sim: Sim, entity: Entity) {
  const tactics = tacticsOf(sim, entity)
  if (tactics.away || tactics.patrol.length) return
  const { x, y } = sim.world.get(entity, Position)!
  tactics.away = true
  tactics.march = false
  tactics.homeX = Math.floor(x)
  tactics.homeY = Math.floor(y)
}

/** Занят ли юнит боем: у него или у его турелей есть цель. */
function fighting(sim: Sim, entity: Entity) {
  return [entity, ...turretsOf(sim, entity)].some((gunner) => (sim.world.get(gunner, Armed)?.target ?? -1) >= 0)
}

/**
 * Раз в тик, после боя: вставшие юниты без цели продолжают патруль или возвращаются на место, откуда ушли в погоню.
 * Дошедший до точки патруля идёт к следующей.
 */
export function patrol(sim: Sim) {
  const { world, time } = sim
  const moves: { entity: Entity; x: number; y: number; leg?: boolean }[] = []
  for (const [entity, tactics, position] of world.query(Tactics, Position)) {
    // Идущего за боеприпасами ведёт снабжение: на место он вернётся, когда наполнит магазин.
    if (servicing(sim, entity) || world.has(entity, Landing) || tactics.resupply || world.has(entity, Path) || !onTurn(time, entity, RESUME_TICKS) || fighting(sim, entity)) continue
    if (tactics.patrol.length) {
      const count = tactics.patrol.length / 2
      const goalX = tactics.patrol[tactics.leg * 2]
      const goalY = tactics.patrol[tactics.leg * 2 + 1]
      // Дошёл до точки — к следующей; встал, не дойдя (после боя), — снова к ней.
      if (Math.floor(position.x) === goalX && Math.floor(position.y) === goalY) tactics.leg = (tactics.leg + 1) % count
      moves.push({ entity, x: tactics.patrol[tactics.leg * 2], y: tactics.patrol[tactics.leg * 2 + 1], leg: true })
      continue
    }
    if (tactics.away) {
      // Пришёл — или встал рядом, потому что место заняли. Не пришёл — идёт туда снова: встреченный по дороге враг
      // места назначения не отменяет.
      if (Math.hypot(position.x - tactics.homeX - 0.5, position.y - tactics.homeY - 0.5) <= HOME_REACH) tactics.away = false
      else moves.push({ entity, x: tactics.homeX, y: tactics.homeY })
    }
  }
  for (const { entity, x, y, leg } of moves) {
    orderMove(sim, entity, x, y)
    // Ближе к точке патруля не подойти (она на здании, за обрывом): точка засчитана, юнит идёт к следующей. Иначе он
    // искал бы путь к ней каждые RESUME_TICKS.
    const tactics = world.get(entity, Tactics)
    if (leg && tactics?.patrol.length && !world.has(entity, Path)) tactics.leg = (tactics.leg + 1) % (tactics.patrol.length / 2)
    // До места не добраться — остаётся где стоит.
    if (!leg && tactics && !world.has(entity, Path)) tactics.away = false
  }
}
