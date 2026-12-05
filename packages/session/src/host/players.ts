import { cleanName, type PlayerInfo } from '../protocol'
import type { Sim } from '@kharos/sim'
import { startNewPlayer } from './start'

/** Номера по токенам возвращающихся игроков и ники по номеру игрока. */
export interface SavedPlayers {
  players: Record<string, number>
  names: Record<string, string>
}

/** Идентичность игрока сохраняется при выходе, открытии второй вкладки и замене мира. */
export function createPlayerDirectory(local: number | undefined, saved: SavedPlayers | undefined, defaultName: (player: number) => string, random: () => number) {
  const tokens = new Map(Object.entries(saved?.players ?? {}))
  const names = new Map(Object.entries(saved?.names ?? {}).map(([id, name]) => [Number(id), name]))
  const hidden = new Set<number>()
  let nextPlayer = 1
  for (const id of tokens.values()) nextPlayer = Math.max(nextPlayer, id + 1)

  function identify(sim: Sim, id?: string, nickname?: string) {
    let player = local
    if (player === undefined) {
      player = id ? tokens.get(id) : undefined
      if (player === undefined) {
        player = startNewPlayer(sim, nextPlayer, random)
        nextPlayer = player + 1
        id = crypto.randomUUID()
        tokens.set(id, player)
      }
    } else id = undefined
    const nick = cleanName(nickname ?? '')
    if (nick || !names.has(player)) names.set(player, nick || defaultName(player))
    return { player, id }
  }

  function findPlayer(text: string | undefined, admin = true) {
    if (!text) return undefined
    const number = Number(text)
    if (Number.isInteger(number) && names.has(number)) return admin || !hidden.has(number) ? number : undefined
    const lower = text.toLowerCase()
    for (const [id, name] of names) {
      if (name.toLowerCase() === lower) return admin || !hidden.has(id) ? id : undefined
    }
  }

  function roster(viewer: number, online: ReadonlySet<number>, sheltered: ReadonlySet<number>): PlayerInfo[] {
    const list: PlayerInfo[] = []
    for (const [player, name] of names) {
      if (hidden.has(player) && player !== viewer) continue
      const info: PlayerInfo = { player, name, online: online.has(player) }
      if (sheltered.has(player)) info.safe = true
      list.push(info)
    }
    return list
  }

  return {
    names: names as ReadonlyMap<number, string>,
    identify, findPlayer, roster,
    knows: (id?: string) => local !== undefined || (!!id && tokens.has(id)),
    nameOf: (player: number) => names.get(player) ?? defaultName(player),
    isHidden: (player: number) => hidden.has(player),
    toggleHidden(player: number) {
      if (hidden.delete(player)) return false
      hidden.add(player)
      return true
    },
    save: (): SavedPlayers => ({ players: Object.fromEntries(tokens), names: Object.fromEntries(names) }),
  }
}
