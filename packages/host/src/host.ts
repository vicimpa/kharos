import { applyEdit, type EditOp } from '@kharos/sim-ts/editOps'
import { fromClient, isDefeated, prepareStartingLand, protectedPlayers, type Command, type Sim, type SimSave } from '@kharos/sim-ts'
import { Owner, Silo } from '@kharos/sim-ts/components'
import { restartPlayer } from './playerStart'
import { createPlayerDirectory, type SavedPlayers } from './playerDirectory'
import type { Recipient, Send } from './mapReplication'
import { createWorldReplication, type SendBudget } from './worldReplication'
import { createBucket } from './limits'
import { PLAYER_ARG, cleanChat, type ChatLine, type PlayerView, type ServerMessage, type ViewBox } from '@kharos/protocol'
import { hostText, type Text } from '@kharos/i18n/messages'
import { createCommandRegistry, usage, type Caller, type HostCommand } from './commandRegistry'
import { registerAllianceCommands } from './allianceCommands'
import { registerWorldCommands } from './worldCommands'

export type { Caller, HostCommand } from './commandRegistry'

export { NoStartingSite } from './playerStart'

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
/** Сколько мс после неверного пароля администратора подключение не может попробовать снова. */
const ADMIN_LOCK = 3000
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

/** Состояние открытой вкладки. Два подключения одного игрока имеют собственные права и камеры. */
interface Session extends Recipient {
  adminRetryAt: number
  viewsShown?: string
  close?: () => void
}
export interface HostOptions {
  /** Пароль режима администратора, /admin; пустой или нет — режима нет. В локальной игре он не нужен. */
  admin?: string
  /** Куда писать, что делают администраторы: консоль сервера. */
  log?(text: string): void
  /** Подписи хоста; нет — русские. */
  names?: HostNames
  /**
   * Бюджет рассылки мира, см. Host.advance: ms — сколько мс хост может занять за тик симуляцией и рассылкой вместе
   * (нет — TICK_SHARE тика); bytes — сколько байт в секунду уходит одному подключению (нет — без предела: локальной
   * игре канал не тесен). Что не влезло, ждёт следующих тиков. Обязательное в бюджет не смотрит.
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
   * не ждал), deferred — сколько сверок бюджет отложил на следующие тики, по всем подключениям.
   */
  readonly sending: { readonly waited: number; readonly deferred: number }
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
   * остальным. Хотя бы одну пачку за тик получает каждый.
   */
  advance(seconds: number): number
  /** Знает ли хост игрока с этим id; незнакомому при подключении заводится новый игрок. */
  knows(id?: string): boolean
  /** Мир вместе с тем, кого хост знает: по id игроки узнаются и после перезапуска сервера. */
  save(): HostSave
}

/** Сохранение сервера: мир, id игроков и их ники. */
export interface HostSave extends SavedPlayers {
  sim: SimSave
}

/** Локальные вкладки делят одного игрока. Сетевой хост назначает игрока по токену. */
export function createHost(first: Sim, player?: number, saved?: Omit<HostSave, 'sim'>, options: HostOptions = {}): Host {
  let sim = first
  if (player === undefined && !saved) prepareStartingLand(sim)
  // На сервере до первого подключения не в сети никто.
  if (player === undefined) sim.online = new Set()

  const peers = new Set<Session>()
  const onlinePlayers = () => new Set(Array.from(peers, peer => peer.player))
  let sinceSweep = 0

  const directory = createPlayerDirectory(player, saved, who => (options.names ?? DEFAULT_NAMES).player.replace('{number}', String(who)))
  const { names, nameOf, findPlayer, isHidden } = directory
  /** Кто под защитой новичка, каким это знают клиенты: поменялось — список игроков рассылается заново. */
  let sheltered = protectedPlayers(sim)
  /** Пуски, о которых уже сказали в чате: шахта и тик приказа, см. Silo.start. */
  let launches = new Set<string>()
  const announce = () => {
    // Кто в сети, знает только сервер: доход игрока не в сети урезан, см. Rules.offlineIncome. Локальная игра
    // (player задан) идёт, только пока открыта, и там все в сети.
    const online = onlinePlayers()
    if (player === undefined) sim.online = online
    const texts = new Map<number, string>()
    for (const { send, player: viewer } of peers) {
      let text = texts.get(viewer)
      if (text === undefined) {
        text = JSON.stringify({ type: 'players', players: directory.roster(viewer, online, sheltered) } satisfies ServerMessage)
        texts.set(viewer, text)
      }
      send(text)
    }
  }

  const broadcast = (lines: ChatLine[]) => {
    const out = JSON.stringify({ type: 'chat', lines } satisfies ServerMessage)
    for (const { send } of peers) send(out)
  }
  /** Сообщение сервера о игроке: «<ник> text». */
  const notice = (about: number, text: Text) => broadcast([{ player: about, name: nameOf(about), text, system: true }])
  const online = (who: number) => {
    for (const peer of peers) if (peer.player === who) return true
    return false
  }
  /** Камеры в порядке первого сообщения от каждой вкладки. */
  const views = new Map<Recipient, ViewBox>()
  const replication = createWorldReplication(sim, peers, views, options.budget)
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

  const reply = (send: Send) => (text: Text) => send(JSON.stringify({ type: 'chat', lines: [{ player: 0, name: '', text, system: true }] } satisfies ServerMessage))
  const { add, commandsFor, runCommand } = createCommandRegistry(player !== undefined)
  const sendCommands = ({ send, mode }: Session) => {
    const admin = mode !== 'player'
    send(JSON.stringify({ type: 'commands', commands: commandsFor(admin), admin } satisfies ServerMessage))
  }
  const serverName = (options.names ?? DEFAULT_NAMES).server
  const serverSay = (text: string) => broadcast([{ player: 0, name: serverName, text, system: true }])
  /** Подключение по его reply: команде из игры нужно знать, кто её прислал. */
  const callers = new WeakMap<Caller, Session>()

  add({
    name: 'list',
    args: [],
    run(_args, _rest, caller) {
      const present = [...onlinePlayers()]
      const here = present.filter((who) => !isHidden(who)).map(nameOf)
      caller.reply(here.length ? hostText('list', { count: here.length, names: here.join(', ') }) : hostText('listEmpty'))
      // Скрытых видит только администратор.
      const unseen = present.filter(isHidden).map(nameOf)
      if (caller.admin && unseen.length) caller.reply(hostText('listHidden', { names: unseen.join(', ') }))
    },
  })
  add({
    name: 'me',
    args: ['<action>'],
    game: true,
    run(_args, rest, caller) {
      const text = rest(0)
      if (text) broadcast([{ player: caller.player!, name: `* ${nameOf(caller.player!)}`, text, system: true }])
    },
  })
  add({
    name: 'msg',
    args: [PLAYER_ARG, '<text>'],
    game: true,
    run(args, rest, caller) {
      const to = findPlayer(args[0], caller.admin)
      const text = rest(1)
      if (to === undefined) return caller.reply(hostText('noPlayer', { name: args[0] ?? '' }))
      if (!text) return caller.reply(usage(this))
      const out = JSON.stringify({ type: 'chat', lines: [{ player: caller.player!, name: nameOf(caller.player!), text, whisper: nameOf(to) }] } satisfies ServerMessage)
      for (const peer of peers) if (peer.player === to || peer.player === caller.player) peer.send(out)
      if (!online(to)) caller.reply(hostText('notOnline', { name: nameOf(to) }))
    },
  })

  const tell = (who: number, text: Text) => {
    for (const peer of peers) if (peer.player === who) reply(peer.send)(text)
  }
  const commandContext = {
    get sim() { return sim },
    findPlayer, nameOf, names, onlinePlayers, restart,
    logger: options,
    sendExplored(who: number) {
      for (const peer of peers) if (peer.player === who) replication.sendExplored(peer)
    },
  }
  registerAllianceCommands(add, commandContext, tell)
  add({
    name: 'admin',
    args: [],
    secret: true,
    game: true,
    run(args, _rest, caller) {
      const peer = callers.get(caller)!
      // В локальной игре мир свой, и пароль не нужен.
      const local = player !== undefined
      if (!local && !options.admin) return caller.reply(hostText('noAdminMode'))
      if (peer.mode !== 'player') return caller.reply(hostText('alreadyAdmin'))
      const now = Date.now()
      if (now < peer.adminRetryAt) return caller.reply(hostText('wait'))
      if (!local && args.join(' ') !== options.admin) {
        peer.adminRetryAt = now + ADMIN_LOCK
        options.log?.(`! неверный пароль администратора от ${nameOf(caller.player!)}`)
        return caller.reply(hostText('wrongPassword'))
      }
      peer.mode = 'admin'
      sendCommands(peer)
      options.log?.(`! ${nameOf(caller.player!)} — администратор`)
      caller.reply(hostText('adminOn'))
    },
  })
  add({
    name: 'logout',
    args: [],
    admin: true,
    game: true,
    run(_args, _rest, caller) {
      const peer = callers.get(caller)!
      const editing = peer.mode === 'editor'
      peer.mode = 'player'
      if (editing) resync(peer, true)
      sendCommands(peer)
      caller.reply(hostText('adminOff'))
    },
  })
  add({
    name: 'editor',
    args: [],
    admin: true,
    game: true,
    run(_args, _rest, caller) {
      const peer = callers.get(caller)!
      const on = peer.mode !== 'editor'
      peer.mode = on ? 'editor' : 'admin'
      resync(peer, true)
      caller.reply(hostText(on ? 'editorOn' : 'editorOff'))
      options.log?.(`! ${nameOf(caller.player!)} ${on ? 'открыл' : 'закрыл'} редактор`)
    },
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
        peer.send(out)
        peer.close?.()
        count++
      }
      if (!count) return caller.reply(hostText('notOnline', { name: nameOf(who) }))
      notice(who, hostText('kicked'))
      options.log?.(`! ${nameOf(who)} отключён`)
    },
  })
  registerWorldCommands(add, commandContext)

  /** Игрок начинает заново: остатки базы исчезают, туман закрыт, новый стартовый набор в новом месте. */
  function restart(who: number) {
    if (!restartPlayer(sim, who)) return false
    defeated.delete(who)
    if (player === undefined && !isHidden(who)) notice(who, hostText('restarts'))
    // Вкладки игрока начинают как в новом мире: туман закрыт, камера встаёт на новый стартовый набор.
    for (const peer of peers) if (peer.player === who) resync(peer)
    return true
  }

  /** Кто уже побеждён: о поражении сообщается один раз, когда оно случилось. */
  const defeated = new Set([...names.keys()].filter((who) => isDefeated(sim, who)))

  const resync = (peer: Session, keep = false) => {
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
      launches.clear()
      sheltered = protectedPlayers(sim)
      sinceSweep = 0
      defeated.clear()
      for (const who of names.keys()) if (isDefeated(sim, who)) defeated.add(who)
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
      let flood = player === undefined ? { messages: createBucket(MESSAGE_RATE, MESSAGE_BURST), strikes: createBucket(FLOOD_RATE, FLOOD_BURST) } : undefined
      replication.snapshot(peer, id)
      sendCommands(peer)
      announce()
      return {
        player: joined,
        receive(text) {
          if (!peers.has(peer)) return
          // Администратора счёт не касается: кисть редактора шлёт правки потоком.
          if (flood && peer.mode === 'player' && (text.length > MESSAGE_MOST || !flood.messages.take())) {
            if (flood.strikes.take()) return
            flood = undefined
            options.log?.(`! ${nameOf(joined)} отключён: слишком много сообщений`)
            send(JSON.stringify({ type: 'refused', reason: hostText('flood') } satisfies ServerMessage))
            peer.close?.()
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
            const now = Date.now()
            if (!clean || now - lastChat < CHAT_GAP) return
            lastChat = now
            // Команда никому не уходит: пароль администратора не должен попасть в чат.
            if (clean.startsWith('/')) {
              const caller: Caller = { player: joined, admin: peer.mode !== 'player', reply: reply(send) }
              callers.set(caller, peer)
              runCommand(clean, caller)
              return
            }
            const line: ChatLine = { player: joined, name: nameOf(joined), text: clean }
            broadcast([line])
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
          if (type !== 'command' || typeof command !== 'object' || command === null) return
          // Цель по номеру сущности клиент не называет: приказ идёт точкой, а цель по ней выбирает симуляция.
          if (!fromClient(command as Command)) return
          // Что внутри команды, проверит сама симуляция: она не доверяет и локальному клиенту.
          sim.send(joined, command as Command)
        },
        leave() {
          if (!peers.delete(peer)) return
          replication.leave(peer)
          views.delete(peer)
          if (player === undefined && !online(joined) && !isHidden(joined)) notice(joined, hostText('leaves'))
          announce()
        },
      }
    },
    save() {
      return { sim: sim.save(), ...directory.save() }
    },
    advance(seconds) {
      const began = performance.now()
      const ticks = sim.advance(seconds)
      for (const event of sim.events) {
        if (event.type === 'gift') {
          tell(event.player, hostText('giftSent', { name: nameOf(event.to), units: event.units }))
          tell(event.to, hostText('giftGot', { name: nameOf(event.player), units: event.units }))
        } else if (event.type === 'ferryDeparted') {
          tell(event.player, hostText('ferrySent', { name: nameOf(event.to) }))
          tell(event.to, hostText('ferryComing', { name: nameOf(event.player) }))
        } else if (event.type === 'ferryArrived') {
          tell(event.player, hostText('ferryArrived', { name: nameOf(event.to) }))
          tell(event.to, hostText('ferryGot', { name: nameOf(event.player) }))
        }
      }
      replication.advanceMap()
      if (ticks && peers.size) {
        sinceSweep += ticks
        const sweep = sinceSweep >= SWEEP_TICKS
        if (sweep) sinceSweep = 0
        // Защита новичка началась или кончилась — список игроков всем заново.
        const safe = protectedPlayers(sim)
        if (safe.size !== sheltered.size || [...safe].some((who) => !sheltered.has(who))) {
          sheltered = safe
          announce()
        }
        // Ядерный пуск — сообщение всем, раз на пуск: кто готовит, без места и цели (§9 п. 4 design.md).
        const launching = new Set<string>()
        for (const [entity, silo, owner] of sim.world.query(Silo, Owner)) {
          if (silo.start < 0) continue
          const key = `${entity}:${silo.start}`
          launching.add(key)
          if (!launches.has(key) && !isHidden(owner.player)) notice(owner.player, hostText('nukeLaunch'))
        }
        launches = launching
        // Поражение — сообщение всем, один раз. Локальной игре не нужно: там игрок один.
        sendViews()
        if (sweep && player === undefined) {
          for (const who of names.keys()) {
            if (defeated.has(who) || !isDefeated(sim, who)) continue
            defeated.add(who)
            if (!isHidden(who)) notice(who, hostText('defeated'))
          }
        }
        replication.advanceEntities(ticks, began, sweep)
      }
      return ticks
    },
  }
}
