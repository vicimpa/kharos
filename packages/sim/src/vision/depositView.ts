import { tileKey } from '@kharos/engine/terrain'
import { DEPOSIT_KINDS, knowsDeposit, reserveLeft, seesDeposit, surveyDeposits, type DepositSpot, type DepositsSave } from '../terrain/deposits'
import type { GameView, Sim } from '../state'

/** Текущий остаток в обзоре или последнее наблюдение этого игрока. */
export function knownReserve(sim: GameView, player: number, spot: Pick<DepositSpot, 'x' | 'y'>): number | null {
  if (seesDeposit(sim, player, spot)) return reserveLeft(sim, spot.x, spot.y)
  return sim.deposits.reserves.get(player)?.get(tileKey(spot.x, spot.y)) ?? null
}

export type DepositView = Pick<DepositsSave, 'cells' | 'spots' | 'reserves'>

/** Слой для реплики. Игрок помнит залежь до повторной разведки, редактор видит текущее состояние. */
export function depositView(sim: Sim, viewer: number | 'editor'): DepositView {
  if (viewer !== 'editor') surveyDeposits(sim, viewer)
  const known: DepositSpot[] = []
  for (const spots of sim.deposits.cells.values()) {
    for (const spot of spots) if (viewer === 'editor' || knowsDeposit(sim, viewer, spot)) known.push(spot)
  }
  if (viewer !== 'editor') {
    for (const ghost of sim.deposits.ghosts) if (ghost.players.includes(viewer)) known.push(ghost)
  }
  // Перенос залежи в память тумана сохраняет её место в снимке.
  known.sort((a, b) => a.y - b.y || a.x - b.x)
  const spots: number[] = []
  const reserves: number[] = []
  for (const spot of known) {
    spots.push(spot.x, spot.y, DEPOSIT_KINDS[spot.kind].code, spot.reserve)
    if (viewer === 'editor' || seesDeposit(sim, viewer, spot)) continue
    const tile = tileKey(spot.x, spot.y)
    const left = sim.deposits.reserves.get(viewer)?.get(tile)
    if (left !== undefined) reserves.push(viewer, tile, left)
  }
  return { cells: [], spots, ...(reserves.length && { reserves }) }
}
