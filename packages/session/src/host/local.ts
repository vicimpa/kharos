import { hostText } from '@kharos/i18n/messages'
import { type Sim, type SimHooks, type SimOptions, type SimSave, createSim } from '@kharos/sim'
import { prepareStartingLand } from '@kharos/sim/players'
import { driveBattle, randomArmy, spawnBattle, spawnSandbox } from '@kharos/sim/scenarios'
import type { BattleConfig } from '@kharos/sim/settings'
import { spawnStartingUnits } from '@kharos/sim/units'
import { createHost, NoStartingSite, type Host, type HostNames, type Peer } from './index'

/**
 * Во что играют: обычная игра; показательный бой — две случайные армии сходятся снова и снова, каждый раз в новом
 * составе; тестовая карта — готовая база, чтобы сразу посмотреть, как всё работает. Бой и тестовая карта
 * сохранение игрока не читают и не пишут.
 */
export type GameMode = 'play' | 'battle' | 'sandbox'

/** В локальной игре игрок один: за него играют все вкладки. */
export const LOCAL_PLAYER = 1

/** Как часто локальная игра отдаёт вкладкам сохранение, в секундах. */
const SAVE_INTERVAL = 5
/** Как часто юнитам показательного боя раздаются цели и сколько после его конца ждать нового, в секундах. */
const BATTLE_ORDERS = 0.5
const BATTLE_PAUSE = 3

/** С чем вкладка начинает локальную игру. save — сохранение из её браузера, если есть. */
export interface LocalSetup {
  options: SimOptions
  mode: GameMode
  battle: BattleConfig
  save: SimSave | null
  /** Как хост подписывает игрока без ника и свои сообщения: на языке вкладки, которая завела мир. */
  names?: HostNames
}

/**
 * Что вкладка шлёт воркеру локальной игры, кроме текста протокола (его — как серверу, строкой).
 * start — подключиться: первая вкладка заводит мир, остальные получают уже идущий; restart — начать мир заново;
 * leave — вкладку закрывают или она уходит в меню: обычной игре воркер
 * тогда шлёт последнее сохранение.
 */
export type LocalControl =
  | ({ type: 'start' } & LocalSetup)
  | { type: 'restart'; options: SimOptions; battle: BattleConfig }
  | { type: 'save' }
  | { type: 'suspend' }
  | { type: 'resume'; sequence: number; requested?: true }
  | { type: 'leave' }
  | { type: 'reload'; save: SimSave }

/** Что воркер шлёт вкладке, кроме текста протокола: сохранение, чтобы она положила его в свой браузер. */
export interface SaveRevision {
  host: string
  sequence: number
}

export type LocalNotice = { type: 'saved'; save: SimSave; revision: SaveRevision; requested?: true; resume?: number }

/** Канал до одной вкладки: MessagePort общего воркера или сам обычный воркер. */
export interface LocalPort {
  postMessage(data: unknown): void
  onmessage: ((event: { data: unknown }) => void) | null
}

/** Новый мир по режиму: стартовый набор у начала мира, две случайные армии или готовая база. */
export function createWorld(options: SimOptions, mode: GameMode, battle: BattleConfig, hooks?: SimHooks): Sim {
  // В бою армий сетей нет, и пополнить магазины негде: юниты стреляют бесплатно, см. Rules.unitAmmo.
  const sim = createSim(mode === 'battle' ? { ...options, rules: { ...options.rules, unitAmmo: false } } : options, hooks)
  // Если месторождения рядом не нашлось, тестовая карта начинается как обычная игра.
  if (mode === 'sandbox' && spawnSandbox(sim, LOCAL_PLAYER)) return sim
  if (mode === 'battle') {
    const { budget, gap, mirror, ...weights } = battle
    const own = randomArmy(budget, weights)
    spawnBattle(sim, LOCAL_PLAYER, 0, 0, own, mirror ? own : randomArmy(budget, weights), gap)
  } else {
    // У начала мира, но не в кармане за обрывами.
    const spot = prepareStartingLand(sim)
    if (!spot) {
      sim.destroy()
      throw new NoStartingSite()
    }
    spawnStartingUnits(sim, LOCAL_PLAYER, spot.x, spot.y)
  }
  return sim
}

export interface LocalServer {
  /** Подключает вкладку. */
  connect(port: LocalPort, onLeave?: () => void): void
  /** Продвигает игру на seconds реального времени. */
  advance(seconds: number): void
  /** Хост, когда первая вкладка уже завела мир. */
  readonly host: Host | null
}

/**
 * Локальная игра — тот же хост, что на сервере, только вкладки говорят с ним через postMessage. Живёт в общем
 * воркере: все вкладки одной игры видят один мир. Про браузер не знает, поэтому проверяется тестами как есть.
 */
export function createLocalServer(hooks?: SimHooks): LocalServer {
  let host: Host | null = null
  let setup: Omit<LocalSetup, 'save'> | null = null
  const ports = new Set<LocalPort>()
  // Пока вкладки в BFCache, их сохранение на диске может отставать от мира воркера.
  const suspended = new Set<symbol>()
  const source = Array.from(crypto.getRandomValues(new Uint32Array(4))).join('-')
  let sequence = 0
  const snapshot = (sim: Sim): LocalNotice => ({ type: 'saved', save: sim.save(), revision: { host: source, sequence: ++sequence } })
  // Запрос привязан к порту, даже если его игрок уже вышел. Подтверждение записи следует за тиком с приказами.
  const pending = new Map<LocalPort, Pick<LocalNotice, 'requested' | 'resume'> & { close?: () => void }>()
  let sinceSave = 0
  let sinceOrders = 0
  let battleOver = 0

  function publishSave(sim: Sim, autosave: boolean) {
    const notice = snapshot(sim)
    if (autosave) for (const port of ports) if (!pending.has(port)) port.postMessage(notice)
    for (const [port, { close, ...receipt }] of pending) {
      port.postMessage({ ...notice, ...receipt })
      close?.()
    }
    pending.clear()
  }

  const restart = (next = setup) => {
    if (!host || !next) return false
    try {
      host.replace(createWorld(next.options, next.mode, next.battle, hooks))
    } catch (error) {
      if (!(error instanceof NoStartingSite)) throw error
      return false
    }
    setup = next
    battleOver = 0
    return true
  }

  return {
    get host() {
      return host
    },
    connect(port, onLeave) {
      const connection = Symbol()
      let peer: Peer | null = null
      const join = () => {
        ports.add(port)
        peer = host!.join(text => port.postMessage(text))
      }
      port.onmessage = ({ data }) => {
        if (typeof data === 'string') return peer?.receive(data)
        const control = data as LocalControl
        if (control.type === 'start' && !peer && !suspended.has(connection)) {
          // Пока в мир никто не играет, правда — в сохранении вкладки: его могли поправить в редакторе, загрузить из
          // файла или дописать последней записью. Мир, оставшийся в воркере, тогда не продолжается, а заводится заново из
          // него; без сохранения вкладка застаёт мир, каким его оставили.
          if (!host || (!ports.size && !suspended.size && control.save)) {
            const { save, ...rest } = control
            const resumed = save && rest.mode === 'play' ? createSim({ ...save, rules: save.rules ?? rest.options.rules }, hooks) : null
            let sim: Sim
            try {
              sim = resumed ?? createWorld(rest.options, rest.mode, rest.battle, hooks)
            } catch (error) {
              if (!(error instanceof NoStartingSite)) throw error
              port.postMessage(JSON.stringify({ type: 'refused', reason: hostText('noStartingSite') }))
              return
            }
            setup = rest
            if (host) host.replace(sim)
            else host = createHost(sim, LOCAL_PLAYER, undefined, { names: rest.names })
          }
          join()
        } else if (control.type === 'resume' && host && suspended.delete(connection)) {
          const wasPaused = !ports.size
          join()
          // Пока вкладка была заморожена, редактор или соседняя вкладка могли изменить слот.
          if (setup?.mode === 'play') {
            const receipt = { resume: control.sequence, requested: control.requested }
            if (wasPaused) port.postMessage({ ...snapshot(host.sim), ...receipt })
            else pending.set(port, receipt)
          }
        } else if (control.type === 'reload') {
          // Сохранение поправили в редакторе, пока в слот играют: все вкладки получают поправленный мир.
          if (host && setup?.mode === 'play') host.replace(createSim({ ...control.save, rules: control.save.rules ?? setup.options.rules }, hooks))
        } else if (control.type === 'restart' && setup) {
          if (!restart({ ...setup, options: control.options, battle: control.battle })) {
            port.postMessage(JSON.stringify({ type: 'chat', lines: [{ player: 0, name: '', text: hostText('noStartingSite') }] }))
          }
        } else if (control.type === 'save' && peer && host && setup?.mode === 'play') {
          // Приказ перед запросом сохранения мог ещё ждать своего тика.
          pending.set(port, { ...pending.get(port), requested: true })
        } else if (control.type === 'leave' || control.type === 'suspend') {
          const leaving = control.type === 'leave'
          if (leaving) {
            suspended.delete(connection)
            port.onmessage = null
          } else if (peer) suspended.add(connection)
          if (!peer) {
            if (leaving) onLeave?.()
            return
          }
          peer.leave()
          peer = null
          ports.delete(port)
          if (!host || setup?.mode !== 'play') {
            if (leaving) onLeave?.()
            return
          }
          // Первую замороженную вкладку оставляем в BFCache. Завершающий снимок запишет активная.
          const writer = leaving ? port : ports.values().next().value ?? port
          if (writer === port) pending.set(port, { ...pending.get(port), close: leaving ? onLeave : undefined })
          else {
            pending.delete(port)
            if (!pending.has(writer)) pending.set(writer, {})
          }
          if (!ports.size) {
            host.advance(host.sim.time.step)
            publishSave(host.sim, false)
          }
        }
      }
    },
    advance(seconds) {
      // Без вкладок мир стоит: в него никто не играет, а воркер может жить, пока открыта страница.
      if (!host || !setup || !ports.size) return
      if (setup.mode === 'battle') {
        sinceOrders += seconds
        if (battleOver) {
          battleOver += seconds
          if (battleOver > BATTLE_PAUSE) restart()
        } else if (sinceOrders >= BATTLE_ORDERS) {
          sinceOrders = 0
          if (!driveBattle(host.sim, LOCAL_PLAYER)) battleOver = seconds
        }
      }
      const ticks = host.advance(seconds)
      sinceSave += seconds
      if (setup.mode !== 'play' || !ticks) return
      const autosave = sinceSave >= SAVE_INTERVAL
      if (!autosave && !pending.size) return
      if (autosave) sinceSave = 0
      publishSave(host.sim, autosave)
    },
  }
}
