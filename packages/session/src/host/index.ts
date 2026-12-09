import type { Sim, SimSave } from '@kharos/sim'
import { type EditOp, applyEdit } from '@kharos/sim/editor'
import type { PlayerCommand } from '@kharos/sim/orders'
import { isDefeated, prepareStartingLand } from '@kharos/sim/players'
import { isPlayerCommand } from './command'
import { restartPlayer } from './start'
import { createPlayerDirectory, type SavedPlayers } from './players'
import type { Recipient, Send } from '../replication/map'
import { createWorldReplication, type FrameReport, type ReplicationMark, type SendBudget } from '../replication/world'
import { createBucket } from '../tokenBucket'
import { PLAYER_ARG, cleanChat, type PlayerView, type ServerMessage, type ViewBox } from '../protocol'
import { hostText } from '@kharos/i18n/messages'
import { registerChat, reply } from '../commands/chat'
import { registerAccess, type Session, type TabCaller } from '../commands/access'
import { createCommandRegistry, usage, type Caller, type HostCommand } from '../commands/registry'
import { registerAllianceCommands } from '../commands/alliance'
import { registerWorldCommands } from '../commands/world'
import { createWorldNotices } from './notices'

export type { Caller, HostCommand } from '../commands/registry'

export { NoStartingSite } from './start'

/** Раз во сколько тиков хост ищет для игроков старые следы, а не только новые. */
const SWEEP_TICKS = 5
/** Как часто, в мс, одно подключение может писать в чат. */
const CHAT_GAP = 500
/** Длиннее скольких символов сообщение клиента не читается: приказ всем своим юнитам в разы короче. */
const MESSAGE_MOST = 64 * 1024
/** Сколько сообщений в секунду подключение шлёт в среднем и сколько разом: что сверх — отбрасывается. */
const MESSAGE_RATE = 30
const MESSAGE_BURST = 120
/** Сколько отброшенных сообщений подключению прощается разом и сколько в секунду: дальше его отключают. */
const FLOOD_BURST = 300
const FLOOD_RATE = 1
/**
 * Чем хост подписывает то, что пишет сам: player — игрок без ника, с номером на месте «{number}»; server — имя, которым
 * подписаны сообщения администратора и консоли, /say. Это язык хоста: ник видят все игроки одинаково.
 */
export interface HostNames {
  player: string
  server: string
}
const DEFAULT_NAMES: HostNames = { player: 'Игрок {number}', server: '[Сервер]' }
/** Сколько КБ в секунду сервер шлёт одному подключению, если в настройках не сказано иначе, см. HostOptions.budget. */
export const DEFAULT_SEND_RATE = 256

const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)

/** Подключённый игрок с точки зрения хоста. */
export interface Peer {
  readonly player: number
  /** Сообщение от клиента как пришло из сети. Негодное молча отбрасывается. */
  receive(text: string): void
  /** Клиент отключился. Его юниты и здания остаются в мире. */
  leave(): void
}

export interface HostOptions {
  /** Для замеров. В конце очереди сообщает срок по performance.now(), число кругов, время до очереди и длительность первого круга. */
  replicationPhase?: ReplicationMark
  /** Для замеров. После отправки дельты сообщает, сколько работы пришлось на это подключение. */
  onReplicationFrame?: FrameReport
  /** Для записи повторов. Команда уже принята в очередь, её результат определится на следующем тике. */
  onCommand?(player: number, command: PlayerCommand): void
  /** Часы в миллисекундах для ограничений частоты сообщений и команд. */
  now?: () => number
  /** Источник случайных чисел для размещения игроков. */
  random?: () => number
  /** Пароль режима администратора, /admin; пустой или нет — режима нет. В локальной игре он не нужен. */
  admin?: string
  /** Куда писать, что делают администраторы: консоль сервера. */
  log?(text: string): void
  /** Подписи хоста; нет — русские. */
  names?: HostNames
  /**
   * Бюджет рассылки мира. Параметр ms задаёт срок начала дополнительных кругов от начала вызова в миллисекундах.
   * При явном ms очередь получает хотя бы 4 мс, если вызов не ограничен через queueDeadline.
   * Параметр bytes ограничивает число байт в секунду на подключение. Стенд может ограничить число кругов через rounds.
   * Обязательные изменения и первый круг выполняются при любом бюджете.
   */
  budget?: SendBudget
}

export interface Host {
  readonly sim: Sim
  /** Заменяет мир новым: все подключённые получают приветствие и новый мир, как при подключении. */
  replace(sim: Sim): void
  /** Сколько клиентов сейчас подключено. */
  readonly peers: number
  /** Размер самого большого из последних разосланных изменений мира в байтах. */
  readonly stateSize: number
  /**
   * Рассылка последнего тика: waited — сколько тиков ждала сверки самая залежавшаяся из сверенных сущностей (1 — никто
   * не ждал). Из очереди выполнено checked сверок, отложено deferred. В кадры вошло motions записей движения.
   */
  readonly sending: { readonly waited: number; readonly deferred: number; readonly checked: number; readonly motions: number }
  /**
   * Подключает клиента. send отправляет ему сообщение: текст или двоичный кадр изменений мира, см. codec.ts. id — то, по чему хост узнаёт вернувшегося игрока: его
   * выдаёт сам хост в приветствии; с прежним id клиент получает прежнего игрока, а не новый стартовый набор.
   * Неизвестный или пустой id — новый игрок с новым id. name — ник; пустой — «Игрок N».
   */
  join(send: Send, id?: string, name?: string, close?: () => void): Peer
  /** Выполняет команду (строку без «/» или с ним) от имени caller, см. HostCommand. */
  command(text: string, caller: Caller): void
  /** Добавляет команду: например, сохранение и остановку, которые умеет только сервер. */
  addCommand(command: HostCommand): void
  /** Пишет всем в чат от имени сервера. */
  say(text: string): void
  /**
   * Продвигает игру на seconds реального времени и рассылает мир, если прошёл хотя бы один тик. Рассылка — с бюджетом:
   * новое и пропавшее уходит каждому сразу, остальное сверяется по очереди, пока есть время и байты. Подключения
   * идут по кругу, каждому — пачка из верха его очереди (см. BATCH): у кого слать нечего, выпадает, и его доля достаётся
   * остальным. Хотя бы одну пачку за тик получает каждый. Срок queueDeadline по performance.now() ограничивает
   * дополнительные круги только в этом вызове, если после рассылки у хоста есть другая работа.
   */
  advance(seconds: number, queueDeadline?: number): number
  /** Знает ли хост игрока с этим id; незнакомому при подключении заводится новый игрок. */
  knows(id?: string): boolean
  /** Мир вместе с тем, кого хост знает: по id игроки узнаются и после перезапуска сервера. */
  save(): HostSave
  saveForFile(): HostSave<string>
}

/** Сохранение сервера: мир, id игроков и их ники. */
export interface HostSave<W extends SimSave['world'] | string = SimSave['world']> extends SavedPlayers {
  sim: SimSave<W>
}

/** Локальные вкладки делят одного игрока. Сетевой хост назначает игрока по токену. */
export function createHost(first: Sim, player?: number, saved?: Omit<HostSave, 'sim'>, options: HostOptions = {}): Host {
  const clock = options.now ?? Date.now
  const random = options.random ?? Math.random
  let sim = first
  if (player === undefined && !saved) prepareStartingLand(sim)
  // На сервере до первого подключения не в сети никто.
  if (player === undefined) sim.online = new Set()

  const peers = new Set<Session>()
  const onlinePlayers = () => new Set(Array.from(peers, peer => peer.player))
  let sinceSweep = 0

  const directory = createPlayerDirectory(player, saved, who => (options.names ?? DEFAULT_NAMES).player.replace('{number}', String(who)), random)
  const { names, nameOf, findPlayer, isHidden } = directory
  const announce = () => {
    // Кто в сети, знает только сервер: доход игрока не в сети урезан, см. Rules.offlineIncome. Локальная игра
    // (player задан) идёт, только пока открыта, и там все в сети.
    const online = onlinePlayers()
    if (player === undefined) sim.online = online
    const texts = new Map<number, string>()
    for (const { send, player: viewer } of peers) {
      let text = texts.get(viewer)
      if (text === undefined) {
        text = JSON.stringify({ type: 'players', players: directory.roster(viewer, online, worldNotices.sheltered) } satisfies ServerMessage)
        texts.set(viewer, text)
      }
      send(text)
    }
  }

  const online = (who: number) => {
    for (const peer of peers) if (peer.player === who) return true
    return false
  }
  /** Камеры в порядке первого сообщения от каждой вкладки. */
  const views = new Map<Recipient, ViewBox>()
  const replication = createWorldReplication(
    sim, peers, views, player !== undefined, options.budget, options.replicationPhase, options.onReplicationFrame,
  )
  /** Шлёт редакторам камеры игроков — всех, кроме своих. */
  const sendViews = () => {
    for (const editor of peers) {
      if (editor.mode !== 'editor') continue
      const list: PlayerView[] = []
      for (const [{ player }, box] of views) {
        if (player !== editor.player && !isHidden(player)) list.push({ player, name: nameOf(player), ...box })
      }
      const text = JSON.stringify({ type: 'views', views: list } satisfies ServerMessage)
      if (editor.viewsShown === text) continue
      editor.viewsShown = text
      editor.send(text)
    }
  }

  const { add, commandsFor, runCommand } = createCommandRegistry(player !== undefined)
  const sendCommands = ({ send, mode }: Session) => {
    const admin = mode !== 'player'
    send(JSON.stringify({ type: 'commands', commands: commandsFor(admin), admin } satisfies ServerMessage))
  }
  const serverName = (options.names ?? DEFAULT_NAMES).server
  const { broadcast, notice, serverSay, tell } = registerChat(add, directory, peers, serverName)
  let worldNotices = createWorldNotices(sim, directory, notice, tell)
  const commandContext = {
    get sim() { return sim },
    findPlayer, nameOf, names, onlinePlayers, restart,
    logger: options,
    sendExplored(who: number) {
      for (const peer of peers) if (peer.player === who) replication.sendExplored(peer)
    },
  }
  registerAllianceCommands(add, commandContext, tell)
  registerAccess(add, {
    local: player !== undefined, clock, nameOf, options, sendCommands,
    refresh: peer => resync(peer, true),
  })
  add({
    name: 'hide',
    args: [],
    admin: true,
    game: true,
    run(_args, _rest, caller) {
      const who = caller.player!
      // Для остальных — как будто вышел или зашёл.
      const hidden = directory.toggleHidden(who)
      notice(who, hostText(hidden ? 'leaves' : 'joins'))
      caller.reply(hostText(hidden ? 'hidden' : 'shown'))
      announce()
      options.log?.(`! ${nameOf(who)} ${hidden ? 'скрылся' : 'появился'}`)
    },
  })
  add({
    name: 'say',
    args: ['<text>'],
    admin: true,
    run(_args, rest, caller) {
      const text = cleanChat(rest(0))
      if (!text) return caller.reply(usage(this))
      serverSay(text)
      options.log?.(`${serverName} ${text}`)
    },
  })
  add({
    name: 'kick',
    args: [PLAYER_ARG],
    admin: true,
    run(args, _rest, caller) {
      const who = findPlayer(args.join(' '))
      if (who === undefined) return caller.reply(hostText('noPlayer', { name: args.join(' ') }))
      const out = JSON.stringify({ type: 'refused', reason: hostText('kickedYou') } satisfies ServerMessage)
      let count = 0
      for (const peer of [...peers]) {
        if (peer.player !== who) continue
        disconnect(peer, out)
        count++
      }
      if (!count) return caller.reply(hostText('notOnline', { name: nameOf(who) }))
      notice(who, hostText('kicked'))
      options.log?.(`! ${nameOf(who)} отключён`)
    },
  })
  registerWorldCommands(add, commandContext)

  /** Сначала закрываем сессию. Обратный вызов транспорта может прийти синхронно или с задержкой. */
  function disconnect(peer: Session, refusal?: string) {
    if (!peers.delete(peer)) return
    replication.leave(peer)
    views.delete(peer)
    if (refusal) {
      peer.send(refusal)
      peer.close?.()
    } else if (player === undefined && !online(peer.player) && !isHidden(peer.player)) {
      notice(peer.player, hostText('leaves'))
    }
    announce()
  }

  /** Игрок начинает заново: остатки базы исчезают, туман закрыт, новый стартовый набор в новом месте. */
  function restart(who: number) {
    if (!restartPlayer(sim, who, random)) return false
    worldNotices.restarted(who)
    if (worldNotices.protectionChanged()) announce()
    if (player === undefined && !isHidden(who)) notice(who, hostText('restarts'))
    // Вкладки игрока начинают как в новом мире: туман закрыт, камера встаёт на новый стартовый набор.
    for (const peer of peers) if (peer.player === who) resync(peer)
    return true
  }

  const resync = (peer: Session, keep = false) => {
    if (!keep) views.delete(peer)
    peer.viewsShown = undefined
    replication.snapshot(peer, undefined, keep)
  }

  return {
    get sim() {
      return sim
    },
    replace(next) {
      sim.destroy()
      sim = next
      worldNotices = createWorldNotices(next, directory, notice, tell)
      sinceSweep = 0
      views.clear()
      for (const peer of peers) peer.viewsShown = undefined
      replication.replace(next)
      announce()
    },
    get peers() {
      return peers.size
    },
    get stateSize() {
      return replication.stateSize
    },
    sending: replication.sending,
    knows: directory.knows,
    command: runCommand,
    addCommand(command) {
      add(command)
      for (const peer of peers) sendCommands(peer)
    },
    say: serverSay,
    join(send, token, name, close) {
      const { player: joined, id } = directory.identify(sim, token, name)
      const peer: Session = { send, player: joined, close, mode: 'player', adminRetryAt: 0 }
      let lastChat = -Infinity
      // О входе — только когда игрок появился: вторая вкладка того же игрока не в счёт. Локальной игре не нужно.
      if (player === undefined && !online(joined) && !isHidden(joined)) notice(joined, hostText('joins'))
      peers.add(peer)
      // У локальной игры клиент свой, и считать его сообщения незачем.
      const flood = player === undefined ? { messages: createBucket(MESSAGE_RATE, MESSAGE_BURST, clock), strikes: createBucket(FLOOD_RATE, FLOOD_BURST, clock) } : undefined
      replication.snapshot(peer, id)
      sendCommands(peer)
      worldNotices.protectionChanged()
      announce()
      return {
        player: joined,
        receive(text) {
          if (!peers.has(peer)) return
          // Администратора счёт не касается: кисть редактора шлёт правки потоком.
          if (flood && peer.mode === 'player' && (text.length > MESSAGE_MOST || !flood.messages.take())) {
            if (flood.strikes.take()) return
            options.log?.(`! ${nameOf(joined)} отключён: слишком много сообщений`)
            disconnect(peer, JSON.stringify({ type: 'refused', reason: hostText('flood') } satisfies ServerMessage))
            return
          }
          let message: unknown
          try {
            message = JSON.parse(text)
          } catch {
            return
          }
          if (typeof message !== 'object' || message === null) return
          const fields = message as Record<string, unknown>
          const { type, command, text: said } = fields
          if (type === 'chat') {
            const clean = typeof said === 'string' ? cleanChat(said) : ''
            const now = clock()
            if (!clean || now - lastChat < CHAT_GAP) return
            lastChat = now
            // Команда никому не уходит: пароль администратора не должен попасть в чат.
            if (clean.startsWith('/')) {
              const caller: TabCaller = { player: joined, admin: peer.mode !== 'player', reply: reply(send), tab: peer }
              runCommand(clean, caller)
              return
            }
            broadcast({ player: joined, name: nameOf(joined), text: clean })
            return
          }
          // Проигравший начинает заново: остатки его базы исчезают, а сам он получает новый стартовый набор.
          if (type === 'respawn') {
            if (isDefeated(sim, joined) && !restart(joined)) tell(joined, hostText('noStartingSite'))
            return
          }
          if (type === 'view') {
            const { left, top, right, bottom } = fields
            if (finite(left) && finite(top) && finite(right) && finite(bottom)) views.set(peer, { left, top, right, bottom })
            return
          }
          // Правка редактора — только от администратора в редакторе; что не удалось, он узнаёт ответом в чат.
          if (type === 'edit') {
            if (peer.mode !== 'editor') return
            const { edit } = message as { edit?: EditOp }
            if (typeof edit !== 'object' || edit === null) return
            try {
              const failed = applyEdit(sim, edit, 'game')
              if (failed) reply(send)(hostText(failed))
            } catch {
              reply(send)(hostText('editFailed'))
            }
            return
          }
          // Соединение задаёт игрока. Принадлежность юнитов, обзор и ресурсы проверит симуляция в начале тика.
          if (type === 'command' && isPlayerCommand(command)) {
            sim.send(joined, command)
            options.onCommand?.(joined, command)
          }
        },
        leave() {
          disconnect(peer)
        },
      }
    },
    save() {
      return { sim: sim.save(), ...directory.save() }
    },
    saveForFile() {
      return { sim: sim.saveForFile(), ...directory.save() }
    },
    advance(seconds, queueDeadline) {
      const began = performance.now()
      const ticks = sim.advance(seconds)
      worldNotices.reportTransfers()
      replication.advanceMap()
      if (ticks && peers.size) {
        sinceSweep += ticks
        const sweep = sinceSweep >= SWEEP_TICKS
        if (sweep) sinceSweep = 0
        if (worldNotices.protectionChanged()) announce()
        worldNotices.reportLaunches()
        sendViews()
        if (sweep && player === undefined) worldNotices.reportDefeats()
        replication.advanceEntities(ticks, began, sweep, queueDeadline)
      }
      return ticks
    },
  }
}
