import { rewards } from '../data/rewards'
import { findPlayer } from '../common'
import { Player } from '../components'
import type { GameView, Sim } from '../state'

/**
 * С какой суммой игрок появляется в мире: хватает на двух строителей — их в стартовом наборе нет — и первый набор
 * (электростанция, генератор материи, шахта, грузовик).
 */
export const STARTING_CREDITS = 1500

/** Сколько кредитов у игрока. У неизвестного игрока — ноль. */
export function creditsOf(sim: GameView, player: number) {
  return findPlayer(sim.world, player)?.account.credits ?? 0
}

/** Начисляет кредиты. Игрок, которого ещё нет в мире, при этом появляется. */
export function addCredits(sim: Sim, player: number, amount: number) {
  const found = findPlayer(sim.world, player)
  if (!found) sim.world.spawn(Player({ id: player, credits: amount }))
  else sim.world.set(found.entity, Player, { credits: found.account.credits + amount })
}

/**
 * Награды — данные base (packages/sim/src/data/rewards.ts): кредиты за то, что игрок сделал впервые. Каждая
 * выдаётся игроку один раз за всю игру, поэтому повторять действие ради денег бессмысленно. Ключи зданий совпадают с
 * их видами.
 */
export const REWARDS = Object.fromEntries(Object.entries(rewards).map(([key, { credits }]) => [key, credits])) as Record<keyof typeof rewards, number>

export type Reward = keyof typeof REWARDS

/** Награды, которые игрок уже получил, по порядку. */
export function rewardsOf(sim: GameView, player: number): readonly string[] {
  return findPlayer(sim.world, player)?.account.rewards ?? []
}

/** Выдаёт игроку награду, если он её ещё не получал. key — что случилось; событий без награды большинство. */
export function reward(sim: Sim, player: number, key: string) {
  const found = findPlayer(sim.world, player)
  if (!found || !Object.hasOwn(REWARDS, key)) return
  const { credits, rewards } = found.account
  if (rewards.includes(key)) return
  sim.world.set(found.entity, Player, { credits: credits + REWARDS[key as Reward], rewards: [...rewards, key] })
}

/** Списывает кредиты, если их хватает. Возвращает, удалось ли. */
export function pay(sim: Sim, player: number, amount: number) {
  const found = findPlayer(sim.world, player)
  if (!found) return false
  const { credits } = found.account
  if (credits < amount) return false
  sim.world.set(found.entity, Player, { credits: credits - amount })
  return true
}

/** Начисляет сумму с дробной частью: доли копятся в Player.earned, на счёт попадают целые кредиты, как у дохода. */
export function earn(sim: Sim, player: number, amount: number) {
  const found = findPlayer(sim.world, player)
  if (!found || amount <= 0) return
  const { credits, earned } = found.account
  const total = earned + amount
  const whole = Math.floor(total)
  sim.world.set(found.entity, Player, { credits: credits + whole, earned: total - whole })
}

/**
 * Списывает сумму с дробной частью, если денег хватает: доли идут из заработанного, но ещё не дошедшего
 * до целого кредита (Player.earned), а когда его не хватает — разменивается целый кредит со счёта.
 */
export function spend(sim: Sim, player: number, amount: number) {
  const found = findPlayer(sim.world, player)
  if (!found) return false
  const { credits, earned } = found.account
  const left = earned - amount
  const whole = left < 0 ? Math.ceil(-left) : 0
  if (credits < whole) return false
  sim.world.set(found.entity, Player, { credits: credits - whole, earned: left + whole })
  return true
}
