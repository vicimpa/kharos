import { applyEdit, type EditOp } from '@kharos/sim-ts/editOps'
import type { Entity } from '@kharos/ecs'
import { UNIT_TYPES, creditsOf, flies, fromClient, isDefeated, type UnitType, prepareStartingLand, protectedPlayers, allied, alliesOf, breakAlliance, exitAlliance, offerAlliance, type Command, type Sim, type SimSave } from '@kharos/sim-ts'
import { Attached, Building, Owner, Position, Silo, Transfer, Unit } from '@kharos/sim-ts/components'
import { restartPlayer, startNewPlayer } from './playerStart'
import type { Recipient, Send } from './mapReplication'
import { createWorldReplication, type SendBudget } from './worldReplication'
import { createBucket } from './limits'
import { cleanChat, cleanName, type ChatLine, type PlayerInfo, type PlayerView, type ServerMessage, type ViewBox } from '@kharos/protocol'
import { PLAYER_ARG, parseCommand, type CommandInfo } from '@kharos/protocol/chatCommands'
import { hostText, type Text } from '@kharos/i18n'
import { erase, putUnit, setCredits, setHealth } from '@kharos/sim-ts/editor'
import { addCredits, pay } from '@kharos/sim-ts/economy'
import { freeTilesNear } from '@kharos/sim-ts/units'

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
/** Больше скольких юнитов /spawn за раз не ставит. */
const SPAWN_MOST = 50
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

/** Кто зовёт команду: игрок из чата или консоль сервера (player нет). reply — ответ только ему. */
export interface Caller {
  player?: number
  admin: boolean
  /** Ответ: сообщение хоста ключом словаря (его читают на своём языке, см. textOf) или готовый текст. */
  reply(text: Text): void
}

/**
 * Команда хоста. admin — только администратору (консоль им считается всегда); game — только из игры, не из
 * консоли; console — только из консоли, клиенту её не видно. args — слова после команды, rest(n) — текст после n слов.
 */
export interface HostCommand extends Omit<CommandInfo, 'help'> {
  /** Что делает команда — для команд не из словаря; у своих команд хоста описание клиент берёт по имени. */
  help?: string
  admin?: boolean
  game?: boolean
  console?: boolean
  run(args: string[], rest: (skip: number) => string, caller: Caller): void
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
export interface HostSave {
  sim: SimSave
  /** Номер игрока по выданному ему id. */
  players: Record<string, number>
  /** Ники по номеру игрока. */
  names: Record<string, string>
}

/**
 * Хост — симуляция плюс подключённые игроки. Про сокеты он не знает: ему дают функцию отправки и приносят
 * пришедший текст. Поэтому один и тот же хост работает на сервере за WebSocket и в воркере локальной игры
 * за postMessage. player — все подключения играют за этого игрока, и новых стартовых наборов нет: так вкладки
 * одной локальной игры показывают один мир. Без него каждый новый token — новый игрок.
 */
export function createHost(first: Sim, player?: number, saved?: Omit<HostSave, 'sim'>, options: HostOptions = {}): Host {
  let sim = first
  if (player === undefined && !saved) prepareStartingLand(sim)
  // На сервере до первого подключения не в сети никто.
  if (player === undefined) sim.online = new Set()
  /** Подключённые: как отправить и за кого играет. */
  const peers = new Set<Session>()
  const onlinePlayers = () => new Set(Array.from(peers, peer => peer.player))
  let sinceSweep = 0

  /** Номер игрока по id, который ему выдал хост. */
  const players = new Map<string, number>(Object.entries(saved?.players ?? {}))
  let nextPlayer = Math.max(0, ...players.values()) + 1
  /** Ники игроков по номеру. */
  const names = new Map<number, string>(Object.entries(saved?.names ?? {}).map(([player, name]) => [Number(player), name]))
  /** Скрытые администраторы, /hide: для остальных их нет — ни в списке, ни в сообщениях о входе. До перезапуска. */
  const hidden = new Set<number>()
  /** Кто под защитой новичка, каким это знают клиенты: поменялось — список игроков рассылается заново. */
  let sheltered = protectedPlayers(sim)
  /** Пуски, о которых уже сказали в чате: шахта и тик приказа, см. Silo.start. */
  let launches = new Set<string>()
  /** Кто играет — глазами viewer: скрытых он не видит, кроме самого себя. */
  const roster = (online: ReadonlySet<number>, viewer: number) => {
    const list: PlayerInfo[] = [...names].filter(([who]) => !hidden.has(who) || who === viewer).map(([player, name]) => ({ player, name, online: online.has(player), ...(sheltered.has(player) && { safe: true as const }) }))
    return JSON.stringify({ type: 'players', players: list } satisfies ServerMessage)
  }
  /** Сообщает всем подключённым, кто сейчас в игре. */
  const announce = () => {
    // Кто в сети, знает только сервер: доход игрока не в сети урезан, см. Rules.offlineIncome. Локальная игра
    // (player задан) идёт, только пока открыта, и там все в сети.
    const online = onlinePlayers()
    if (player === undefined) sim.online = online
    const texts = new Map<number, string>()
    for (const { send, player: viewer } of peers) {
      let text = texts.get(viewer)
      if (text === undefined) texts.set(viewer, (text = roster(online, viewer)))
      send(text)
    }
  }
  /** Рассылает сообщения чата всем подключённым. */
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
        if (player !== editor.player && !hidden.has(player)) list.push({ player, name: nameOf(player), ...box })
      }
      const text = JSON.stringify({ type: 'views', views: list } satisfies ServerMessage)
      if (editor.viewsShown === text) continue
      editor.viewsShown = text
      editor.send(text)
    }
  }
  /** Ответ на команду только этому подключению. */
  const reply = (send: Send) => (text: Text) => send(JSON.stringify({ type: 'chat', lines: [{ player: 0, name: '', text, system: true }] } satisfies ServerMessage))
  const defaultName = (who: number) => (options.names ?? DEFAULT_NAMES).player.replace('{number}', String(who))
  const nameOf = (who: number): string => names.get(who) ?? defaultName(who)
  /** Игрок по номеру или нику без учёта регистра; не нашёлся — undefined. */
  const findPlayer = (text: string | undefined, admin = true) => {
    if (!text) return undefined
    const found = findAny(text)
    return found !== undefined && (admin || !hidden.has(found)) ? found : undefined
  }
  const findAny = (text: string) => {
    const number = Number(text)
    if (Number.isInteger(number) && names.has(number)) return number
    const lower = text.toLowerCase()
    for (const [who, name] of names) if (name.toLowerCase() === lower) return who
    return undefined
  }
  const commands = new Map<string, HostCommand>()
  /** Команды, которые видит подключение: для дополнения у клиента. */
  const commandsFor = (admin: boolean): CommandInfo[] =>
    [...commands.values()]
      .filter((command) => !command.console && (admin || !command.admin))
      // Локальной игре пароль не нужен, и клиент не спросит его.
      .map(({ name, args, help = '', secret, choices }) => ({ name, args, help, ...(choices && { choices }), ...(secret && player === undefined && { secret }) }))
  const sendCommands = ({ send, mode }: Session) => {
    const admin = mode !== 'player'
    send(JSON.stringify({ type: 'commands', commands: commandsFor(admin), admin } satisfies ServerMessage))
  }
  const serverName = (options.names ?? DEFAULT_NAMES).server
  const serverSay = (text: string) => broadcast([{ player: 0, name: serverName, text, system: true }])
  /** Подключение по его reply: команде из игры нужно знать, кто её прислал. */
  const callers = new WeakMap<Caller, Session>()
  const usage = (command: HostCommand) => hostText('usage', { command: `/${[command.name, ...command.args].join(' ')}` })
  const add = (command: HostCommand) => commands.set(command.name, command)

  add({
    name: 'help',
    args: [],
    run(_args, _rest, caller) {
      for (const command of commands.values()) {
        if (command.admin && !caller.admin) continue
        if (caller.player === undefined ? command.game : command.console) continue
        caller.reply(hostText('help', { command: `/${[command.name, ...command.args].join(' ')}`, name: command.name, help: command.help ?? '' }))
      }
    },
  })
  add({
    name: 'list',
    args: [],
    run(_args, _rest, caller) {
      const present = [...onlinePlayers()]
      const here = present.filter((who) => !hidden.has(who)).map(nameOf)
      caller.reply(here.length ? hostText('list', { count: here.length, names: here.join(', ') }) : hostText('listEmpty'))
      // Скрытых видит только администратор.
      const unseen = present.filter((who) => hidden.has(who)).map(nameOf)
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
      if (!online(to) || (hidden.has(to) && !caller.admin)) caller.reply(hostText('notOnline', { name: nameOf(to) }))
    },
  })
  /** Тем вкладкам игрока, что сейчас в игре: ответ хоста только ему. */
  const tell = (who: number, text: Text) => {
    for (const peer of peers) if (peer.player === who) reply(peer.send)(text)
  }
  add({
    name: 'ally',
    args: [PLAYER_ARG],
    game: true,
    run(args, _rest, caller) {
      const to = findPlayer(args.join(' '), caller.admin)
      if (to === undefined) return caller.reply(args.length ? hostText('noPlayer', { name: args.join(' ') }) : usage(this))
      const from = caller.player!
      const result = offerAlliance(sim, from, to)
      if (result === 'refused') return caller.reply(hostText(from === to ? 'allySelf' : 'noPlayer', { name: nameOf(to) }))
      if (result === 'fromMember') return caller.reply(hostText('allyNotHead'))
      if (result === 'toMember') return caller.reply(hostText('allyToMember', { name: nameOf(to) }))
      if (result === 'already') return caller.reply(hostText('allyAlready', { name: nameOf(to) }))
      if (result === 'pending') return caller.reply(hostText('allyPending', { name: nameOf(to) }))
      tell(from, hostText(result === 'allied' ? 'allyFormed' : 'allyOffered', { name: nameOf(to) }))
      tell(to, hostText(result === 'allied' ? 'allyFormed' : 'allyAsked', { name: nameOf(from) }))
    },
  })
  /** Союзом распоряжается глава: он исключает рядовых. Выйти можно и самому — /unally без имени. */
  add({
    name: 'unally',
    args: [PLAYER_ARG],
    game: true,
    run(args, _rest, caller) {
      const from = caller.player!
      const to = findPlayer(args.join(' '), caller.admin)
      if (args.length && to === undefined) return caller.reply(hostText('noPlayer', { name: args.join(' ') }))
      // Без имени (и по своему имени) — выйти из союза самому: рядовой выходит, глава распускает союз.
      if (to === undefined || to === from) {
        const group = alliesOf(sim, from)
        const result = exitAlliance(sim, from)
        if (result === 'nothing') return caller.reply(hostText('allyNoAlliance'))
        if (result === 'left') {
          tell(from, hostText('allyExited'))
          for (const member of group) tell(member, hostText('allyLeftBy', { name: nameOf(from) }))
        } else {
          tell(from, hostText('allyDissolved'))
          for (const member of group) tell(member, hostText('allyDissolvedBy', { name: nameOf(from) }))
        }
        return
      }
      // Кого исключение касается: глава и его рядовые — им весть об исключённом, самому исключённому — своя.
      const group = [from, ...alliesOf(sim, from)].filter((who) => who !== to)
      const result = breakAlliance(sim, from, to)
      if (result === 'nothing') return caller.reply(hostText('allyNothing', { name: nameOf(to) }))
      if (result === 'notHead') return caller.reply(hostText('allyKickNotHead'))
      if (result === 'kicked') {
        for (const member of group) tell(member, hostText('allyKicked', { name: nameOf(to) }))
        tell(to, hostText('allyKickedBy', { name: nameOf(from) }))
        return
      }
      tell(from, hostText(result === 'withdrawn' ? 'allyWithdrawn' : 'allyDeclined', { name: nameOf(to) }))
      if (result !== 'withdrawn') tell(to, hostText('allyDeclinedBy', { name: nameOf(from) }))
    },
  })
  /** Союзникам — делиться: деньги приходят сразу, груз везёт корабль, см. ferry.ts. Юнитов отдают из меню юнитов. */
  add({
    name: 'give',
    args: [PLAYER_ARG, '<amount>'],
    game: true,
    run(args, _rest, caller) {
      const to = findPlayer(args[0], caller.admin)
      const from = caller.player!
      const amount = Number(args[1])
      if (to === undefined) return caller.reply(hostText('noPlayer', { name: args[0] ?? '' }))
      if (to === from) return caller.reply(hostText('giveSelf'))
      if (!allied(sim, from, to)) return caller.reply(hostText('giveNoAlly', { name: nameOf(to) }))
      if (!Number.isSafeInteger(amount) || amount <= 0) return caller.reply(usage(this))
      if (!pay(sim, from, amount)) return caller.reply(hostText('giveShort', { amount }))
      addCredits(sim, to, amount)
      tell(from, hostText('giveSent', { name: nameOf(to), amount: Math.floor(amount) }))
      tell(to, hostText('giveGot', { name: nameOf(from), amount: Math.floor(amount) }))
    },
  })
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
      if (hidden.delete(who)) {
        notice(who, hostText('joins'))
        caller.reply(hostText('shown'))
      } else {
        notice(who, hostText('leaves'))
        hidden.add(who)
        caller.reply(hostText('hidden'))
      }
      announce()
      options.log?.(`! ${nameOf(who)} ${hidden.has(who) ? 'скрылся' : 'появился'}`)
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
  add({
    name: 'credits',
    args: [PLAYER_ARG, '<amount>'],
    admin: true,
    run(args, _rest, caller) {
      const who = findPlayer(args[0])
      const amount = Number(args[1])
      if (who === undefined) return caller.reply(hostText('noPlayer', { name: args[0] ?? '' }))
      if (!Number.isFinite(amount)) return caller.reply(usage(this))
      const relative = /^[+-]/.test(args[1])
      setCredits(sim, who, relative ? creditsOf(sim, who) + amount : amount)
      caller.reply(hostText('creditsNow', { name: nameOf(who), credits: creditsOf(sim, who) }))
      options.log?.(`! кредиты ${nameOf(who)}: ${creditsOf(sim, who)}`)
    },
  })

  /**
   * Игрок, о котором команда: по нику или номеру, а без аргумента — тот, кто её позвал. Не нашёлся — ответ caller и
   * undefined.
   */
  const target = (arg: string | undefined, caller: Caller) => {
    const who = arg === undefined ? caller.player : findPlayer(arg)
    if (who === undefined) caller.reply(arg === undefined ? hostText('needPlayer') : hostText('noPlayer', { name: arg }))
    return who
  }
  /** Своё у игрока: юниты и здания, без турелей — они уходят вместе с носителем. */
  const ownedBy = (who: number) => {
    const units: Entity[] = []
    const buildings: Entity[] = []
    for (const [entity, owner] of sim.world.query(Owner)) {
      if (owner.player !== who || sim.world.has(entity, Attached)) continue
      if (sim.world.has(entity, Unit)) units.push(entity)
      else if (sim.world.has(entity, Building)) buildings.push(entity)
    }
    return { units, buildings }
  }
  /** Середина базы игрока: среднее его зданий, а без них — юнитов. */
  const baseOf = (who: number) => {
    const { units, buildings } = ownedBy(who)
    const points = (buildings.length ? buildings : units).map((entity) => sim.world.get(entity, Position)!)
    if (!points.length) return undefined
    return { x: Math.floor(points.reduce((sum, p) => sum + p.x, 0) / points.length), y: Math.floor(points.reduce((sum, p) => sum + p.y, 0) / points.length) }
  }

  add({
    name: 'players',
    args: [],
    admin: true,
    run(_args, _rest, caller) {
      const here = onlinePlayers()
      for (const [who, name] of names) {
        const { units, buildings } = ownedBy(who)
        const state = isDefeated(sim, who) ? 'playerDefeated' : here.has(who) ? 'playerOnline' : 'playerOffline'
        caller.reply(hostText(state, { number: who, name, credits: creditsOf(sim, who), units: units.length, buildings: buildings.length }))
      }
    },
  })
  add({
    name: 'spawn',
    args: ['<unit>', '[count]', `[${PLAYER_ARG.slice(1, -1)}]`],
    choices: [UNIT_TYPES, null, null],
    admin: true,
    run(args, _rest, caller) {
      const type = args[0] as UnitType
      if (!UNIT_TYPES.includes(type)) return caller.reply(hostText('unitTypes', { list: UNIT_TYPES.join(', ') }))
      const count = Math.min(SPAWN_MOST, Math.max(1, Math.floor(Number(args[1] ?? 1)) || 1))
      const who = target(args[2], caller)
      if (who === undefined) return
      const base = baseOf(who)
      if (!base) return caller.reply(hostText('noBase', { name: nameOf(who), number: who }))
      const tiles = freeTilesNear(sim, base.x, base.y, count, 2, undefined, flies(type))
      let made = 0
      for (let i = 0; i + 1 < tiles.length; i += 2) if (putUnit(sim, type, tiles[i], tiles[i + 1], who)) made++
      caller.reply(`${nameOf(who)}: ${type} × ${made}`)
      options.log?.(`! spawn ${type} × ${made} → ${nameOf(who)}`)
    },
  })
  add({
    name: 'killunits',
    args: [`${PLAYER_ARG.slice(0, -1)}|all>`],
    admin: true,
    run(args, _rest, caller) {
      const all = args[0]?.toLowerCase() === 'all'
      const who = all ? undefined : target(args[0], caller)
      if (!all && who === undefined) return
      const units = all ? [...names.keys()].flatMap((each) => ownedBy(each).units) : ownedBy(who!).units
      for (const entity of units) erase(sim, entity)
      const count = units.length
      caller.reply(hostText('unitsRemoved', { count }))
      options.log?.(`! killunits ${all ? 'all' : nameOf(who!)}: ${count}`)
    },
  })
  add({
    name: 'heal',
    args: [PLAYER_ARG],
    admin: true,
    run(args, _rest, caller) {
      const who = target(args[0], caller)
      if (who === undefined) return
      const { units, buildings } = ownedBy(who)
      for (const entity of [...units, ...buildings]) setHealth(sim, entity, 1)
      caller.reply(hostText('healed', { name: nameOf(who), count: units.length + buildings.length }))
    },
  })
  add({
    name: 'reset',
    args: [PLAYER_ARG],
    admin: true,
    run(args, _rest, caller) {
      const who = target(args[0], caller)
      if (who === undefined) return
      if (!restart(who)) return caller.reply(hostText('noStartingSite'))
      caller.reply(hostText('restarted', { name: nameOf(who) }))
      options.log?.(`! reset ${nameOf(who)}`)
    },
  })
  add({
    name: 'reveal',
    args: [PLAYER_ARG],
    admin: true,
    run(args, _rest, caller) {
      const who = target(args[0], caller)
      if (who === undefined) return
      // Один отрезок «разведано» длиннее любой карты: explore обрежет его по её краю.
      sim.vision.explore(who, [0, 2 ** 31])
      for (const peer of peers) if (peer.player === who) replication.sendExplored(peer)
      caller.reply(hostText('revealed', { name: nameOf(who) }))
    },
  })

  const runCommand = (text: string, caller: Caller) => {
    const parsed = parseCommand(text.startsWith('/') ? text : `/${text}`)
    if (!parsed || !parsed.name) return
    const command = commands.get(parsed.name)
    const fromGame = caller.player !== undefined
    if (!command || (command.admin && !caller.admin) || (fromGame ? command.console : command.game)) {
      return caller.reply(hostText('noCommand', { name: parsed.name }))
    }
    command.run(parsed.args, parsed.rest, caller)
  }

  /** Игрок начинает заново: остатки базы исчезают, туман закрыт, новый стартовый набор в новом месте. */
  const restart = (who: number) => {
    if (!restartPlayer(sim, who)) return false
    defeated.delete(who)
    if (player === undefined && !hidden.has(who)) notice(who, hostText('restarts'))
    // Вкладки игрока начинают как в новом мире: туман закрыт, камера встаёт на новый стартовый набор.
    for (const peer of peers) if (peer.player === who) resync(peer)
    return true
  }

  /** Кто уже побеждён: о поражении сообщается один раз, когда оно случилось. */
  const defeated = new Set([...names.keys()].filter((who) => isDefeated(sim, who)))

  /** Космопорты, у которых к концу предыдущей рассылки корабль ещё был в рейсе. */
  let ferrySent = new Set<Entity>()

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
      ferrySent.clear()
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
    knows: (id) => player !== undefined || (!!id && players.has(id)),
    command: runCommand,
    addCommand: add,
    say: serverSay,
    join(send, id, name, close) {
      let own = player
      // У локальной игры игрок один, и узнавать его не нужно.
      if (own === undefined) {
        own = id ? players.get(id) : undefined
        if (own === undefined) {
          own = startNewPlayer(sim, nextPlayer)
          nextPlayer = own + 1
          id = crypto.randomUUID()
          players.set(id, own)
        }
      } else id = undefined
      const joined = own
      const peer: Session = { send, player: joined, close, mode: 'player', adminRetryAt: 0 }
      let lastChat = -Infinity
      const nick = cleanName(name ?? '')
      if (nick || !names.has(joined)) names.set(joined, nick || defaultName(joined))
      // О входе — только когда игрок появился: вторая вкладка того же игрока не в счёт. Локальной игре не нужно.
      if (player === undefined && !online(joined) && !hidden.has(joined)) notice(joined, hostText('joins'))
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
              const failed = applyEdit(sim, edit)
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
          if (player === undefined && !online(joined) && !hidden.has(joined)) notice(joined, hostText('leaves'))
          announce()
        },
      }
    },
    save() {
      return { sim: sim.save(), players: Object.fromEntries(players), names: Object.fromEntries(names) }
    },
    advance(seconds) {
      const began = performance.now()
      const ticks = sim.advance(seconds)
      for (const event of sim.events) {
        if (event.type !== 'gift') continue
        tell(event.player, hostText('giftSent', { name: nameOf(event.to), units: event.units }))
        tell(event.to, hostText('giftGot', { name: nameOf(event.player), units: event.units }))
      }
      replication.advanceMap()
      // Подарки союзникам: об отправке и прибытии корабля узнают обе стороны. Говорит сам мир — корабль появился
      // или долетел, — поэтому весть не соврёт, даже если команда до сих пор не выполнилась, см. ferry.ts.
      const ferries = new Set<Entity>()
      for (const [entity, transfer, owner] of sim.world.query(Transfer, Owner)) {
        if (transfer.done) {
          tell(owner.player, hostText('ferryArrived', { name: nameOf(transfer.to) }))
          tell(transfer.to, hostText('ferryGot', { name: nameOf(owner.player) }))
          sim.world.remove(entity, Transfer)
          continue
        }
        ferries.add(entity)
        if (ferrySent.has(entity)) continue
        tell(owner.player, hostText('ferrySent', { name: nameOf(transfer.to) }))
        tell(transfer.to, hostText('ferryComing', { name: nameOf(owner.player) }))
      }
      ferrySent = ferries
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
          if (!launches.has(key) && !hidden.has(owner.player)) notice(owner.player, hostText('nukeLaunch'))
        }
        launches = launching
        // Поражение — сообщение всем, один раз. Локальной игре не нужно: там игрок один.
        sendViews()
        if (sweep && player === undefined) {
          for (const who of names.keys()) {
            if (defeated.has(who) || !isDefeated(sim, who)) continue
            defeated.add(who)
            if (!hidden.has(who)) notice(who, hostText('defeated'))
          }
        }
        replication.advanceEntities(ticks, began, sweep)
      }
      return ticks
    },
  }
}
