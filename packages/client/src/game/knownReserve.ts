import { tileKey } from '@kharos/shared/terrain'
import type { Sim } from '@kharos/sim-ts'
import { reserveLeft, seesDeposit, type DepositSpot } from '@kharos/sim-ts/deposits'

/** Текущий остаток в обзоре или сохранённое хостом последнее наблюдение этого игрока. */
export function knownReserve(sim: Sim, player: number, spot: Pick<DepositSpot, 'x' | 'y'>): number | null {
  if (seesDeposit(sim, player, spot)) return reserveLeft(sim, spot.x, spot.y)
  return sim.deposits.reserves.get(player)?.get(tileKey(spot.x, spot.y)) ?? null
}
