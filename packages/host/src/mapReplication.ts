import type { ServerData, ServerMessage } from '@kharos/protocol'
import { LAND } from '@kharos/protocol/codec'
import { deflate } from '@kharos/protocol/save'
import { rememberedWire } from '@kharos/protocol/wire'
import { tileBytes } from '@kharos/shared/terrain'
import { alliesOf, type Sim } from '@kharos/sim-ts'
import { DEPOSIT_TYPES, fillDeposits, knowsDeposit, saveDeposits } from '@kharos/sim-ts/deposits'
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
  let depositsSent: number
  let landShown: number
  const depositsShown = new WeakMap<Recipient, string>()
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
  /** Клетки слоя общие для всех игроков. */
  let depositsSaved: { revision: number; cells: number[] } | undefined
  /** Игрок получает разведанные месторождения и последние сведения о тех, что скрыты туманом. */
  const depositsMessage = (player: number, editor: boolean) => {
    if (depositsSaved?.revision !== sim.deposits.revision) depositsSaved = { revision: sim.deposits.revision, cells: saveDeposits(sim.deposits).cells }
    const known: number[] = []
    for (const spots of sim.deposits.cells.values()) {
      for (const spot of spots) if (editor || knowsDeposit(sim, player, spot)) known.push(spot.x, spot.y, DEPOSIT_TYPES.indexOf(spot.kind), spot.reserve)
    }
    if (!editor) for (const ghost of sim.deposits.ghosts) if (ghost.players.includes(player)) known.push(ghost.x, ghost.y, DEPOSIT_TYPES.indexOf(ghost.kind), ghost.reserve)
    return JSON.stringify({ type: 'deposits', deposits: { cells: depositsSaved.cells, spots: known } } satisfies ServerMessage)
  }
  /** Шлёт подключению слой месторождений, если игрок узнал новые или слой поменялся. */
  const sendDeposits = (peer: Recipient, cache?: Map<number, string>) => {
    const { send, player } = peer
    const editor = peer.mode === 'editor'
    const slot = editor ? -player : player
    let text = cache?.get(slot)
    if (text === undefined) {
      text = depositsMessage(player, editor)
      cache?.set(slot, text)
    }
    if (depositsShown.get(peer) === text) return
    depositsShown.set(peer, text)
    send(text)
  }

  /** Один обход разведки. Вкладки одного игрока с одинаковыми правами получают один и тот же слой. */
  const surveyDeposits = () => {
    const cache = new Map<number, string>()
    return (peer: Recipient) => sendDeposits(peer, cache)
  }

  /** Все изменённые тайлы, какие они сейчас: редактору правки видны без тумана. */
  const currentEdits = () => {
    const edits: number[] = []
    for (const { x, y } of sim.landMemory.original.values()) edits.push(x, y, ...tileBytes(sim.land, x, y))
    return edits
  }
  const sendExplored = ({ send, player }: Recipient) => send(JSON.stringify({ type: 'explored', map: sim.vision.map(player) } satisfies ServerMessage))
  /**
   * Шлёт подключению чужие здания, которые игрок помнит, см. buildMemory.ts: у клиента они встанут призраками.
   * Редактору не нужно: ему виден весь мир.
   */
  const sendRemembered = (send: Send, player: number, editor: boolean) => {
    const known = sim.buildMemory.known.get(player)
    if (!known?.size || editor) return
    const friends = alliesOf(sim, player)
    const { tick } = sim.time
    const buildings: [number, Record<string, object>][] = []
    for (const [id, { parts }] of known) buildings.push([id, rememberedWire(parts, player, friends, tick)])
    send(JSON.stringify({ type: 'remembered', buildings } satisfies ServerMessage))
  }

  function replace(next: Sim) {
    sim = next
    fillDeposits(sim)
    depositsSent = sim.deposits.revision
    landShown = sim.land.revision
    landRequests = new WeakMap()
    landCache = null
    depositsSaved = undefined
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
      sendRemembered(send, player, editor)
    },
    leave(peer: Recipient) {
      landRequests.delete(peer)
      depositsShown.delete(peer)
    },
    surveyDeposits,
    advance(peers: ReadonlySet<Recipient>) {
      // Забираем изменения один раз для каждого игрока, затем отправляем всем его вкладкам.
      const learned = new Map<number, string>()
      const paved = new Map<number, string>()
      for (const { player } of peers) {
        const edits = takeLearned(sim, player)
        if (edits.length) learned.set(player, JSON.stringify({ type: 'tiles', edits } satisfies ServerMessage))
        const tiles = takePaveLearned(sim.paveMemory, player)
        if (tiles.length) paved.set(player, JSON.stringify({ type: 'paving', tiles } satisfies ServerMessage))
      }
      sim.landMemory.learned.clear()
      const changes = takePaveChanges(sim)
      sim.paveMemory.learned.clear()
      let repaved: string | undefined
      // Месторождения поменялись — всем слой заново: он невелик, а меняется редко. Узнанные разведкой — при обходе ниже.
      if (sim.deposits.revision !== depositsSent) {
        depositsSent = sim.deposits.revision
        const survey = surveyDeposits()
        for (const peer of peers) survey(peer)
      }
      const landChanged = sim.land.revision !== landShown
      landShown = sim.land.revision
      for (const { send, player, mode } of peers) {
        if (mode === 'editor') {
          if (landChanged) send(JSON.stringify({ type: 'tiles', edits: currentEdits() } satisfies ServerMessage))
          if (changes.length) {
            repaved ??= JSON.stringify({ type: 'paving', tiles: changes } satisfies ServerMessage)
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
