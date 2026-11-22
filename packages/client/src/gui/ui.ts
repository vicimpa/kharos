import type { SkinName } from '../ui/skin'
import { textWidth, type FontName } from './text'
import { fraction, layoutPanel, makeBox, positionTooltip, type Anchor, type BoxStyle, type FieldOptions, type GuiLeaf, type GuiNode, type RangeOptions, type Rect } from './boxLayout'
import { reconcile, type Mounted } from './domPanel'

export type { Anchor, BoxStyle, FieldOptions, RangeOptions, Rect } from './boxLayout'

export interface TextStyle {
  font?: FontName
  color?: string
  /** Тень текста этим цветом правее и ниже — как text-shadow у страницы. */
  shadow?: string
  /** На сколько пикселей тень сдвинута: у кнопок и подписей — на один, у крупного и у чата — на два. */
  lift?: number
  /**
   * Перенос по словам: true — в ширину, что даёт родитель, число — не шире него (и не шире родителя). Строка
   * становится столбцом строк.
   */
  wrap?: number | true
  /** Не влезает в ширину родителя — сокращается многоточием. */
  ellipsis?: boolean
}

/** Кусок строки с переносом: текст своим цветом или картинка (значок груза) — с подсказкой, если дан id. */
export type Run = string | { text: string; color?: string } | { image: CanvasImageSource; width: number; height: number; tip?: string; id?: string }

/** Щелчок по узлу: какой кнопкой и с какими клавишами. Долгое нажатие пальцем — правая кнопка с long. */
export interface Click {
  button: number
  shift: boolean
  ctrl: boolean
  alt: boolean
  meta: boolean
  long: boolean
}

/** Поле ввода: что набрано и что нажали в нём за кадр. */
export interface Field {
  value: string
  focused: boolean
  /** Enter, Escape, Tab, ArrowUp, ArrowDown и Blur (фокус ушёл) — их поле не берёт себе, а отдаёт панели. */
  keys: string[]
}

/** Через сколько мс наведения появляется подсказка. */
const TIP_DELAY = 350
/** Сколько мс держать палец, чтобы нажатие стало долгим (правым щелчком). */
const HOLD_MS = 500
/** Насколько можно сдвинуть палец, чтобы нажатие осталось нажатием, а не протяжкой. */
const HOLD_SLOP = 8
/** Ширина подсказки, дальше строки переносятся. */
const TIP_WIDTH = 320

/** Звуковой слой слушает это событие при нажатии и наведении. */
export const GUI_PRESS = 'kharos:gui-press'
export interface GuiPress {
  disabled: boolean
  group: boolean
  hover: boolean
}
const sound = (detail: GuiPress) => window.dispatchEvent(new CustomEvent<GuiPress>(GUI_PRESS, { detail }))

export interface Ui {
  /** Размер экрана в пикселях CSS: по нему панели выбирают раскладку (узкий экран — в два ряда). */
  readonly width: number
  readonly height: number
  /** Указатель в пикселях CSS; inside — над холстом. */
  readonly pointer: { x: number; y: number; inside: boolean }
  /** Время кадра интерфейса, мс по performance.now: для гаснущего и мигающего. */
  readonly now: number
  /** Узел с детьми: вызовы внутри children — его дети. На верхнем уровне это корневая панель (см. anchor). */
  box(style: BoxStyle, children?: () => void): void
  text(text: string, style?: TextStyle): void
  /** Строка из текста и значков с переносом в width: так пишутся подсказки панели сведений. */
  flow(runs: Run[], style: TextStyle & { width: number }): void
  image(image: CanvasImageSource, width: number, height: number, options?: { smooth?: boolean; live?: boolean }): void
  /** Пустое место; grow — растягивается на свободное место ряда. */
  space(width?: number, height?: number, grow?: number): void
  /**
   * Кнопка: узел с рамкой кнопки, сменой рамки при наведении и нажатии. Возвращает щелчок (или null) в кадре после
   * него. Основное действие приходит с левой кнопки, Enter или пробела. Правый щелчок и удержание — через clicked.
   * progress — доля заполнения полосы у нижнего края кнопки, вне раскладки.
   */
  button(id: string, style: BoxStyle & { active?: boolean; disabled?: boolean; group?: boolean; progress?: number }, children: () => void): Click | null
  /** Щелчок по узлу с id за прошедший кадр — любой кнопкой. */
  clicked(id: string): Click | null
  /** Указатель над узлом id (по месту прошлого кадра) — и ничто не лежит поверх. */
  hovered(id: string): boolean
  /** Указатель над узлом id или над чем-то внутри него. */
  within(id: string): boolean
  /** Левая кнопка зажата на узле id: где указатель в нём сейчас (доли ширины и высоты от 0 до 1), иначе null. */
  held(id: string): { u: number; v: number; click: Click } | null
  /** Подсказка узла id у указателя (или по anchor) — строкой или своими узлами; появляется, когда указатель задержался. */
  tip(id: string, content: string | (() => void), anchor?: Anchor): void
  input(id: string, value: string, options: FieldOptions): Field
  range(id: string, value: number, options: RangeOptions): number
  checkbox(id: string, value: boolean, label: string, disabled: boolean): boolean
  /** Место узла id по прошлому кадру. */
  rect(id: string): Rect | null
}

export interface Gui {
  frame(width: number, height: number, build: (ui: Ui) => void): void
  /** Лежит ли в точке (пиксели CSS) панель интерфейса: управление миром такие нажатия не берёт. */
  covers(x: number, y: number): boolean
  /** Был ли ввод с прошлого кадра интерфейса: тогда кадр стоит построить сразу, не дожидаясь срока. */
  readonly touched: boolean
  /** В поле ввода набирают текст: клавиши игре не достаются. */
  readonly typing: boolean
  destroy(): void
}

const modifiers = (event: MouseEvent, button: number, long = false): Click => ({ button, shift: event.shiftKey, ctrl: event.ctrlKey, alt: event.altKey, meta: event.metaKey, long })
const ownId = (element: EventTarget | null) => element instanceof Element ? element.closest<HTMLElement>('[data-ui-id]') : null

/** Интерфейс над игровым холстом. Кнопки, текст, поля и прокручиваемые области принадлежат DOM. */
export function createGui(root: HTMLElement, refresh: () => void): Gui {
  const layer = document.createElement('div')
  layer.className = 'kharos-ui'
  root.append(layer)
  let mounted: Mounted[] = []
  let elements = new Map<string, HTMLElement>()
  let pressing: { id: string; pointer: number; x: number; y: number; click: Click; moved: boolean; long: boolean; timer?: ReturnType<typeof setTimeout> } | null = null
  let ignored: string | null = null
  const clicks = new Map<string, Click>()
  const changes = new Map<string, boolean | number>()
  const keys = new Map<string, string[]>()
  let edits = new Map<string, { model: string; value: string }>()
  const draggables = new Set<string>()
  let buttons = new Map<string, NonNullable<GuiNode['button']>>()
  const pointer = { x: 0, y: 0, inside: false }
  let over: string | null = null
  let since = 0
  let touch = false
  let touched = true
  let composing: HTMLInputElement | null = null
  const typing = () => document.activeElement instanceof HTMLInputElement && document.activeElement.classList.contains('kharos-ui-input') && layer.contains(document.activeElement)
  const targetAt = (x: number, y: number) => document.elementFromPoint(x, y)
  const targetInLayer = (target: EventTarget | null) => target instanceof Element && target !== layer && layer.contains(target)
  const rectOf = (id: string): Rect | null => {
    const element = elements.get(id)
    if (!element) return null
    const rect = element.getBoundingClientRect()
    const frame = layer.getBoundingClientRect()
    return { x: rect.x - frame.x, y: rect.y - frame.y, width: rect.width, height: rect.height }
  }

  const queueKey = (field: HTMLInputElement, key: string) => {
    const id = field.dataset.uiId
    if (!id) return
    const pending = keys.get(id) ?? []
    pending.push(key)
    keys.set(id, pending)
    touched = true
  }
  const updatePointer = (event: PointerEvent) => {
    if (pressing && pressing.pointer !== event.pointerId) return
    const inside = targetInLayer(event.target) || (!!pressing && targetInLayer(targetAt(event.clientX, event.clientY)))
    if (!pointer.inside && !inside && !pressing) return
    const { x, y } = layer.getBoundingClientRect()
    if (pointer.inside || inside || pressing) touched = true
    pointer.x = event.clientX - x
    pointer.y = event.clientY - y
    pointer.inside = inside
    touch = event.pointerType === 'touch'
    if (!pressing) return
    if (Math.hypot(pointer.x - pressing.x, pointer.y - pressing.y) > HOLD_SLOP) {
      pressing.moved = true
      clearTimeout(pressing.timer)
    }
  }
  const cancel = () => {
    if (!pressing) return
    clearTimeout(pressing.timer)
    pressing = null
    touched = true
  }
  const interrupt = () => {
    if (!pressing) return
    // Браузер может прислать click после возвращения окна, когда исходное нажатие уже отменено.
    ignored = pressing.id
    cancel()
  }
  const hidden = () => { if (document.hidden) interrupt() }
  const pointerCancel = (event: PointerEvent) => {
    if (pressing?.pointer === event.pointerId) interrupt()
  }
  const secondTouch = (event: PointerEvent) => {
    if (event.pointerType !== 'touch' || event.isPrimary || !pressing) return
    interrupt()
  }
  const down = (event: PointerEvent) => {
    if (event.pointerType === 'touch' && !event.isPrimary) return
    if (pressing && pressing.pointer !== event.pointerId) return
    const control = ownId(event.target)
    if (!control?.dataset.uiId || !targetInLayer(control)) return
    updatePointer(event)
    cancel()
    ignored = null
    const id = control.dataset.uiId
    const press = { id, pointer: event.pointerId, x: pointer.x, y: pointer.y, click: modifiers(event, event.button), moved: false, long: false, timer: undefined as ReturnType<typeof setTimeout> | undefined }
    pressing = press
    if (event.button !== 0) return
    if (draggables.has(id)) control.setPointerCapture(event.pointerId)
    if (touch && (buttons.has(id) || draggables.has(id))) {
      press.timer = setTimeout(() => {
        press.long = true
        if (!draggables.has(id)) clicks.set(id, { ...press.click, button: 2, long: true })
        refresh()
      }, HOLD_MS)
    }
  }
  const up = (event: PointerEvent) => {
    if (!pressing || event.pointerId !== pressing.pointer) return
    updatePointer(event)
    const { id, moved, long, click: action } = pressing
    if (long || (touch && moved)) ignored = id
    cancel()
    if ((action.button === 2 || (long && draggables.has(id))) && !moved && ownId(targetAt(event.clientX, event.clientY))?.dataset.uiId === id) {
      clicks.set(id, modifiers(event, 2, long))
      refresh()
    }
  }
  const click = (event: MouseEvent) => {
    const control = ownId(event.target)
    const id = control?.dataset.uiId
    if (!id || control instanceof HTMLInputElement) return
    if (ignored === id && event.detail !== 0) return
    const button = buttons.get(id)
    if (button) sound({ ...button, hover: false })
    if (button?.disabled) return
    clicks.set(id, modifiers(event, 0))
    refresh()
  }
  const context = (event: MouseEvent) => { if (!typing()) event.preventDefault() }
  const keepFocus = (event: MouseEvent) => {
    if (typing() && event.target instanceof Element && !(event.target instanceof HTMLInputElement) && event.target.closest('[data-ui-keep-focus]')) event.preventDefault()
  }
  const keydown = (event: KeyboardEvent) => {
    const field = event.target
    if (field instanceof HTMLButtonElement && (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10'))) {
      const id = field.dataset.uiId
      if (!id) return
      event.preventDefault()
      event.stopPropagation()
      clicks.set(id, { button: 2, shift: false, alt: false, ctrl: false, meta: false, long: false })
      refresh()
      return
    }
    if (!(field instanceof HTMLInputElement)) return
    event.stopPropagation()
    if (event.isComposing || event.keyCode === 229) return
    const chat = field.dataset.uiId === 'chat:input'
    if (event.key === 'Enter' || event.key === 'Escape' || (chat && ['Tab', 'ArrowUp', 'ArrowDown'].includes(event.key))) {
      event.preventDefault()
      queueKey(field, event.key)
      refresh()
    }
  }
  const blur = (event: FocusEvent) => {
    if (event.target instanceof HTMLInputElement) queueKey(event.target, 'Blur')
  }

  layer.addEventListener('pointerdown', down)
  layer.addEventListener('click', click)
  layer.addEventListener('contextmenu', context)
  layer.addEventListener('mousedown', keepFocus)
  layer.addEventListener('keydown', keydown)
  layer.addEventListener('focusout', blur)
  layer.addEventListener('input', (event) => {
    touched = true
    const field = event.target
    if (!(field instanceof HTMLInputElement) || !field.dataset.uiId) return
    if (field.type === 'checkbox') changes.set(field.dataset.uiId, field.checked)
    else if (field.type === 'range') changes.set(field.dataset.uiId, field.valueAsNumber)
    else return
    refresh()
  })
  layer.addEventListener('compositionstart', (event) => {
    if (event.target instanceof HTMLInputElement) composing = event.target
  })
  layer.addEventListener('compositionend', () => { composing = null; touched = true })
  window.addEventListener('pointermove', updatePointer)
  window.addEventListener('pointerdown', secondTouch, true)
  window.addEventListener('pointerup', up)
  window.addEventListener('pointercancel', pointerCancel)
  window.addEventListener('blur', interrupt)
  document.addEventListener('visibilitychange', hidden)

  return {
    covers(x, y) {
      const rect = layer.getBoundingClientRect()
      return targetInLayer(targetAt(x + rect.x, y + rect.y))
    },
    get touched() { return touched },
    get typing() { return typing() },
    frame(width, height, build) {
      touched = false
      const now = performance.now()
      const top: GuiNode[] = []
      const stack: GuiNode[] = []
      const tips: { content: string | (() => void); anchor?: Anchor }[] = []
      const frameClicks = new Map(clicks)
      clicks.clear()
      const frameChanges = new Map(changes)
      changes.clear()
      const frameKeys = new Map(keys)
      keys.clear()
      const origin = layer.getBoundingClientRect()
      const under = pointer.inside ? targetAt(pointer.x + origin.x, pointer.y + origin.y) : null
      const hit = targetInLayer(under) ? ownId(under) : null
      const overId = !touch ? hit?.dataset.uiId ?? null : null
      if (overId !== over) {
        over = overId
        since = now
        const button = overId && buttons.get(overId)
        if (button && !button.disabled) sound({ ...button, hover: true })
      }
      const nextButtons = new Map<string, NonNullable<GuiNode['button']>>()
      const nextEdits = new Map<string, { model: string; value: string }>()
      draggables.clear()
      let focus: string | null = null
      const add = (node: GuiNode) => (stack.length ? stack[stack.length - 1].children : top).push(node)
      const textLeaf = (text: string, style: TextStyle = {}): GuiLeaf => ({ kind: 'text', text, font: style.font ?? 'body', color: style.color ?? '#d6e6f5', shadow: style.shadow, lift: style.lift ?? 1, wrap: style.wrap, ellipsis: style.ellipsis, lines: [text] })
      const withChildren = (node: GuiNode, children?: () => void) => {
        add(node)
        if (!children) return
        stack.push(node)
        children()
        stack.pop()
      }
      const label = () => {
        for (let i = stack.length - 1; i >= 0; i--) {
          if (stack[i].style.label) return stack[i].style.label
        }
      }
      const ui: Ui = {
        width,
        height,
        pointer: { ...pointer },
        now,
        box(style, children) {
          withChildren(makeBox(style), children)
        },
        text(text, style = {}) {
          add(makeBox({}, textLeaf(text, style)))
        },
        flow(runs, style) {
          // Куски — словами и значками; строка переносится, когда следующий кусок не влезает в ширину.
          const font = style.font ?? 'body'
          const pieces: { width: number; build: () => void; space: boolean }[] = []
          for (const run of runs) {
            if (typeof run === 'object' && 'image' in run) {
              const { image, width: w, height: h, tip, id } = run
              pieces.push({
                width: w,
                space: false,
                build: () => {
                  if (!id) return ui.image(image, w, h)
                  ui.box({ id }, () => ui.image(image, w, h))
                  if (tip) ui.tip(id, tip)
                },
              })
              continue
            }
            const text = typeof run === 'string' ? run : run.text
            const color = typeof run === 'string' ? style.color : (run.color ?? style.color)
            for (const word of text.split(/(\s+)/)) {
              if (!word) continue
              const space = /^\s+$/.test(word)
              const shown = space ? ' ' : word
              pieces.push({ width: textWidth(font, shown), space, build: () => add(makeBox({}, textLeaf(shown, { font, color, shadow: style.shadow, lift: style.lift }))) })
            }
          }
          const lines: (typeof pieces)[] = [[]]
          let used = 0
          for (const piece of pieces) {
            const line = lines[lines.length - 1]
            if (piece.space && !line.length) continue
            if (used + piece.width > style.width && line.length && !piece.space) {
              while (line.length && line[line.length - 1].space) line.pop()
              lines.push([piece])
              used = piece.width
            } else {
              line.push(piece)
              used += piece.width
            }
          }
          ui.box({ direction: 'column' }, () => {
            for (const line of lines) ui.box({ direction: 'row', align: 'center' }, () => line.forEach((piece) => piece.build()))
          })
        },
        image(image, width, height, options = {}) {
          add(makeBox({}, { kind: 'image', image, width, height, smooth: options.smooth ?? false, live: options.live ?? false }))
        },
        space(width = 0, height = 0, grow) {
          add(makeBox({ width, height, grow }, { kind: 'space' }))
        },

        button(id, { active, disabled, group, progress, ...style }, children) {
          const info = {
            active: !!active, disabled: !!disabled, group: group ?? false,
            progress: progress !== undefined && Number.isFinite(progress) ? fraction(progress) : undefined,
          }
          nextButtons.set(id, info)
          const hover = !disabled && overId === id
          const held = !disabled && pressing?.id === id
          const primary = style.skin === 'button-primary'
          const skin: SkinName = disabled ? 'button-disabled' : active || held ? 'button-active' : hover ? (primary ? 'button-primary-hover' : 'button-hover') : (style.skin ?? 'button')
          const node = makeBox({ direction: 'row', align: 'center', justify: 'center', padding: [4, 10], gap: 6, ...style, id, skin })
          node.button = info
          withChildren(node, children)
          const action = frameClicks.get(id)
          return !disabled && action?.button === 0 ? action : null
        },
        clicked: (id) => frameClicks.get(id) ?? null,
        hovered: (id) => overId === id,
        within(id) {
          const ancestor = elements.get(id)
          return !!ancestor && !!under && ancestor.contains(under)
        },
        held(id) {
          draggables.add(id)
          if (pressing?.id !== id || pressing.click.button !== 0 || (touch && !pressing.moved)) return null
          const rect = rectOf(id)
          if (!rect || !rect.width || !rect.height) return null
          return { u: fraction((pointer.x - rect.x) / rect.width), v: fraction((pointer.y - rect.y) / rect.height), click: pressing.click }
        },
        tip(id, content, anchor) {
          if (overId !== id || !content || pressing) return
          if (now - since >= TIP_DELAY) tips.push({ content, anchor })
          else touched = true
        },
        input(id, value, options) {
          const field = elements.get(id)
          const focused = field instanceof HTMLInputElement && document.activeElement === field
          const previous = edits.get(id)
          const fieldKeys = frameKeys.get(id) ?? []
          // Поле, которое применяют по Enter или после потери фокуса, хранит черновик отдельно от модели.
          const draft = previous && (focused || fieldKeys.includes('Blur')) && previous.model === value ? previous.value : value
          const edited = field instanceof HTMLInputElement && field.value !== previous?.value ? field.value : draft
          const clean = options.digits && field !== composing ? edited.replace(/\D+/g, '') : edited
          const next = options.maxLength && field !== composing ? clean.slice(0, options.maxLength) : clean
          if (options.focus && !focused) focus = id
          const look = options.background ? { background: options.background, outline: options.outline } : { skin: 'well' as const, outline: options.outline }
          add(makeBox({ id, label: options.label ?? label(), width: options.width, grow: options.width === undefined ? 1 : undefined, minWidth: 40, height: 32, ...look }, { kind: 'input', options, value: next }))
          nextEdits.set(id, { model: value, value: next })
          return { value: next, focused, keys: fieldKeys }
        },
        range(id, value, options) {
          const change = frameChanges.get(id)
          const next = typeof change === 'number' && Number.isFinite(change) && !options.disabled ? change : value
          add(makeBox({ id, label: label() ?? id, width: options.width, height: 24 }, { kind: 'range', value: next, options }))
          return next
        },
        checkbox(id, value, label, disabled) {
          const change = frameChanges.get(id)
          const checked = typeof change === 'boolean' && !disabled ? change : value
          add(makeBox({ id, label, width: 20, height: 20 }, { kind: 'checkbox', checked, disabled }))
          return checked
        },
        rect: rectOf,
      }
      build(ui)

      for (const tip of tips.slice(-1)) {
        const node = makeBox({ direction: 'column', gap: 2, padding: [6, 10], skin: 'panel', passive: true, maxHeight: height - 16, clip: true })
        stack.push(node)
        if (typeof tip.content === 'string') ui.text(tip.content, { wrap: TIP_WIDTH })
        else tip.content()
        stack.pop()
        positionTooltip(node, width, height, pointer, tip.anchor)
        top.push(node)
      }
      for (const node of top) layoutPanel(node, width, height)
      buttons = nextButtons
      edits = nextEdits
      const index = new Map<string, HTMLElement>()
      mounted = reconcile(layer, mounted, top, { x: 0, y: 0, width, height }, true, index, composing)
      elements = index
      if (focus) elements.get(focus)?.focus({ preventScroll: true })
    },
    destroy() {
      cancel()
      layer.remove()
      window.removeEventListener('pointermove', updatePointer)
      window.removeEventListener('pointerdown', secondTouch, true)
      window.removeEventListener('pointerup', up)
      window.removeEventListener('pointercancel', pointerCancel)
      window.removeEventListener('blur', interrupt)
      document.removeEventListener('visibilitychange', hidden)
    },
  }
}
