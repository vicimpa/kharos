import type { BattleConfig } from '@kharos/sim/settings'
import type { SimOptions, SimSave } from '@kharos/sim'
import type { LocalControl, LocalNotice, LocalSetup, SaveRevision } from '@kharos/session/local'
import { openLocalTransport, sharedLocalPort } from './port'
import { PROTOCOL_VERSION, decodeServer, type ServerMessage } from '@kharos/session/protocol'
import { createReplica, type Replica } from '@kharos/session/replica'
import { t, textOf } from '@kharos/i18n'

/**
 * Игра на хосте: копия его симуляции и номер игрока, которого хост выдал этому клиенту. local — управление
 * локальной игрой; у сервера его нет: мир там один на всех, и начать его заново клиент не может.
 */
export interface Session {
  sim: Replica
  player: number
  local?: {
    save?(): Promise<void>
    restart(options: SimOptions, battle: BattleConfig): void
  }
}

const IDS_KEY = 'kharos.ids'
const PASSWORDS_KEY = 'kharos.passwords'

/** Что запомнено по адресу сервера: у каждого сервера своё. */
function loadByUrl(key: string): Record<string, string> {
  try {
    const items = JSON.parse(localStorage.getItem(key) ?? '{}') as unknown
    return typeof items === 'object' && items !== null ? (items as Record<string, string>) : {}
  } catch {
    return {}
  }
}

/** URL браузера — основной ключ. У прежних записей адрес мог оканчиваться сразу после порта. */
function addressKeys(url: string) {
  try {
    const parsed = new URL(url)
    const canonical = parsed.href
    const root = parsed.pathname === '/' && !parsed.search && !parsed.hash
    return [...new Set([canonical, url, ...(root ? [canonical.slice(0, -1)] : [])])]
  } catch {
    return [url]
  }
}

function valueByUrl(key: string, url: string) {
  const items = loadByUrl(key)
  if (typeof items[url] === 'string') return items[url]
  for (const address of addressKeys(url)) if (typeof items[address] === 'string') return items[address]
  return ''
}

/** Запоминает значение по общему адресу сервера и убирает его старые варианты. */
function storeByUrl(key: string, url: string, value: string | undefined) {
  try {
    const items = loadByUrl(key)
    const keys = addressKeys(url)
    // У старого клиента обе формы могли успеть получить разных игроков. Каждый сохраняет свой вход.
    const distinct = items[url] !== undefined && items[keys[0]] !== undefined && items[url] !== items[keys[0]]
    const previous = items[url] ?? keys.map(address => items[address]).find(item => item !== undefined)
    for (const address of keys) if (items[address] === previous) delete items[address]
    if (value !== undefined) items[distinct ? url : keys[0]] = value
    localStorage.setItem(key, JSON.stringify(items))
  } catch {
    // Без хранилища после перезагрузки сервер выдаст нового игрока, а пароль придётся ввести снова.
  }
}

/** Сервер не пустил без пароля или с неверным: wrong — пароль был, но не подошёл. */
export class PasswordRequired extends Error {
  constructor(
    message: string,
    readonly wrong: boolean,
  ) {
    super(message)
  }
}

/** Страница открыта по https, а сервер — по незащищённому ws://: браузер такое соединение блокирует. */
export const isInsecure = (url: string) => location.protocol === 'https:' && /^ws:\/\//i.test(url.trim())

/** Пароль, с которым на сервер url уже пускали. */
const savedPassword = (url: string) => valueByUrl(PASSWORDS_KEY, url)

/** Сколько ждать приветствия сервера, в миллисекундах. */
const CONNECT_TIMEOUT = 15_000

/**
 * Подключается к серверу по WebSocket и ждёт приветствия. С сервером, где уже играл, — с прежним id, и сервер
 * отдаёт прежнего игрока; id из приветствия запоминается. name — ник. password — пароль сервера; пустой — тот, с
 * которым сюда уже пускали. Пароль, с которым пустили, запоминается, не подошедший — забывается.
 * lag — отладка: искусственная задержка в миллисекундах в каждую сторону, чтобы почувствовать плохую сеть.
 * signal — отмена: сокет закрывается, обещание отклоняется. Сервер, не приславший приветствия за
 * CONNECT_TIMEOUT, считается недоступным: мёртвый адрес иначе висел бы минутами.
 */
export function connect(url: string, lag = 0, name = '', password = '', signal?: AbortSignal): Promise<Session> {
  return new Promise((resolve, reject) => {
    const cancelled = () => new DOMException(t('errors.cancelled'), 'AbortError')
    if (signal?.aborted) return reject(cancelled())
    const address = new URL(url)
    const id = valueByUrl(IDS_KEY, url)
    if (id) address.searchParams.set('id', id)
    if (name) address.searchParams.set('name', name)
    password ||= savedPassword(url)
    if (password) address.searchParams.set('password', password)
    address.searchParams.set('version', String(PROTOCOL_VERSION))
    const socket = new WebSocket(address)
    socket.binaryType = 'arraybuffer'
    let sim: Replica | undefined
    let ended = false
    const inFlight = new Set<ReturnType<typeof setTimeout>>()
    const abort = () => end(cancelled())
    const timer = setTimeout(() => end(new Error(t('errors.noReply', { url, seconds: CONNECT_TIMEOUT / 1000 }))), CONNECT_TIMEOUT)
    function endWait() {
      clearTimeout(timer)
      signal?.removeEventListener('abort', abort)
    }
    function end(error?: Error) {
      if (ended) return
      ended = true
      endWait()
      for (const timeout of inFlight) clearTimeout(timeout)
      inFlight.clear()
      if (socket.readyState < WebSocket.CLOSING) socket.close()
      if (!error) return
      if (sim) sim.fail(error.message)
      else reject(error)
    }
    const delayed = (action: () => void) => {
      if (ended) return
      if (!(lag > 0)) return action()
      const timeout = setTimeout(() => { inFlight.delete(timeout); action() }, lag)
      inFlight.add(timeout)
    }
    signal?.addEventListener('abort', abort, { once: true })
    socket.onmessage = ({ data }) => {
      if (ended) return
      let message: ServerMessage
      try {
        message = decodeServer(data as string | ArrayBuffer)
      } catch {
        return end(new Error(t('errors.lost')))
      }
      if (message.type === 'refused') {
        const reason = textOf(message.reason)
        if (message.password) {
          storeByUrl(PASSWORDS_KEY, url, undefined)
          return end(sim ? new Error(t('errors.enterPassword', { reason })) : new PasswordRequired(reason, Boolean(password)))
        }
        return end(new Error(reason))
      }
      delayed(() => {
        if (sim) return sim.receive(message)
        if (message.type !== 'welcome') return
        sim = createReplica(message, text => delayed(() => socket.readyState === WebSocket.OPEN && socket.send(text)), () => end())
        endWait()
        if (message.id) storeByUrl(IDS_KEY, url, message.id)
        if (password) storeByUrl(PASSWORDS_KEY, url, password)
        resolve({ sim, player: message.player })
      })
    }
    socket.onclose = () => end(new Error(sim ? t('errors.lost') : `${t('errors.cannotConnect', { url })}${isInsecure(url) ? `\n\n${t('errors.insecure')}` : ''}`))
  })
}

/**
 * Подменяет мир слота в его воркере, если в слот сейчас играют: так правка из редактора не затрётся автосохранением
 * открытой игры. Если не играют — воркер ничего не делает: мир возьмут из сохранения при входе.
 */
export function reloadLocal(name: string, save: SimSave) {
  const port = sharedLocalPort(name)
  if (!port) return
  port.postMessage({ type: 'reload', save } satisfies LocalControl)
  port.close()
}

/** Создание большой карты на телефоне может занять дольше сетевого соединения. */
const LOCAL_TIMEOUT = 60_000

/** Ждёт приветствия локальной игры. onSave получает и последнее сохранение при выходе. */
export function connectLocal(setup: LocalSetup, onSave: (save: SimSave, revision: SaveRevision) => Promise<void> | void, name: string, saveStatus?: (reason: unknown | null) => void, signal?: AbortSignal): Promise<Session> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new DOMException(t('errors.cancelled'), 'AbortError'))
    const transport = openLocalTransport(name, detail => fail(new Error(detail || t('errors.localHostFailed'))))
    const { port } = transport
    const control = (message: LocalControl) => port.postMessage(message)
    let sim: Replica | undefined
    let left = false
    let suspended = false
    let returning = false
    let resumes = 0
    let waitingForSnapshot: number | undefined
    let failed = false
    let requested: { resolve(): void; reject(reason: unknown): void } | undefined
    const abort = () => fail(new DOMException(t('errors.cancelled'), 'AbortError'))
    const deadline = () => setTimeout(() => fail(new Error(t('errors.localHostTimeout', { seconds: LOCAL_TIMEOUT / 1000 }))), LOCAL_TIMEOUT)
    let timer = deadline()
    const endWait = () => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', abort)
    }
    const leave = () => {
      if (left) return
      left = true
      clearTimeout(timer)
      window.removeEventListener('pagehide', onHide)
      window.removeEventListener('pageshow', onShow)
      control({ type: 'leave' })
    }
    const onHide = (event: PageTransitionEvent) => {
      if (!event.persisted) {
        if (sim) leave()
        else abort()
      } else if (!suspended) {
        // Пока документ в BFCache, хост освобождает его игрока и прекращает рассылку в этот порт.
        suspended = true
        clearTimeout(timer)
        lifecycle({ type: 'suspend' })
      }
    }
    const onShow = (event: PageTransitionEvent) => {
      if (!event.persisted || !suspended) return
      suspended = false
      returning = true
      timer = deadline()
      resumes++
      if (setup.mode === 'play') waitingForSnapshot = resumes
      lifecycle({ type: 'resume', sequence: resumes, ...(requested && { requested: true }) })
    }
    function lifecycle(message: LocalControl) {
      try {
        control(message)
      } catch (reason) {
        fail(reason instanceof Error ? reason : new Error(t('errors.localHostFailed')))
      }
    }
    function fail(reason: Error) {
      if (failed) return
      failed = true
      endWait()
      try {
        leave()
      } catch {
        // Если канал уже разрушен, сообщение о выходе отправить некуда.
      }
      transport.close()
      requested?.reject(reason)
      requested = undefined
      if (sim) sim.fail(reason.message)
      else reject(reason)
    }
    const persist = async (notice: LocalNotice) => {
      const waiting = notice.requested ? requested : undefined
      if (waiting) requested = undefined
      try {
        await onSave(notice.save, notice.revision)
        saveStatus?.(null)
        waiting?.resolve()
      } catch (reason) {
        saveStatus?.(reason)
        waiting?.reject(reason)
      }
    }

    const receive = (data: unknown) => {
      if (typeof data !== 'string' && !(data instanceof Uint8Array) && !(data instanceof ArrayBuffer)) {
        if (!data || typeof data !== 'object' || !('type' in data) || data.type !== 'saved') throw new Error(t('errors.localHostFailed'))
        // До приветствия в очереди порта могут лежать снимки, сделанные до правки в другой вкладке.
        // После приветствия хост присылает свежий снимок, в том числе для незавершённого запроса записи.
        const notice = data as LocalNotice
        if (waitingForSnapshot !== undefined) {
          if (notice.resume !== waitingForSnapshot) return
          waitingForSnapshot = undefined
          clearTimeout(timer)
        }
        return void persist(notice)
      }
      const message = decodeServer(data)
      if (message.type === 'refused') return fail(new Error(textOf(message.reason)))
      if (message.type === 'welcome' && returning) {
        returning = false
        if (waitingForSnapshot === undefined) clearTimeout(timer)
        if (sim) return sim.receive({ ...message, keep: true })
      }
      if (sim) return sim.receive(message)
      if (message.type !== 'welcome') return
      sim = createReplica(message, (text) => port.postMessage(text), leave)
      endWait()
      resolve({
        sim,
        player: message.player,
        local: {
          ...(setup.mode === 'play' && { save: () => new Promise<void>((resolve, reject) => {
            if (left || requested) return reject(new Error(t('errors.saveFailed')))
            requested = { resolve, reject }
            try {
              control({ type: 'save' })
            } catch (reason) {
              fail(reason instanceof Error ? reason : new Error(t('errors.localHostFailed')))
            }
          }) }),
          restart: (options, battle) => control({ type: 'restart', options, battle }),
        },
      })
    }
    port.onmessage = ({ data }) => {
      if (failed) return
      try {
        receive(data)
      } catch (reason) {
        fail(reason instanceof Error ? reason : new Error(t('errors.localHostFailed')))
      }
    }
    // Закрытую вкладку воркер должен забыть: иначе слал бы мир в никуда.
    window.addEventListener('pagehide', onHide)
    window.addEventListener('pageshow', onShow)
    signal?.addEventListener('abort', abort, { once: true })
    // Чем хост подписывает игрока без ника и свои сообщения — на языке игрока: воркер словаря не знает.
    try {
      control({ type: 'start', ...setup, names: { player: t('server.player'), server: t('server.name') } })
    } catch (reason) {
      fail(reason instanceof Error ? reason : new Error(t('errors.localHostFailed')))
    }
  })
}
