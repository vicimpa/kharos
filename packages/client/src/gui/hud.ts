import { STEPS } from '../game/firstSteps'
import { GROUP_DIGITS, type HudState, type ModeState, type TopicView } from '../game/hud'
import { GRID_PRESS, type GridPress } from '../game/interfaceSounds'
import { buildingCanvas, unitCanvas } from '../game/portraits'
import { prefs, setPrefs } from '../game/prefs'
import type { CarryPick, PaveTool, Scene } from '../game/scene'
import { t, type Key } from '@kharos/i18n'
import { quoteName } from '@kharos/protocol/chatCommands'
import { REWARDS, ROUTE_LIMIT, SERVE_LIMIT, type BuildingType, type Command, type Reward } from '@kharos/sim-ts'
import { commandsOf, dealOf, marketAvailable, type Deal, type FerryDraft, type Page, type Slot } from '../ui/commands'
import { chainOf } from '../ui/sources'
import { commandDetails, floatingBar, minimapView, type BarActions } from './bar'
import { createChat } from './chat'
import { techWindow } from './tech'
import type { Gui, Ui } from './ui'
import { COLORS, SHADOW, coin, gridText, key, res } from './widgets'
import { GUTTER, NARROW_WIDTH, hudLayout, topHeight } from './layout'
import { topBar } from './topBar'
import { createTruckWindow } from './truckWindow'

export { topHeight } from './layout'

/** Сколько секунд сообщение о награде или новой теме висит на экране. */
const TOAST_SECONDS = 5
/** Сколько секунд живёт уведомление: три четверти — ярко, потом гаснет до четверти яркости. */
const ALERT_SECONDS = 8
/** Сторона ячейки группы. */
const GROUP_SLOT = 44
/** Портрет в ячейке группы. */
const TILE = 32

export interface HudActions extends BarActions {
  readonly scene: Pick<Scene, 'selection' | 'touch' | 'touchQueue' | 'touchZones' | 'touchPing'>
  send(command: Command): void
  place(building: BuildingType | null): void
  pave(tool: PaveTool | null): void
  route(start: boolean): void
  serve(start: boolean): void
  carry(pick: CarryPick): void
  truckMenu(building: number | null): void
  patrol(start: boolean): void
  aim(silo: number | null): void
  deploy(mcv: number | null): void
  flyTo(x: number, y: number): void
  selectGroup(digit: string, add: boolean): void
  assignGroup(digit: string): void
  clearGroup(digit: string): void
  cancelMode(): void
  finishMode(): void
  confirmPlacement(): void
  clearSelection(): void
  stopSelection(): void
  say(text: string): void
}

type PlayerRow = HudState['players'][number]

function allyActions(row: PlayerRow, self: PlayerRow | undefined): { label: Key; command: string }[] {
  const quoted = quoteName(row.name)
  const leads = !!self && (self.head < 0 || self.head === self.player)
  if (row.own) {
    if (row.head < 0) return []
    return [{ label: row.head === row.player ? 'hud.allyDissolve' : 'hud.allyExit', command: '/unally' }]
  }
  if (row.relation === 'ally') return leads && row.head === self!.player ? [{ label: 'hud.allyKick', command: `/unally ${quoted}` }] : []
  if (row.relation === 'allyAsked') {
    const decline: { label: Key; command: string } = { label: 'hud.allyDecline', command: `/unally ${quoted}` }
    return leads ? [{ label: 'hud.allyAccept', command: `/ally ${quoted}` }, decline] : [decline]
  }
  if (row.relation === 'allyOffered') return [{ label: 'hud.allyWithdraw', command: `/unally ${quoted}` }]
  return leads ? [{ label: 'hud.allyOffer', command: `/ally ${quoted}` }] : []
}

/** Что открыла тема: здания, юниты и инструменты покрытия, через запятую. */
const opensOf = (view: TopicView) =>
  [...view.buildings.map((type) => t(`buildings.${type}`)), ...view.units.map((type) => t(`units.${type}`)), ...view.paves.map((kind) => t(`grid.tools.${kind}`))].join(', ')

function toolName(tool: PaveTool) {
  if (tool === 'remove') return t('grid.remove')
  if (tool === 'wall' || tool === 'gate') return t(`buildings.${tool}`)
  return t(`grid.tools.${tool}`)
}

function modeTip(mode: NonNullable<ModeState>) {
  switch (mode.kind) {
    case 'carryTarget': return t('mode.tips.carryTarget', { amount: mode.amount, name: t(`goods.${mode.resource}`) })
    case 'placing': return t('mode.tips.placing')
    case 'paving':
      if (mode.tool === 'remove') return t('mode.tips.remove')
      if (!mode.tiles) return t('mode.tips.pavingStart')
      return t('mode.tips.paving', { tiles: mode.tiles, cost: mode.cost }) + (mode.short ? t('mode.tips.pavingShort', { short: mode.short }) : '')
    case 'routing': return t('mode.tips.routing', { stops: `${mode.stops}/${ROUTE_LIMIT}` })
    case 'serving': return t('mode.tips.serving', { count: `${mode.count}/${SERVE_LIMIT}` })
    default: return t(`mode.tips.${mode.kind}`)
  }
}

const ALERT_COLORS: Record<string, string> = { attacked: COLORS.bad, spotted: COLORS.warn, found: COLORS.good, ping: COLORS.ally }

export interface Hud {
  readonly insets: { top: number; bottom: number; right: number } | null
  draw(ui: Ui, state: HudState): void
  destroy(): void
}

/**
 * Интерфейс игрока: один на игру. actions — игра (зовётся лениво: HUD заводится раньше, чем игра готова), gui —
 * DOM-интерфейс: по нему видно, что в поле ввода набирают текст.
 */
export function createHud(actions: () => HudActions, gui: Gui): Hud {
  // Страница сетки строителя, сделка космопорта и подарок союзнику — сбрасываются, когда выбрано другое.
  let page: Page = 'root'
  let deal: Deal | null = null
  let ferry: FerryDraft | null = null
  let selectionKey = ''
  let insets: Hud['insets'] = null
  let mapOpen = false
  let groupsOpen = false
  let compactSteps = false
  let detail: number | null = null
  let detailLabel: string | undefined
  let slots: (Slot | null)[] = []
  let techOpen = false
  /** Список игроков: показан, пока зажат Tab, и пока под ним мышь, когда Tab уже отпущен. */
  let roster = false
  let rosterPinned = false
  let tabHeld = false
  let overRoster = false
  /** Всплывающие сообщения: награды и новые темы — с временем, до которого видны. */
  let rewardsSeen = 0
  let rewardsReady = false
  const rewards: { key: string; until: number }[] = []
  let topicsSeen: Set<string> | null = null
  let topicsReady = false
  const learned: { view: TopicView; until: number }[] = []
  /** Когда уведомление показано впервые: оно гаснет от этого времени. */
  const alertSince = new Map<number, number>()
  /** Пройдены ли «Первые шаги» уже при входе: тогда список не нужен. */
  let stepsKnown: boolean | null = null
  let stepsFinishedAt: number | null = null
  const truckWindow = createTruckWindow()
  const toggleTech = () => (techOpen = !techOpen)

  const typing = () => gui.typing
  const chat = createChat((text) => actions().say(text), typing)

  const onKey = (event: KeyboardEvent) => {
    if (typing() || event.altKey || event.ctrlKey || event.metaKey) return
    // Tab остаётся браузерной навигацией, а список игроков виден, пока клавиша зажата.
    if (event.code === 'Tab' && !event.shiftKey && !(event.target instanceof HTMLButtonElement)) {
      tabHeld = roster = true
      return
    }
    if (event.repeat) return
    // Esc закрывает окна интерфейса, которые он же и открывал; дальше нажатие не идёт — иначе игра открыла бы меню.
    if (event.code === 'Escape' && (roster || techOpen || detail !== null)) {
      event.preventDefault()
      event.stopImmediatePropagation()
      roster = rosterPinned = tabHeld = techOpen = false
      detail = null
      return
    }
    if (event.code === 'KeyR') {
      toggleTech()
      return
    }
    const i = prefs().gridKeys.indexOf(event.code)
    const slot = i >= 0 ? slots[i] : null
    if (!slot) return
    // Клавиша звучит, как нажатая кнопка: звук интерфейса слушает это событие, см. interfaceSounds.ts.
    window.dispatchEvent(new CustomEvent<GridPress>(GRID_PRESS, { detail: { disabled: !!slot.disabled, group: slot.group !== undefined } }))
    event.preventDefault()
    if (slot.disabled) return
    detail = null
    slot.run()
  }
  const onKeyUp = (event: KeyboardEvent) => {
    if (event.code !== 'Tab') return
    tabHeld = false
    roster = rosterPinned || overRoster
  }
  const clear = () => { roster = rosterPinned = tabHeld = false }
  const onWorldDown = (event: PointerEvent) => {
    if (event.target instanceof HTMLCanvasElement && !event.target.closest('.kharos-ui')) detail = null
  }
  const onHidden = () => document.hidden && clear()
  // Перехватом: Esc должен закрыть окно раньше, чем игра откроет меню (у оболочки — порядком: HUD заводится первым).
  window.addEventListener('keydown', onKey, true)
  window.addEventListener('keyup', onKeyUp)
  window.addEventListener('blur', clear)
  window.addEventListener('pointerdown', onWorldDown)
  document.addEventListener('visibilitychange', onHidden)

  /** Всплывающие награды и темы: новые с прошлого опроса — на TOAST_SECONDS. Что было до входа в мир — не новое. */
  const toasts = (state: HudState, now: number) => {
    if (rewardsReady) for (const key of state.rewards.slice(rewardsSeen)) rewards.push({ key, until: now + TOAST_SECONDS * 1000 })
    rewardsReady = state.loaded
    // Список стал короче — мир начался заново: считаем с нуля.
    rewardsSeen = state.rewards.length
    const done = state.tech.topics.filter(({ status }) => status === 'done')
    if (topicsReady && topicsSeen && done.length >= topicsSeen.size) {
      for (const view of done) if (!topicsSeen.has(view.topic)) learned.push({ view, until: now + TOAST_SECONDS * 1000 })
    }
    topicsReady = state.loaded
    topicsSeen = new Set(done.map(({ topic }) => topic))
    for (const list of [rewards, learned]) {
      for (let i = list.length - 1; i >= 0; i--) if (list[i].until <= now) list.splice(i, 1)
    }
  }

  /**
   * Панель групп над нижней панелью: десять ячеек по цифрам 1–9 и 0. В занятой — портрет того, кого в группе больше
   * всех, и сколько в ней. Нажатие на занятую выбирает группу (Shift — добавить), на пустую — кладёт туда выделенных.
   * Правая кнопка или долгое нажатие кладёт выделенных и в занятую, а по выбранной сейчас группе — очищает ячейку.
   */
  const groups = (ui: Ui, state: HudState, top: number, game: HudActions, touch: boolean) => {
    const side = touch ? 42 : ui.width <= 520 ? Math.floor((ui.width - 24 - 18) / 10) : GROUP_SLOT
    ui.box({ id: 'groups', anchor: { left: GUTTER, top }, width: touch ? 226 : undefined, wrap: touch, skin: 'panel', padding: 4, direction: 'row', gap: 2 }, () => {
      for (const digit of GROUP_DIGITS) {
        const group = state.groups.find((one) => one.digit === digit)
        const id = `group:${digit}`
        const open = !group && state.groupable
        const portrait = group?.unit ? unitCanvas(group.unit, TILE) : group?.building ? buildingCanvas(group.building, TILE) : null
        const picture = Math.min(TILE, side - 8)
        ui.button(id, { width: side, height: side, padding: 0, direction: 'stack', active: group?.selected, skin: open ? 'button-hover' : 'button', alpha: group ? undefined : open ? 0.85 : 0.5 }, () => {
          if (portrait) ui.box({ self: ['center', 'center'] }, () => ui.image(portrait, picture, picture))
          // Цифра и счётчик — внутри рамки в 4 пикселя, как у кнопки страницы (top: 1px; left: 2px от её края).
          ui.box({ self: ['start', 'start'], padding: [5, 0, 0, 6] }, () => ui.text(digit, { color: COLORS.gold, shadow: COLORS.ink }))
          if (group) ui.box({ self: ['end', 'end'], padding: [0, 6, 5, 0] }, () => ui.text(String(group.count), { color: COLORS.bright, shadow: COLORS.ink }))
        })
        ui.tip(id, group ? t('hud.groupTip', { digit }) : state.groupable ? t('hud.groupPutTip', { digit }) : t('hud.groupEmptyTip', { digit }))
        const click = ui.clicked(id)
        if (!click) continue
        if (click.button === 2) {
          if (group?.selected) game.clearGroup(digit)
          else game.assignGroup(digit)
        } else if (group) game.selectGroup(digit, click.shift || (game.scene.touch && game.scene.touchQueue))
        else if (state.groupable) game.assignGroup(digit)
      }
    })
  }

  const touchTools = (ui: Ui, state: HudState, game: HudActions, top: number) => {
    const { scene } = game
    const online = state.chat !== null
    const button = (id: string, label: string, run: () => void, active = false, labelForControl?: string) => {
      if (ui.button(`touch:${id}`, { height: 42, padding: [0, 5], minWidth: 42, active, label: labelForControl }, () => ui.text(label, { ...SHADOW, font: 'small' }))) run()
    }
    ui.box({ id: 'touch:tools', anchor: { left: 6, top }, maxWidth: ui.width - 12, padding: 3, direction: 'row', wrap: true, gap: 3, skin: 'panel' }, () => {
      button('shift', t('hud.touchShift'), () => { scene.touchQueue = !scene.touchQueue }, scene.touchQueue)
      button('zones', t('generator.groups.zones'), () => { scene.touchZones = !scene.touchZones }, scene.touchZones)
      if (online) button('ping', '!', () => { scene.touchPing = !scene.touchPing }, scene.touchPing, t('hud.alerts.allyPing'))
      button('groups', t('hud.groups'), () => {
        groupsOpen = !groupsOpen
        if (groupsOpen) mapOpen = false
      }, groupsOpen)
      if (online) button('chat', '/', () => chat.open(), false, t('hud.touchChat'))
      if (online && state.players.length) button('roster', t('hud.rosterShort'), () => { roster = rosterPinned = !rosterPinned }, rosterPinned)
      if (state.units.length) button('stop', '■', () => game.stopSelection(), false, t('hud.touchStop'))
      if (state.units.length || state.building) button('clear', '×', () => game.clearSelection(), false, t('hud.touchClear'))
    })
  }

  /** Союзники — слева над панелью: имя, глава ли он, кредиты; щелчок — камера к его базе. */
  const allies = (ui: Ui, state: HudState, bottom: number, game: HudActions) => {
    const list = state.players.filter(({ own, relation }) => !own && relation === 'ally')
    if (!list.length) return
    ui.box({ anchor: { left: GUTTER, bottom: bottom + GUTTER }, skin: 'panel', padding: 10, direction: 'column', gap: 4, align: 'stretch', maxWidth: ui.width - 2 * GUTTER, maxHeight: Math.floor(ui.height / 4), id: 'allies', scroll: true }, () => {
      for (const { name, online, credits, base, player, head } of list) {
        const id = `ally:${player}`
        const label = t('hud.friendTip', { name, credits })
        const click = ui.button(id, { padding: [3, 12], gap: 6, justify: 'start', alpha: online ? undefined : 0.45, label }, () => {
          ui.box({ width: 8, height: 8, background: COLORS.ally })
          ui.text(name, { ...SHADOW, color: COLORS.ally, ellipsis: true })
          if (head === player) ui.text(t('hud.allyHead'), { color: COLORS.gold })
          ui.text(String(credits), { color: COLORS.gold })
        })
        ui.tip(id, label)
        if (click && base) game.flyTo(base.x, base.y)
      }
    })
  }

  /** Уведомления под карточкой шагов: щелчок ведёт камеру к месту. Со временем они гаснут. */
  const alerts = (ui: Ui, state: HudState, top: number, game: HudActions, touch: boolean) => {
    for (const at of alertSince.keys()) if (!state.alerts.some((alert) => alert.at === at)) alertSince.delete(at)
    ui.box({ id: 'alerts', anchor: { right: GUTTER, top }, width: Math.min(ui.width - 2 * GUTTER, touch ? 280 : 300), direction: 'column', gap: 2, align: 'stretch' }, () => {
      for (const { kind, text, x, y, at } of touch ? state.alerts.slice(-1) : state.alerts) {
        if (!alertSince.has(at)) alertSince.set(at, ui.now)
        const age = (ui.now - alertSince.get(at)!) / 1000
        const bright = ALERT_SECONDS * 0.75
        const fade = age < bright ? 1 : Math.max(0.25, 1 - (0.75 * (age - bright)) / (ALERT_SECONDS - bright))
        const id = `alert:${at}`
        const color = ALERT_COLORS[kind] ?? COLORS.text
        const click = ui.button(id, { skin: 'panel', height: 32, direction: 'row', align: 'center', justify: 'start', gap: 8, padding: [0, 10], alpha: Math.round(fade * 8) / 8 }, () => {
          ui.box({ width: 6, height: 6, background: color })
          ui.text(t(`hud.alerts.${text}`), { color, shadow: COLORS.ink, ellipsis: true })
        })
        ui.tip(id, t('hud.showPlace'))
        if (click?.button === 0) game.flyTo(x, y)
      }
    })
  }

  /** Карточка текущего шага. При первом входе на небольшом экране она свёрнута. */
  const steps = (ui: Ui, state: HudState, top: number, game: HudActions, mapWidth: number) => {
    const done = state.steps!
    const current = done.indexOf(false)
    const finished = current < 0
    stepsKnown ??= finished
    if (finished) stepsFinishedAt ??= ui.now
    else stepsFinishedAt = null
    const saved = prefs().steps
    if (saved === 'off' || (finished && (stepsKnown || ui.now - stepsFinishedAt! > 8000))) return false
    const small = ui.width < NARROW_WIDTH || ui.height < 700
    const open = saved === 'open' && (!small || compactSteps)
    const width = Math.min(300, ui.width - (ui.width < NARROW_WIDTH ? mapWidth : 0) - 3 * GUTTER)
    const step = STEPS[current]
    const name = step ? t(('steps.items.' + step.key + '.title') as Key) : t('steps.title')
    const count = done.filter(Boolean).length
    ui.box({ id: 'steps', anchor: { right: GUTTER, top }, width, skin: 'panel', padding: [4, 8, 8, 8], direction: 'column', align: 'stretch', gap: 4 }, () => {
      ui.box({ direction: 'row', gap: 4 }, () => {
        if (ui.button('steps:toggle', { height: 32, grow: 1, padding: [0, 6], justify: 'start', active: open }, () => {
          ui.text(count + '/' + STEPS.length, { ...SHADOW, font: 'small', color: COLORS.gold })
          ui.box({ grow: 1, clip: true }, () => ui.text(name, { ...SHADOW, ellipsis: true }))
          ui.text(open ? '▾' : '▸', SHADOW)
        })) {
          compactSteps = !open
          setPrefs({ ...prefs(), steps: open ? 'folded' : 'open' })
        }
        if (ui.button('steps:close', { height: 32, width: 26, padding: 0, label: t('steps.closeTip') }, () => ui.text('×', SHADOW))) {
          setPrefs({ ...prefs(), steps: 'off' })
        }
        ui.tip('steps:toggle', t(open ? 'steps.foldTip' : 'steps.unfoldTip'))
      })
      ui.box({ direction: 'row', gap: 2, height: 3 }, () => {
        done.forEach((passed, i) => ui.box({ grow: 1, height: 3, background: passed ? COLORS.good : i === current ? COLORS.team : COLORS.steel }))
      })
      if (finished) {
        ui.text(t('steps.finished'), { color: COLORS.good, wrap: width - 16 })
        return
      }
      if (!open || !step) return
      const tip = t(('steps.items.' + step.key + '.tip') as Key)
      const sentence = /[.!?]\s/.exec(tip)
      const split = sentence ? sentence.index + 1 : tip.length
      ui.text(tip.slice(0, split), { color: COLORS.text, wrap: width - 16 })
      if (split < tip.length) ui.text(tip.slice(split).trim(), { font: 'small', color: COLORS.dim, wrap: width - 16 })
      const target = state.stepTarget
      if (target && ui.button('steps:show', { height: 36, padding: [0, 10], skin: 'button-primary' }, () => ui.text(t('steps.show'), SHADOW))) {
        game.flyTo(target.x + target.width / 2, target.y + target.height / 2)
      }
    })
    return true
  }

  /** Режим занимает место сетки команд. Касание подтверждает стройку из центра поля. */
  const modeBar = (ui: Ui, mode: NonNullable<ModeState>, width: number, game: HudActions, touch: boolean) => {
    const placement = touch && (mode.kind === 'placing' || mode.kind === 'deploying')
    const done = mode.kind === 'routing' || mode.kind === 'serving'
    const name = mode.kind === 'placing' ? t('mode.placing', { name: t(('buildings.' + mode.building) as Key) })
      : mode.kind === 'paving' ? toolName(mode.tool) : t(('mode.' + mode.kind) as Key)
    const tip = placement ? t(mode.kind === 'placing' ? 'mode.tips.placingTouch' : 'mode.tips.deployingTouch') : modeTip(mode)
    ui.box({ id: 'mode', anchor: { right: GUTTER, bottom: GUTTER }, width, skin: 'panel', padding: 10, direction: 'column', align: 'stretch', gap: 6 }, () => {
      ui.text(name, { color: COLORS.team, wrap: width - 20 })
      ui.text(tip, { font: touch ? 'small' : 'body', color: COLORS.soft, wrap: width - 20 })
      ui.box({ direction: 'row', gap: 6 }, () => {
        if (ui.button('mode:cancel', { grow: 1, height: touch ? 42 : 36 }, () => {
          ui.text(t('mode.cancel'), SHADOW)
          if (!touch) key(ui, 'Esc', COLORS.gold)
        })) game.cancelMode()
        if (placement && ui.button('mode:place', { grow: 1, height: 42, skin: 'button-primary', disabled: !mode.allowed }, () => ui.text(t('mode.place'), SHADOW))) game.confirmPlacement()
        if (done && ui.button('mode:done', { grow: 1, height: touch ? 42 : 36, skin: 'button-primary' }, () => {
          ui.text(t('mode.done'), SHADOW)
          if (!touch) key(ui, 'Enter', COLORS.gold)
        })) game.finishMode()
      })
    })
  }

  /** Награды и открытия: по центру, на узком экране под верхними окнами. */
  const toastColumn = (ui: Ui, top: number, touch: boolean) => {
    const room = Math.min(ui.width - 24, touch ? 280 : 360)
    if (!rewards.length && !learned.length) return
    ui.box({ anchor: { centerX: 0, top }, direction: 'column', align: 'center', gap: 6 }, () => {
      if (rewards.length) {
        ui.box({ skin: 'gold', maxWidth: room, padding: [touch ? 4 : 10, 14], direction: 'column', gap: 4 }, () => {
          for (const { key } of touch ? rewards.slice(-1) : rewards) {
            ui.box({ direction: 'row', align: 'center', gap: 6 }, () => {
              coin(ui)
              ui.text(`+${REWARDS[key as Reward]}`, { color: COLORS.gold })
              ui.text(t(`rewards.${key as Reward}`), { ellipsis: touch })
            })
          }
        })
      }
      for (const { view, until } of touch ? learned.slice(-1) : learned) {
        const id = `learned:${view.topic}`
        const left = (until - ui.now) / (TOAST_SECONDS * 1000)
        const opens = opensOf(view)
        const click = ui.button(id, { skin: 'panel', direction: 'column', align: 'center', gap: 2, padding: [10, 16], alpha: left > 0.2 ? 1 : Math.round((0.3 + (left / 0.2) * 0.7) * 8) / 8 }, () => {
          ui.flow([t(view.trigger ? 'hud.discovered' : 'hud.researched'), ' ', { text: t(`research.${view.topic}`), color: COLORS.team }], { width: room - 32 })
          if (opens) ui.text(t('hud.opens', { list: opens }), { color: COLORS.soft, wrap: touch ? undefined : room - 32, ellipsis: touch })
          if (touch && learned.length > 1) ui.text(`+${learned.length - 1}`, { color: COLORS.dim })
        })
        ui.tip(id, t('tech.openTip'))
        if (click) techOpen = true
      }
    })
  }

  /** Подсказки по месту на карте — правее и ниже указателя, а у правого края — левее него. */
  const hoverTips = (ui: Ui, state: HudState, touch: boolean) => {
    const beside = (x: number, y: number) => (x > ui.width - 260 ? { right: ui.width - x + 16, top: y + 16 } : { left: x + 16, top: y + 16 })
    if (state.zoneHover && !state.mode) {
      const { type, grid, stock, capacity, x, y } = state.zoneHover
      const width = Math.min(280, ui.width - 16)
      const centerX = Math.max(width / 2 + 8, Math.min(ui.width - width / 2 - 8, x)) - ui.width / 2
      ui.box({ anchor: touch ? { centerX, ...(y > 180 ? { bottom: ui.height - y + 22 } : { top: y + 22 }) } : beside(x, y), width, skin: 'panel', padding: [6, 8], direction: 'column', gap: 4, passive: true }, () => {
        ui.text(t(`buildings.${type}`), SHADOW)
        ui.text(gridText(grid), { wrap: width - 16, color: grid.demand > grid.produced ? COLORS.bad : COLORS.power })
        if (capacity > 0) {
          ui.box({ direction: 'row', width: width - 16, wrap: true, gap: 4 }, () => {
            for (const { resource, amount } of stock) res(ui, resource, { amount })
            if (!stock.length) ui.text(t('hud.storesEmpty'))
          })
          ui.text(t('hud.stockTip', { capacity }), { color: COLORS.dim, wrap: width - 16 })
        }
      })
      return
    }
    if (state.hover) {
      const { hover } = state
      ui.box({ anchor: beside(hover.x, hover.y), skin: 'panel', padding: [8, 12], direction: 'column', gap: 2, passive: true }, () => {
        ui.box({ direction: 'row', align: 'center', gap: 6 }, () => {
          res(ui, hover.kind)
          ui.text(t('hud.depositTip', { name: t(`goods.${hover.kind}`) }))
          let reserve = t('hud.leftUnknown')
          if (hover.left !== null) {
            if (!hover.visible) reserve = t('hud.lastKnownReserve', { amount: hover.left })
            else reserve = hover.left > 0 ? t('hud.left', { amount: hover.left }) : t('hud.depleted')
          }
          ui.text(reserve, { color: COLORS.dim })
        })
        // Что из него выйдет и через что: руду ещё надо переработать.
        ui.text(chainOf(hover.kind), { color: COLORS.dim, wrap: 300 })
      })
    }
    if (state.pipeHover) {
      const { pipeHover } = state
      ui.box({ anchor: beside(pipeHover.x, pipeHover.y), skin: 'panel', padding: [8, 12], direction: 'row', align: 'center', gap: 6, passive: true }, () => {
        ui.text(t('hud.network', { buildings: pipeHover.buildings }))
        ui.box({ direction: 'row', align: 'center', gap: 4 }, () => {
          if (pipeHover.stock.length) for (const { resource, amount } of pipeHover.stock) res(ui, resource, { amount, color: COLORS.dim })
          else ui.text(pipeHover.capacity ? t('hud.storesEmpty') : t('hud.noStores'), { color: COLORS.dim })
        })
      })
    }
  }

  /**
   * Список игроков сервера — пока зажат Tab, и пока под ним мышь, когда Tab уже отпущен: так кнопки союза не исчезают
   * из-под руки. Ушла мышь с отпущенным Tab — уходит и он.
   */
  const rosterWindow = (ui: Ui, state: HudState, top: number, game: HudActions) => {
    overRoster = ui.within('roster')
    if (!rosterPinned && !tabHeld && !overRoster) {
      roster = false
      return
    }
    const self = state.players.find(({ own }) => own)
    const width = Math.min(460, ui.width - 24)
    ui.box({ id: 'roster', role: 'dialog', label: t('hud.rosterShort'), anchor: { centerX: 0, top: top + 12 }, width, maxHeight: Math.max(100, ui.height - top - 24), scroll: true, skin: 'panel', padding: [12, 14], direction: 'column', align: 'stretch' }, () => {
      ui.box({ padding: [0, 0, 8, 0], direction: 'row', align: 'center', justify: 'between' }, () => {
        ui.text(t('hud.roster', { online: state.players.filter(({ online }) => online).length }), { color: COLORS.dim })
        if (rosterPinned && ui.button('roster:close', { width: 36, height: 36, label: t('mode.cancel') }, () => ui.text('×', SHADOW))) roster = rosterPinned = false
      })
      for (const row of state.players) {
        const acts = allyActions(row, self)
        ui.box({ height: 1, background: 'rgb(155 185 209 / 0.15)' })
        ui.box({ direction: 'row', align: 'center', gap: 8, wrap: true, padding: [4, 0], alpha: row.own || row.online ? undefined : 0.45 }, () => {
          ui.box({ direction: 'row', gap: 8, grow: 1, wrap: true }, () => {
            ui.text(row.name, { color: row.own ? COLORS.bright : COLORS.text, ellipsis: true })
            if (row.safe) ui.text(t('hud.sheltered'), { color: COLORS.good })
            if (row.head === row.player) ui.text(t('hud.allyHead'), { color: COLORS.ally })
            if (row.relation) ui.text(t(`hud.${row.relation}`), { color: row.relation === 'ally' ? COLORS.ally : COLORS.good })
          })
          if (acts.length && (row.own || row.online)) {
            ui.box({ direction: 'row', gap: 6 }, () => {
              for (const { label, command } of acts) {
                if (ui.button(`roster:${row.player}:${label}`, { padding: [3, 8] }, () => ui.text(t(label), SHADOW))) game.say(command)
              }
            })
          }
          ui.text(row.own ? t('hud.you') : row.online ? t('hud.online') : t('hud.offline'), { color: COLORS.muted })
        })
      }
    })
  }

  return {
    get insets() {
      return insets
    },
    draw(ui, state) {
      const game = actions()
      const layout = hudLayout(ui.width, ui.height, prefs().minimap)
      const touch = game.scene.touch
      const topBase = topHeight(ui.width)
      const tools = touch && !state.editor
      const toolsHeight = tools ? ui.rect('touch:tools')?.height : 0
      const top = topBase + (toolsHeight ?? 42) + GUTTER
      const selected = state.units.length > 0 || state.building !== null
      const key = [...game.scene.selection].join(',')
      if (key !== selectionKey) {
        selectionKey = key
        if (!state.construction?.placing && !state.construction?.paving) page = 'root'
        deal = null
        ferry = null
        detail = null
      }
      const { trade } = state
      const market = page === 'sell' || page === 'buy'
      const dealing = trade && deal && market ? dealOf(trade, state.credits, page === 'buy', deal) : null
      if (market && !dealing) {
        deal = null
        // Открытая заявка остаётся на экране. За новым грузом корабль, занятый подарком, не полетит.
        if (!trade?.order && !marketAvailable(trade)) {
          page = 'root'
          detail = null
        }
      }
      slots = selected && !state.mode && !state.editor
        ? commandsOf(state, page, {
            send: (command) => game.send(command),
            place: (building) => game.place(building),
            pave: (tool) => game.pave(tool),
            route: (start) => game.route(start),
            serve: (start) => game.serve(start),
            carry: (pick) => game.carry(pick),
            patrol: (start) => game.patrol(start),
            aim: (silo) => game.aim(silo),
            deploy: (mcv) => game.deploy(mcv),
            open: (next) => {
              page = next
              deal = null
              detail = null
            },
            pick: (next) => (deal = next),
            draft: (next) => (ferry = next),
            tech: () => (techOpen = true),
          }, deal, ferry)
        : []
      toasts(state, ui.now)
      if (detail !== null && slots[detail]?.label !== detailLabel) detail = null

      // Снизу вверх: нижняя панель и то, что над ней, уведомления, сообщения, полоса, подсказки и окна.
      const draft = {
        deal: dealing && { ...dealing, buying: page === 'buy' },
        ferry,
        setAmount: (amount: number) => {
          if (deal) deal = { ...deal, amount }
        },
        confirm: () => {
          if (!trade || !dealing || dealing.amount < 1) return
          game.send({ type: page === 'buy' ? 'buy' : 'sell', port: trade.port, resource: dealing.resource, amount: dealing.amount })
          deal = null
        },
      }
      const mode = state.editor ? null : state.mode
      const modeHeight = mode ? ui.rect('mode')?.height ?? 100 : 0
      const showDetail = (next: number | null) => {
        detail = next
        detailLabel = next === null ? undefined : slots[next]?.label
      }
      const frame = floatingBar(ui, state, slots, game, draft, layout, touch, touch && game.scene.touchQueue, detail, showDetail, top, modeHeight)
      if (toolsHeight !== undefined) insets = { top, bottom: frame.bottom, right: frame.right }
      if (mode) {
        detail = null
        modeBar(ui, mode, layout.dockWidth, game, touch)
      }

      if (touch && !state.editor) touchTools(ui, state, game, topBase + 4)
      // На телефоне стоя мини-карта освобождает поле, пока она не нужна.
      const collapsed = touch && layout.portrait && !state.editor
      const side = Math.max(50, layout.minimapSide)
      const groupHeight = !touch && state.groups.length && !state.editor ? GROUP_SLOT + 12 : 0
      if (groupHeight) groups(ui, state, top, game, false)
      const mapTop = top + groupHeight
      ui.box({ id: 'map-panel', anchor: { left: GUTTER, top: mapTop }, direction: 'column', gap: 4 }, () => {
        if (collapsed && ui.button('mobile:map', { width: 96, height: 40, active: mapOpen }, () => ui.text(t('hud.map') + (mapOpen ? ' ▴' : ' ▾'), SHADOW))) {
          mapOpen = !mapOpen
          if (mapOpen) groupsOpen = false
        }
        if (!collapsed || mapOpen) minimapView(ui, side, game, touch ? game.scene : undefined)
      })
      if (touch && groupsOpen && !state.editor) groups(ui, state, mapTop + (collapsed ? 44 : side + GUTTER), game, true)
      const showSteps = !!state.steps && !state.editor && !groupsOpen && !(layout.column && selected)
      const stepsVisible = showSteps && steps(ui, state, top, game, ui.width < NARROW_WIDTH ? Math.max(collapsed ? 96 : 0, side) : 0)
      const belowSteps = top + (stepsVisible ? (ui.rect('steps')?.height ?? 44) + GUTTER : 0)
      const belowMap = mapTop + (ui.rect('map-panel')?.height ?? (collapsed ? 40 : side)) + GUTTER
      const belowTop = ui.width < NARROW_WIDTH ? Math.max(belowSteps, belowMap) : belowSteps
      if (state.alerts.length && !state.editor) alerts(ui, state, belowTop, game, touch)
      toastColumn(ui, ui.width < NARROW_WIDTH ? belowTop + (state.alerts.length ? 36 : 0) : top, touch)
      if (!state.editor) allies(ui, state, frame.bottom + 58, game)
      const chatWidth = !layout.portrait && selected ? Math.max(150, ui.width - layout.dockWidth - (layout.beside && !layout.column ? layout.selectionWidth : 0) - 3 * GUTTER) : undefined
      chat.draw(ui, state, GUTTER, layout.portrait ? frame.bottom + GUTTER : GUTTER, touch, chatWidth)
      topBar(ui, state, techOpen, toggleTech, touch)
      const slot = detail === null ? null : slots[detail]
      if (detail !== null && slot && !mode) commandDetails(ui, slot, detail, state.stock?.items ?? [], touch, () => { detail = null })
      hoverTips(ui, state, touch)
      if (roster && state.players.length) rosterWindow(ui, state, top, game)
      if (state.truckMenu && state.haul) truckWindow(ui, state, game)
      if (techOpen && !state.editor && techWindow(ui, state.tech, top, (command) => game.send(command.type === 'research' && touch && game.scene.touchQueue ? { ...command, front: true } : command))) techOpen = false
    },
    destroy() {
      chat.destroy()
      window.removeEventListener('keydown', onKey, true)
      window.removeEventListener('keyup', onKeyUp)
      window.removeEventListener('blur', clear)
      window.removeEventListener('pointerdown', onWorldDown)
      document.removeEventListener('visibilitychange', onHidden)
    },
  }
}
