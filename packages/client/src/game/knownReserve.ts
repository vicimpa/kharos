import { tileKey } from '@kharos/shared/terrain'
import type { Sim } from '@kharos/sim-ts'
import { reserveLeft, seesDeposit, type DepositSpot } from '@kharos/sim-ts/deposits'

/** Новое приветствие заменяет обзор мира. Разведданные каждого игрока живут столько же, сколько этот обзор. */
const seen = new WeakMap<Sim['vision'], Map<number, Map<number, number>>>()

/**
 * Остаток месторождения, известный игроку: пока он видит хоть тайл месторождения — настоящий, в тумане — каким
 * был, когда игрок видел его в последний раз; null — с тех пор, как вкладка открыта, не видел ни разу. Так туман
 * не выдаёт, копают ли месторождение чужие.
 */
export function knownReserve(sim: Sim, player: number, spot: Pick<DepositSpot, 'x' | 'y'>): number | null {
  let players = seen.get(sim.vision)
  let memory = players?.get(player)
  const key = tileKey(spot.x, spot.y)
  if (!seesDeposit(sim, player, spot)) return memory?.get(key) ?? null
  const left = reserveLeft(sim, spot.x, spot.y)
  if (!players) seen.set(sim.vision, (players = new Map()))
  if (!memory) players.set(player, (memory = new Map()))
  memory.set(key, left)
  return left
}
