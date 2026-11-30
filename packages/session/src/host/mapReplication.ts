import type { ServerData, ServerMessage } from '../protocol'
import { encodeLand } from '../codec'
import type { Sim } from '@kharos/sim'
import { fillDeposits } from '@kharos/sim/deposits'
import { depositView } from '@kharos/sim/depositView'
import { currentEdits, knownEdits, pristineLand, takeEditorTiles, takeLearned } from '@kharos/sim/landMemory'
import { knownPaving, takePaveChanges, takePaveLearned } from '@kharos/sim/paveMemory'
import { savePaving } from '@kharos/sim/paved'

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
  const depositsShown = new WeakMap<Recipient, { revision: number; sight: number; payload: string }>()
  let landRequests = new WeakMap<Recipient, symbol>()

  /**
   * Сжатая карта мира, одна на всех: изменённые тайлы в ней исходные (см. pristineLand), а что из правок знает игрок,
   * он получает следом сообщением tiles. Сжимается заново, когда карта поменялась или мир начался заново.
   */
  let landCache: { revision: number; frame: Promise<Uint8Array> } | null = null
  const landFrame = () => {
    if (landCache?.revision !== sim.land.revision) {
      landCache = { revision: sim.land.revision, frame: encodeLand(pristineLand(sim)) }
    }
    return landCache.frame
  }
  /** Шлёт подключению слой месторождений, если игрок узнал новые или слой поменялся. */
  const sendDeposits = (peer: Recipient, cache?: Map<number | 'editor', string>) => {
    const { send, player } = peer
    const editor = peer.mode === 'editor'
    const revision = sim.deposits.revision
    const sight = editor || sim.options.fog === false ? -1 : sim.vision.field(player).changed
    const before = depositsShown.get(peer)
    if (before?.revision === revision && before.sight === sight) return
    const viewer = editor ? 'editor' : player
    let text = cache?.get(viewer)
    if (text === undefined) {
      text = JSON.stringify(depositView(sim, viewer))
      cache?.set(viewer, text)
    }
    depositsShown.set(peer, { revision, sight, payload: text })
    if (before?.payload === text) return
    const tick = before ? `,"tick":${sim.time.tick}` : ''
    send(`{"type":"deposits"${tick},"deposits":${text}}`)
  }

  const sendExplored = ({ send, player }: Recipient) => send(JSON.stringify({ type: 'explored', map: sim.vision.map(player) } satisfies ServerMessage))

  function replace(next: Sim) {
    sim = next
    fillDeposits(sim)
    takeEditorTiles(sim.landMemory)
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
      const edits = editor ? currentEdits(sim) : knownEdits(sim.landMemory, player)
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
      const deposits = new Map<number | 'editor', string>()
      for (const peer of peers) sendDeposits(peer, deposits)
      const changed = takeEditorTiles(sim.landMemory)
      let edited: string | undefined
      for (const { send, player, mode } of peers) {
        if (mode === 'editor') {
          if (changed) {
            edited ??= JSON.stringify({ type: 'tiles', edits: currentEdits(sim, changed), tick } satisfies ServerMessage)
            send(edited)
          }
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
