import type { ServerData, ServerMessage } from '@kharos/protocol'
import { LAND } from '@kharos/protocol/codec'
import { deflate } from '@kharos/protocol/save'
import { tileBytes, tileKey } from '@kharos/shared/terrain'
import type { Sim } from '@kharos/sim-ts'
import { DEPOSIT_TYPES, fillDeposits, knowsDeposit, seesDeposit, surveyDeposits, type DepositSpot } from '@kharos/sim-ts/deposits'
import { knownEdits, pristineLand, takeLearned } from '@kharos/sim-ts/landMemory'
import { knownPaving, takePaveChanges, takePaveLearned } from '@kharos/sim-ts/paveMemory'
import { savePaving } from '@kharos/sim-ts/paved'

/** Канал одного подключения к хосту. */
export type Send = (data: ServerData) => void

/** Одно подключение игрока. Режим редактора открывает ему весь мир. */
export interface Recipient {
  readonly send: Send
  readonly player: number
  mode: 'player' | 'admin' | 'editor'
}

/** Исходная карта, изменения её слоёв и разведанные сведения для каждого подключения. */
export function createMapReplication(sim: Sim) {
  /** Ревизии, разосланные при последнем обновлении слоёв. */
  let landShown: number
  const depositsShown = new WeakMap<Recipient, { revision: number; sight: number; payload: string }>()
  let landRequests = new WeakMap<Recipient, symbol>()

  /**
   * Сжатая карта мира, одна на всех: изменённые тайлы в ней исходные (см. pristineLand), а что из правок знает игрок,
   * он получает следом сообщением tiles. Сжимается заново, когда карта поменялась или мир начался заново.
   */
  let landCache: { revision: number; frame: Promise<Uint8Array> } | null = null
  const landFrame = () => {
    if (landCache?.revision !== sim.land.revision) {
      const frame = deflate(pristineLand(sim)).then((packed) => {
        const bytes = new Uint8Array(packed.length + 1)
        bytes[0] = LAND
        bytes.set(packed, 1)
        return bytes
      })
      landCache = { revision: sim.land.revision, frame }
    }
    return landCache.frame
  }
  /** Игрок получает разведанные месторождения и последние сведения о тех, что скрыты туманом. */
  const depositsMessage = (player: number, editor: boolean) => {
    if (!editor) surveyDeposits(sim, player)
    const known: number[] = []
    const reserves: number[] = []
    const spotsForPlayer: DepositSpot[] = []
    for (const spots of sim.deposits.cells.values()) {
      for (const spot of spots) if (editor || knowsDeposit(sim, player, spot)) spotsForPlayer.push(spot)
    }
    if (!editor) for (const ghost of sim.deposits.ghosts) if (ghost.players.includes(player)) spotsForPlayer.push(ghost)
    // Удаление в тумане переносит запись в ghosts. Порядок на проводе зависит только от известных координат.
    spotsForPlayer.sort((a, b) => a.y - b.y || a.x - b.x)
    for (const spot of spotsForPlayer) {
      known.push(spot.x, spot.y, DEPOSIT_TYPES.indexOf(spot.kind), spot.reserve)
      const tile = tileKey(spot.x, spot.y)
      const left = !editor && !seesDeposit(sim, player, spot) ? sim.deposits.reserves.get(player)?.get(tile) : undefined
      if (left !== undefined) reserves.push(player, tile, left)
    }
    return JSON.stringify({ cells: [], spots: known, ...(reserves.length && { reserves }) } satisfies Extract<ServerMessage, { type: 'deposits' }>['deposits'])
  }
  /** Шлёт подключению слой месторождений, если игрок узнал новые или слой поменялся. */
  const sendDeposits = (peer: Recipient, cache?: Map<number, string>) => {
    const { send, player } = peer
    const editor = peer.mode === 'editor'
    const revision = sim.deposits.revision
    const sight = editor || sim.options.fog === false ? -1 : sim.vision.field(player).changed
    const before = depositsShown.get(peer)
    if (before?.revision === revision && before.sight === sight) return
    const slot = editor ? -player : player
    let text = cache?.get(slot)
    if (text === undefined) {
      text = depositsMessage(player, editor)
      cache?.set(slot, text)
    }
    depositsShown.set(peer, { revision, sight, payload: text })
    if (before?.payload === text) return
    const tick = before ? `,"tick":${sim.time.tick}` : ''
    send(`{"type":"deposits"${tick},"deposits":${text}}`)
  }

  /** Все изменённые тайлы, какие они сейчас: редактору правки видны без тумана. */
  const currentEdits = () => {
    const edits: number[] = []
    for (const { x, y } of sim.landMemory.original.values()) edits.push(x, y, ...tileBytes(sim.land, x, y))
    return edits
  }
  const sendExplored = ({ send, player }: Recipient) => send(JSON.stringify({ type: 'explored', map: sim.vision.map(player) } satisfies ServerMessage))

  function replace(next: Sim) {
    sim = next
    fillDeposits(sim)
    landShown = sim.land.revision
    landRequests = new WeakMap()
    landCache = null
  }

  replace(sim)

  return {
    replace,
    sendExplored,
    /** Полная карта при входе и повторной синхронизации. Клиент применит известные правки после получения LAND. */
    snapshot(peer: Recipient) {
      const { send, player } = peer
      const editor = peer.mode === 'editor'
      const request = Symbol()
      landRequests.set(peer, request)
      void landFrame().then((frame) => {
        if (landRequests.get(peer) === request) send(frame)
      })
      const edits = editor ? currentEdits() : knownEdits(sim.landMemory, player)
      if (edits.length) send(JSON.stringify({ type: 'tiles', edits } satisfies ServerMessage))
      const tiles = editor ? savePaving(sim.paving) : knownPaving(sim.paveMemory, player)
      send(JSON.stringify({ type: 'paving', tiles, reset: true } satisfies ServerMessage))
      depositsShown.delete(peer)
      sendDeposits(peer)
      sendExplored(peer)
    },
    leave(peer: Recipient) {
      landRequests.delete(peer)
      depositsShown.delete(peer)
    },
    advance(peers: ReadonlySet<Recipient>) {
      const { tick } = sim.time
      // Забираем изменения один раз для каждого игрока, затем отправляем всем его вкладкам.
      const learned = new Map<number, string>()
      const paved = new Map<number, string>()
      for (const { player } of peers) {
        const edits = takeLearned(sim, player)
        if (edits.length) learned.set(player, JSON.stringify({ type: 'tiles', edits, tick } satisfies ServerMessage))
        const tiles = takePaveLearned(sim.paveMemory, player)
        if (tiles.length) paved.set(player, JSON.stringify({ type: 'paving', tiles, tick } satisfies ServerMessage))
      }
      sim.landMemory.learned.clear()
      const changes = takePaveChanges(sim)
      sim.paveMemory.learned.clear()
      let repaved: string | undefined
      const deposits = new Map<number, string>()
      for (const peer of peers) sendDeposits(peer, deposits)
      const landChanged = sim.land.revision !== landShown
      landShown = sim.land.revision
      for (const { send, player, mode } of peers) {
        if (mode === 'editor') {
          if (landChanged) send(JSON.stringify({ type: 'tiles', edits: currentEdits(), tick } satisfies ServerMessage))
          if (changes.length) {
            repaved ??= JSON.stringify({ type: 'paving', tiles: changes, tick } satisfies ServerMessage)
            send(repaved)
          }
          continue
        }
        const text = learned.get(player)
        if (text) send(text)
        const pave = paved.get(player)
        if (pave) send(pave)
      }
    },
  }
}
