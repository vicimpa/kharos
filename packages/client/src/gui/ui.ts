// Панели описывают своё состояние каждый кадр. Раскладка общая для экранов, а браузер получает
// обычные DOM-элементы со своим фокусом, выделением текста, прокруткой и вводом.

import type { SkinName } from '../ui/skin'
import { FONTS, clipText, textWidth, wrapText, type FontName } from './text'

/** Место на экране в пикселях CSS: отсчёт от левого верхнего угла холста. */
export interface Rect {
  x: number
  y: number
  width: number
  height: number
}

/** Привязка корневой панели к краям экрана: заданы left и right — панель растягивается между ними. */
export interface Anchor {
  left?: number
  right?: number
  top?: number
  bottom?: number
  /** По середине экрана по горизонтали — со сдвигом на столько. */
  centerX?: number
  /** По середине экрана по вертикали — со сдвигом на столько. */
  centerY?: number
}

/** Как узел раскладывает детей и как выглядит сам. */
export interface BoxStyle {
  /** Номер для ввода: по нему узнаётся наведение и нажатие, и он должен быть одним и тем же от кадра к кадру. */
  id?: string
  /** row и column — дети друг за другом; stack — друг на друге, каждый по своему self (значок поверх портрета). */
  direction?: 'row' | 'column' | 'stack'
  /** Место ребёнка в стопке (stack): по горизонтали и по вертикали. */
  self?: ['start' | 'center' | 'end', 'start' | 'center' | 'end']
  gap?: number
  /** Отступ внутри: одно число на все стороны, [сверху и снизу, слева и справа] или [сверху, справа, снизу, слева]. */
  padding?: number | [number, number] | [number, number, number, number]
  /** Выравнивание детей поперёк: stretch тянет их на всю ширину (высоту) узла. */
  align?: 'start' | 'center' | 'end' | 'stretch'
  /** Расстановка детей вдоль: between — крайние к краям, остальные поровну между. */
  justify?: 'start' | 'center' | 'end' | 'between'
  width?: number
  height?: number
  minWidth?: number
  maxWidth?: number
  minHeight?: number
  /** Предел высоты: содержимое выше него прокручивается (с scroll) или обрезается. */
  maxHeight?: number
  /** Доля свободного места вдоль родителя, которую забирает узел. */
  grow?: number
  /** В тесном ряду узел уступает место — его текст переносится или сокращается (растущий уступает и без этого). */
  shrink?: boolean
  /** Ряд, которому тесно, переносит детей на следующие строки (промежуток между строками — тот же gap). */
  wrap?: boolean
  /** Рамка скина девятью частями — как border-image у страницы. */
  skin?: SkinName
  background?: string
  /** Обводка цветом внутри рамки — подсветка подсказок «Первых шагов» и новых кнопок. */
  outline?: string
  /** Прозрачность узла с детьми: гаснущий чат. */
  alpha?: number
  /** Обрезать детей по своему месту. */
  clip?: boolean
  /** Прокрутка колесом по вертикали (нужен id): содержимое выше узла ездит внутри него. end — держаться низа (чат). */
  scroll?: boolean | 'end'
  /** Только у корневых панелей: где они стоят на экране. */
  anchor?: Anchor
  /** Корневая панель, сквозь которую нажатия проходят в мир: подсказки у указателя, уведомления о наградах. */
  passive?: boolean
  /** Нажатие сюда не снимает фокус с поля ввода: подсказки дополнения под строкой чата. */
  keepFocus?: boolean
  /** Имя элемента для вспомогательных технологий. */
  label?: string
  role?: 'dialog' | 'region'
  /** Связь обычной подписи с DOM-полем управления. */
  forControl?: string
}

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

export interface FieldOptions {
  /** Ширина поля; без неё поле растёт на свободное место ряда (или тянется на ширину столбца со stretch). */
  width?: number
  placeholder?: string
  password?: boolean
  maxLength?: number
  /** Только цифры: количество в сделке. */
  digits?: boolean
  /** Поле получает фокус в этом кадре — так чат открывается по Enter. */
  focus?: boolean
  /** Вместо утопленной рамки — заливка этим цветом: строка чата. */
  background?: string
  /** Обводка поля: строка чата администратора. */
  outline?: string
  /** Цвет текста. */
  color?: string
  label?: string
}

export interface RangeOptions {
  min: number
  max: number
  step: number
  width: number
  disabled?: boolean
}

type Leaf =
  | { kind: 'text'; text: string; font: FontName; color: string; shadow?: string; lift: number; wrap?: number | true; ellipsis?: boolean; lines: string[] }
  | { kind: 'image'; image: CanvasImageSource; width: number; height: number; smooth: boolean; live: boolean }
  | { kind: 'space' }
  | { kind: 'input'; value: string; options: FieldOptions }
  | { kind: 'range'; value: number; options: RangeOptions }
  | { kind: 'checkbox'; checked: boolean; disabled: boolean }

interface Node {
  style: BoxStyle
  leaf: Leaf | null
  children: Node[]
  /** Желаемый размер — считается при раскладке. */
  want: { width: number; height: number }
  rect: Rect
  /** Высота содержимого с отступами — у прокручиваемого узла она больше его самого. */
  content: number
  /** Строки ряда с переносом (wrap): дети по строкам. */
  lines?: Node[][]
  button?: { active: boolean; disabled: boolean; group: boolean; progress?: number }
}

/** Через сколько мс наведения появляется подсказка. */
const TIP_DELAY = 350
/** Сколько мс держать палец, чтобы нажатие стало долгим (правым щелчком). */
const HOLD_MS = 500
/** Насколько можно сдвинуть палец, чтобы нажатие осталось нажатием, а не протяжкой. */
const HOLD_SLOP = 8
/** Толщина обводки подсказки в пикселях CSS. */
const OUTLINE = 3
/** Ширина подсказки, дальше строки переносятся. */
const TIP_WIDTH = 320

/**
 * Событие окна: кнопку интерфейса нажали или навели на неё. Звук слушает его (interfaceSounds.ts) — так ему не нужно
 * знать о кнопках, а им о звуке. group — кнопка открывает раздел; hover — только навели.
 */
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
  /** Строка текста (или столбец строк — с wrap или переводами строки). */
  text(text: string, style?: TextStyle): void
  /** Строка из текста и значков с переносом в width: так пишутся подсказки панели сведений. */
  flow(runs: Run[], style: TextStyle & { width: number }): void
  /** Картинка: холст или изображение в размер width × height. smooth — сглаживать; live — она меняется сама. */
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
  /** Поле ввода. */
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

/** Отступы узла: сверху, справа, снизу, слева. */
function pads(style: BoxStyle): [number, number, number, number] {
  const { padding } = style
  if (typeof padding === 'number') return [padding, padding, padding, padding]
  if (!padding) return [0, 0, 0, 0]
  if (padding.length === 2) return [padding[0], padding[1], padding[0], padding[1]]
  return padding
}

const clamp = (value: number, min = 0, max = Infinity) => Math.max(min, Math.min(max, value))

/** Узел уступает место в тесном ряду: его ширина не задана, а текст умеет переноситься или сокращаться. */
const yields = (node: Node) => node.style.width === undefined && (!!node.style.grow || !!node.style.shrink || (node.leaf?.kind === 'text' && (!!node.leaf.wrap || !!node.leaf.ellipsis)))

/**
 * Желаемый размер узла: заданный стилем или набранный детьми (или содержимым листа). room — сколько места по ширине
 * даёт родитель: в него переносится и сокращается текст, а тесный ряд делит его между уступчивыми детьми. column —
 * родитель кладёт детей столбцом: растущий прокручиваемый узел тогда высоты под содержимое не просит.
 */
function measure(node: Node, room = Infinity, column = false): { width: number; height: number } {
  const { style, leaf } = node
  const [top, right, bottom, left] = pads(style)
  const inner = Math.max(0, Math.min(style.width ?? room, style.maxWidth ?? Infinity) - left - right)
  let width = 0
  let height = 0
  if (leaf?.kind === 'text') {
    const lift = leaf.shadow ? leaf.lift : 0
    const space = Math.max(1, (leaf.wrap === true ? inner : Math.min(leaf.wrap ?? Infinity, inner)) - lift)
    leaf.lines = leaf.text.split('\n').flatMap((line) => (leaf.wrap ? wrapText(leaf.font, line, space) : [line]))
    if (leaf.ellipsis) leaf.lines = leaf.lines.map((line) => clipText(leaf.font, line, Math.max(1, inner - lift)))
    width = leaf.lines.reduce((most, line) => Math.max(most, textWidth(leaf.font, line)), 0) + lift
    height = FONTS[leaf.font].line * leaf.lines.length
  } else if (leaf?.kind === 'image') {
    width = leaf.width
    height = leaf.height
  } else if (leaf?.kind === 'input') {
    width = 40
    height = 28
  } else if (style.direction === 'stack') {
    const sizes = node.children.map((child) => measure(child, inner))
    width = sizes.reduce((most, size) => Math.max(most, size.width), 0)
    height = sizes.reduce((most, size) => Math.max(most, size.height), 0)
  } else {
    const row = style.direction === 'row'
    const gap = style.gap ?? 0
    const gaps = gap * Math.max(0, node.children.length - 1)
    let sizes = node.children.map((child) => measure(child, inner, !row))
    node.lines = undefined
    if (row && style.wrap && sizes.reduce((sum, size) => sum + size.width, 0) + gaps > inner) {
      // Перенос: дети по порядку, пока строка влезает в ширину.
      const lines: Node[][] = [[]]
      let used = 0
      for (const child of node.children) {
        const line = lines[lines.length - 1]
        if (line.length && used + gap + child.want.width > inner) {
          lines.push([child])
          used = child.want.width
        } else {
          line.push(child)
          used += (line.length > 1 ? gap : 0) + child.want.width
        }
      }
      node.lines = lines
      const widthOf = (line: Node[]) => line.reduce((sum, child) => sum + child.want.width, 0) + gap * (line.length - 1)
      const heightOf = (line: Node[]) => line.reduce((most, child) => Math.max(most, child.want.height), 0)
      width = Math.max(...lines.map(widthOf))
      height = lines.reduce((sum, line) => sum + heightOf(line), 0) + gap * (lines.length - 1)
      sizes = []
    }
    // Тесный ряд: уступчивые дети делят оставшееся место — узкие берут своё, остальное поровну — и меряются заново.
    const total = sizes.reduce((sum, size) => sum + size.width, 0) + gaps
    if (row && total > inner && !node.lines) {
      const flexible = node.children.filter(yields).sort((a, b) => a.want.width - b.want.width)
      let free = inner - total + flexible.reduce((sum, child) => sum + child.want.width, 0)
      flexible.forEach((child, index) => {
        const share = Math.max(0, free / (flexible.length - index))
        if (child.want.width > share) measure(child, share, false)
        free -= child.want.width
      })
      if (flexible.length) sizes = node.children.map((child) => child.want)
    }
    if (!node.lines) {
      const along = sizes.reduce((sum, size) => sum + (row ? size.width : size.height), 0) + gaps
      const across = sizes.reduce((most, size) => Math.max(most, row ? size.height : size.width), 0)
      width = row ? along : across
      height = row ? across : along
    }
  }
  node.content = height + top + bottom
  width = clamp(style.width ?? width + left + right, style.minWidth ?? 0, style.maxWidth)
  // Прокручиваемый растущий узел места под содержимое не просит: сколько дадут, столько и покажет.
  const fill = style.scroll && style.grow && column ? (style.minHeight ?? 0) : height + top + bottom
  height = clamp(style.height ?? fill, style.minHeight ?? 0, style.maxHeight)
  node.want = { width, height }
  return node.want
}

/**
 * Ставит детей узла на места: вдоль — по порядку с промежутком, свободное место — растущим; поперёк — выравнивание.
 * Столбцу не хватает высоты — уступают прокручиваемые дети: тело окна выше экрана прокручивается.
 */
function place(node: Node, rect: Rect) {
  node.rect = { x: Math.round(rect.x), y: Math.round(rect.y), width: Math.round(rect.width), height: Math.round(rect.height) }
  const { style, children } = node
  if (!children.length) return
  const row = style.direction === 'row'
  const [top, right, bottom, left] = pads(style)
  const inner = { x: node.rect.x + left, y: node.rect.y + top, width: node.rect.width - left - right, height: node.rect.height - top - bottom }
  // Дети прокручиваемого узла лежат в координатах всего содержимого; смещение делает браузер.
  if (style.scroll) inner.height = Math.max(inner.height, node.content - top - bottom)
  if (style.direction === 'stack') {
    const at = (where: string | undefined, room: number, want: number) => (where === 'center' ? (room - want) / 2 : where === 'end' ? room - want : 0)
    for (const child of children) {
      const [horizontal, vertical] = child.style.self ?? ['start', 'start']
      const w = child.style.grow ? inner.width : child.want.width
      const h = child.style.grow ? inner.height : child.want.height
      place(child, { x: inner.x + at(horizontal, inner.width, w), y: inner.y + at(vertical, inner.height, h), width: w, height: h })
    }
    return
  }
  const gap = style.gap ?? 0
  if (node.lines) {
    // Ряд с переносом: каждая строка — свой ряд во всю ширину, строки — столбцом.
    let y = inner.y
    for (const line of node.lines) {
      const height = line.reduce((most, child) => Math.max(most, child.want.height), 0)
      const part: Node = { ...node, style: { ...style, wrap: false, padding: 0, scroll: false }, children: line, lines: undefined }
      place(part, { x: inner.x, y, width: inner.width, height })
      y += height + gap
    }
    return
  }
  const room = row ? inner.width : inner.height
  const sizes = children.map((child) => (row ? child.want.width : child.want.height))
  // Столбцу не хватает высоты — прокручиваемые дети отдают свою сверх minHeight.
  let short = sizes.reduce((sum, size) => sum + size, 0) + gap * (children.length - 1) - room
  if (!row) {
    children.forEach((child, index) => {
      if (short <= 0 || !child.style.scroll) return
      const cut = Math.min(short, Math.max(0, sizes[index] - (child.style.minHeight ?? 0)))
      sizes[index] -= cut
      short -= cut
    })
  }
  // Зазор бывает и отрицательным: ребёнок крупнее родителя выступает за него — с end вверх (мини-карта над панелью).
  const slack = -short
  const free = Math.max(0, slack)
  const grows = children.reduce((sum, child) => sum + (child.style.grow ?? 0), 0)
  let offset = 0
  let spacing = gap
  if (!grows) {
    // По середине — только пока влезает (safe center у страницы): не влезшее уходит вниз, а не за верх.
    if (style.justify === 'center') offset = free / 2
    else if (style.justify === 'end') offset = slack
    else if (style.justify === 'between' && children.length > 1) spacing = gap + free / (children.length - 1)
  }
  let along = (row ? inner.x : inner.y) + offset
  children.forEach((child, index) => {
    const extra = grows ? (free * (child.style.grow ?? 0)) / grows : 0
    const size = sizes[index] + extra
    const crossRoom = row ? inner.height : inner.width
    const align = style.align ?? 'start'
    const crossWant = align === 'stretch' ? crossRoom : row ? child.want.height : child.want.width
    const crossOffset = align === 'center' ? (crossRoom - crossWant) / 2 : align === 'end' ? crossRoom - crossWant : 0
    const cross = (row ? inner.y : inner.x) + crossOffset
    place(child, row ? { x: along, y: cross, width: size, height: crossWant } : { x: cross, y: along, width: crossWant, height: size })
    along += size + spacing
  })
}

/** Место корневой панели по привязке: заданы оба края — растянута между ними, иначе — своего размера. */
function anchored(node: Node, width: number, height: number): Rect {
  const anchor = node.style.anchor ?? {}
  const { want } = node
  const w = anchor.left !== undefined && anchor.right !== undefined ? width - anchor.left - anchor.right : want.width
  const h = anchor.top !== undefined && anchor.bottom !== undefined ? height - anchor.top - anchor.bottom : want.height
  const x = anchor.left ?? (anchor.right !== undefined ? width - anchor.right - w : anchor.centerX !== undefined ? (width - w) / 2 + anchor.centerX : 0)
  const y = anchor.top ?? (anchor.bottom !== undefined ? height - anchor.bottom - h : anchor.centerY !== undefined ? (height - h) / 2 + anchor.centerY : 0)
  return { x, y, width: w, height: h }
}


interface Mounted {
  readonly element: HTMLElement
  readonly content: HTMLElement
  readonly scroll: HTMLElement | null
  readonly key: string | undefined
  readonly tag: string
  children: Mounted[]
  appearance: string
  image?: CanvasImageSource
  height: number
  stickToEnd: boolean
}

const tagOf = (node: Node) => node.button ? 'button'
  : node.leaf?.kind === 'input' || node.leaf?.kind === 'range' || node.leaf?.kind === 'checkbox' ? 'input'
  : node.leaf?.kind === 'image' ? node.leaf.live ? 'canvas' : 'img'
  : node.leaf?.kind === 'text' ? 'span' : node.style.forControl ? 'label' : 'div'

function mount(node: Node, tag: string): Mounted {
  const element = document.createElement(tag)
  element.className = 'kharos-ui-node'
  if (element instanceof HTMLButtonElement) element.type = 'button'
  if (element instanceof HTMLImageElement) {
    element.alt = ''
    element.draggable = false
  }
  if (element instanceof HTMLInputElement) {
    if (node.style.id) element.id = 'kharos-control-' + node.style.id
    element.autocomplete = 'off'
    element.spellcheck = false
  }
  if (node.style.id) element.dataset.uiId = node.style.id
  let scroll: HTMLElement | null = null
  let content = element
  if (node.style.scroll) {
    scroll = document.createElement('div')
    scroll.className = 'kharos-ui-scroll'
    content = document.createElement('div')
    content.className = 'kharos-ui-scroll-content'
    scroll.append(content)
    element.append(scroll)
  }
  const dom: Mounted = { element, content, scroll, key: node.style.id, tag, children: [], appearance: '', height: -1, stickToEnd: true }
  if (scroll) {
    const viewport = scroll
    viewport.addEventListener('scroll', () => {
      dom.stickToEnd = viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop < 2
    }, { passive: true })
  }
  return dom
}

const bitmapUrls = new WeakMap<object, string>()

/** Только растровые ресурсы (портрет, монета и карта) сохраняют исходные пиксели. */
function bitmapUrl(source: CanvasImageSource) {
  let url = bitmapUrls.get(source)
  if (url !== undefined) return url
  if (source instanceof HTMLImageElement) url = source.currentSrc || source.src
  else if (source instanceof HTMLCanvasElement) url = source.toDataURL()
  else {
    const bitmap = source as ImageBitmap
    const copy = document.createElement('canvas')
    copy.width = bitmap.width
    copy.height = bitmap.height
    copy.getContext('2d')?.drawImage(source, 0, 0)
    url = copy.toDataURL()
  }
  bitmapUrls.set(source, url)
  return url
}

function patchElement(dom: Mounted, node: Node, parent: Rect, root: boolean, composing: HTMLInputElement | null) {
  const { element } = dom
  const { style, rect, leaf, button } = node
  const skin = style.skin ? `--ui-skin:var(--skin-${style.skin});` : ''
  const frame = style.skin && element instanceof HTMLInputElement ? 'border:4px solid transparent;border-image:var(--ui-skin) 4 fill / 8px;' : ''
  const scrollClip = style.clip || style.scroll ? 'overflow:hidden;' : ''
  const paint = style.background ? `background-color:${style.background};` : ''
  const outline = style.outline ? `box-shadow:inset 0 0 0 ${OUTLINE}px ${style.outline};` : ''
  const alpha = style.alpha === undefined ? '' : `opacity:${clamp(style.alpha, 0, 1)};`
  const pointer = style.passive ? 'pointer-events:none;' : root ? 'pointer-events:auto;' : ''
  const text = leaf?.kind === 'text'
    ? `font:${FONTS[leaf.font].font};line-height:${FONTS[leaf.font].line}px;color:${leaf.color};${leaf.shadow ? `text-shadow:${leaf.lift}px ${leaf.lift}px ${leaf.shadow};` : ''}`
    : leaf?.kind === 'input' ? `color:${leaf.options.color ?? 'inherit'};` : ''
  const rendering = leaf?.kind === 'image' && !leaf.smooth ? 'image-rendering:pixelated;' : ''
  const progress = button?.progress === undefined ? '' : `--ui-progress:${button.progress * 100}%;`
  const appearance = `left:${rect.x - parent.x}px;top:${rect.y - parent.y}px;width:${Math.max(0, rect.width)}px;height:${Math.max(0, rect.height)}px;${skin}${frame}${scrollClip}${paint}${outline}${alpha}${pointer}${text}${rendering}${progress}`
  if (dom.appearance !== appearance) {
    dom.appearance = appearance
    element.style.cssText = appearance
  }
  element.classList.toggle('kharos-ui-skin', !!style.skin)
  element.toggleAttribute('data-ui-keep-focus', !!style.keepFocus)
  if (style.label && element.getAttribute('aria-label') !== style.label) element.setAttribute('aria-label', style.label)
  if (style.role) element.setAttribute('role', style.role)
  if (style.forControl && element instanceof HTMLLabelElement) element.htmlFor = 'kharos-control-' + style.forControl
  if (button) {
    element.toggleAttribute('data-ui-disabled', button.disabled)
    element.toggleAttribute('data-ui-progress', button.progress !== undefined)
    element.setAttribute('aria-disabled', String(button.disabled))
    if (button.active) element.setAttribute('aria-pressed', 'true')
    else element.removeAttribute('aria-pressed')
  }
  if (leaf?.kind === 'text') {
    const content = leaf.lines.join('\n')
    if (element.textContent !== content) element.textContent = content
  } else if (leaf?.kind === 'input' && element instanceof HTMLInputElement) {
    element.classList.add('kharos-ui-input')
    const { options } = leaf
    if (element !== composing) {
      const type = options.password ? 'password' : 'text'
      if (element.type !== type) element.type = type
      if (element.value !== leaf.value) element.value = leaf.value
    }
    element.placeholder = options.placeholder ?? ''
    element.inputMode = options.digits ? 'numeric' : 'text'
    element.maxLength = options.maxLength ?? 524288
    if (!style.label && options.placeholder) element.setAttribute('aria-label', options.placeholder)
  } else if (leaf?.kind === 'range' && element instanceof HTMLInputElement) {
    const { min, max, step, disabled } = leaf.options
    element.classList.add('kharos-ui-range')
    element.type = 'range'
    element.min = String(min)
    element.max = String(max)
    element.step = String(step)
    element.disabled = !!disabled
    if (element.valueAsNumber !== leaf.value) element.value = String(leaf.value)
  } else if (leaf?.kind === 'checkbox' && element instanceof HTMLInputElement) {
    element.classList.add('kharos-ui-checkbox')
    element.type = 'checkbox'
    element.disabled = leaf.disabled
    element.checked = leaf.checked
  } else if (leaf?.kind === 'image') {
    if (element instanceof HTMLImageElement && dom.image !== leaf.image) {
      element.src = bitmapUrl(leaf.image)
      dom.image = leaf.image
    } else if (element instanceof HTMLCanvasElement) {
      const source = leaf.image as HTMLCanvasElement | OffscreenCanvas
      if (element.width !== source.width) element.width = source.width
      if (element.height !== source.height) element.height = source.height
      const context = element.getContext('2d')
      context?.clearRect(0, 0, element.width, element.height)
      context?.drawImage(source, 0, 0)
    }
  }
}

/** Узлы с id сохраняются при обновлениях, в том числе в переставляемых списках. */
function reconcile(parent: HTMLElement, previous: Mounted[], nodes: Node[], bounds: Rect, root: boolean, index: Map<string, HTMLElement>, composing: HTMLInputElement | null): Mounted[] {
  const keyed = new Map(previous.flatMap((dom) => dom.key ? [[dom.key, dom] as const] : []))
  const unkeyed = previous.filter(({ key }) => !key)
  let ordinal = 0
  const next = nodes.map((node) => {
    const tag = tagOf(node)
    const old = node.style.id ? keyed.get(node.style.id) : unkeyed[ordinal++]
    return old?.tag === tag && !!old.scroll === !!node.style.scroll ? old : mount(node, tag)
  })
  const kept = new Set(next)
  for (const old of previous) if (!kept.has(old)) old.element.remove()
  let cursor = parent.firstChild
  next.forEach((dom, position) => {
    const node = nodes[position]
    if (dom.element !== cursor) parent.insertBefore(dom.element, cursor)
    cursor = dom.element.nextSibling
    patchElement(dom, node, bounds, root, composing)
    if (dom.key) index.set(dom.key, dom.element)
    const height = dom.scroll ? Math.max(node.content, node.rect.height) : 0
    const stick = dom.scroll && node.style.scroll === 'end' && dom.stickToEnd && height !== dom.height
    if (dom.scroll && height !== dom.height) {
      dom.content.style.height = `${height}px`
      dom.height = height
    }
    if (node.children.length || dom.children.length) dom.children = reconcile(dom.content, dom.children, node.children, node.rect, false, index, composing)
    if (stick && dom.scroll) dom.scroll.scrollTop = dom.scroll.scrollHeight
  })
  return next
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
  let ignored: { id: string; until: number } | null = null
  const clicks = new Map<string, Click>()
  const changes = new Map<string, boolean | number>()
  const keys = new Map<string, string[]>()
  let edits = new Map<string, { model: string; value: string }>()
  const draggables = new Set<string>()
  let buttons = new Map<string, NonNullable<Node['button']>>()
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
    const inside = targetInLayer(event.target) || (!!pressing && targetInLayer(targetAt(event.clientX, event.clientY)))
    if (!pointer.inside && !inside && !pressing) return
    const { x, y } = layer.getBoundingClientRect()
    if (pointer.inside || inside || pressing) touched = true
    pointer.x = event.clientX - x
    pointer.y = event.clientY - y
    pointer.inside = inside
    touch = event.pointerType === 'touch'
    if (!pressing || pressing.pointer !== event.pointerId) return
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
  const secondTouch = (event: PointerEvent) => {
    if (event.pointerType !== 'touch' || event.isPrimary || !pressing) return
    ignored = { id: pressing.id, until: performance.now() + 500 }
    cancel()
  }
  const down = (event: PointerEvent) => {
    if (event.pointerType === 'touch' && !event.isPrimary) return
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
    if (touch && buttons.has(id)) {
      press.timer = setTimeout(() => {
        press.long = true
        clicks.set(id, { ...press.click, button: 2, long: true })
        refresh()
      }, HOLD_MS)
    }
  }
  const up = (event: PointerEvent) => {
    if (!pressing || event.pointerId !== pressing.pointer) return
    updatePointer(event)
    const { id, moved, long, click: action } = pressing
    if (long || (touch && moved)) ignored = { id, until: performance.now() + 500 }
    cancel()
    if (action.button === 2 && !moved && ownId(targetAt(event.clientX, event.clientY))?.dataset.uiId === id) {
      clicks.set(id, modifiers(event, 2))
      refresh()
    }
  }
  const click = (event: MouseEvent) => {
    const control = ownId(event.target)
    const id = control?.dataset.uiId
    if (!id || control instanceof HTMLInputElement) return
    if (ignored?.id === id && performance.now() < ignored.until) return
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
  window.addEventListener('pointercancel', cancel)
  window.addEventListener('blur', cancel)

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
      const top: Node[] = []
      const stack: Node[] = []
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
      const nextButtons = new Map<string, NonNullable<Node['button']>>()
      const nextEdits = new Map<string, { model: string; value: string }>()
      draggables.clear()
      let focus: string | null = null
      const add = (node: Node) => (stack.length ? stack[stack.length - 1].children : top).push(node)
      const make = (style: BoxStyle, leaf: Leaf | null = null): Node => ({ style, leaf, children: [], want: { width: 0, height: 0 }, rect: { x: 0, y: 0, width: 0, height: 0 }, content: 0 })
      const textLeaf = (text: string, style: TextStyle = {}): Leaf => ({ kind: 'text', text, font: style.font ?? 'body', color: style.color ?? '#d6e6f5', shadow: style.shadow, lift: style.lift ?? 1, wrap: style.wrap, ellipsis: style.ellipsis, lines: [text] })
      const withChildren = (node: Node, children?: () => void) => {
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
          withChildren(make(style), children)
        },
        text(text, style = {}) {
          add(make({}, textLeaf(text, style)))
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
              pieces.push({ width: textWidth(font, shown), space, build: () => add(make({}, textLeaf(shown, { font, color, shadow: style.shadow, lift: style.lift }))) })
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
          add(make({}, { kind: 'image', image, width, height, smooth: options.smooth ?? false, live: options.live ?? false }))
        },
        space(width = 0, height = 0, grow) {
          add(make({ width, height, grow }, { kind: 'space' }))
        },

        button(id, { active, disabled, group, progress, ...style }, children) {
          const info = {
            active: !!active, disabled: !!disabled, group: group ?? false,
            progress: progress !== undefined && Number.isFinite(progress) ? clamp(progress, 0, 1) : undefined,
          }
          nextButtons.set(id, info)
          const hover = !disabled && overId === id
          const held = !disabled && pressing?.id === id
          const primary = style.skin === 'button-primary'
          const skin: SkinName = disabled ? 'button-disabled' : active || held ? 'button-active' : hover ? (primary ? 'button-primary-hover' : 'button-hover') : (style.skin ?? 'button')
          const node = make({ direction: 'row', align: 'center', justify: 'center', padding: [4, 10], gap: 6, ...style, id, skin })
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
          if (pressing?.id !== id || pressing.click.button !== 0) return null
          const rect = rectOf(id)
          if (!rect || !rect.width || !rect.height) return null
          return { u: clamp((pointer.x - rect.x) / rect.width, 0, 1), v: clamp((pointer.y - rect.y) / rect.height, 0, 1), click: pressing.click }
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
          add(make({ id, label: options.label ?? label(), width: options.width, grow: options.width === undefined ? 1 : undefined, minWidth: 40, height: 32, ...look }, { kind: 'input', options, value: next }))
          nextEdits.set(id, { model: value, value: next })
          return { value: next, focused, keys: fieldKeys }
        },
        range(id, value, options) {
          const change = frameChanges.get(id)
          const next = typeof change === 'number' && Number.isFinite(change) && !options.disabled ? change : value
          add(make({ id, label: label() ?? id, width: options.width, height: 24 }, { kind: 'range', value: next, options }))
          return next
        },
        checkbox(id, value, label, disabled) {
          const change = frameChanges.get(id)
          const checked = typeof change === 'boolean' && !disabled ? change : value
          add(make({ id, label, width: 20, height: 20 }, { kind: 'checkbox', checked, disabled }))
          return checked
        },
        rect: rectOf,
      }
      build(ui)

      for (const tip of tips.slice(-1)) {
        const node = make({ direction: 'column', gap: 2, padding: [6, 10], skin: 'panel', passive: true, maxHeight: height - 16, clip: true })
        stack.push(node)
        if (typeof tip.content === 'string') ui.text(tip.content, { wrap: TIP_WIDTH })
        else tip.content()
        stack.pop()
        measure(node, width - 16)
        const { want } = node
        let x = pointer.x + 14
        if (x + want.width > width - 8) x = pointer.x - 14 - want.width
        let y = pointer.y - want.height - 12
        if (y < 8) y = pointer.y + 20
        const rect = tip.anchor ? anchored({ ...node, style: { ...node.style, anchor: tip.anchor } }, width, height)
          : { x, y, width: want.width, height: want.height }
        node.style.anchor = { left: clamp(rect.x, 8, width - 8 - rect.width), top: clamp(rect.y, 8, height - 8 - rect.height) }
        top.push(node)
      }
      for (const node of top) {
        const anchor = node.style.anchor ?? {}
        measure(node, width - (anchor.left ?? 0) - (anchor.right ?? 0))
        place(node, anchored(node, width, height))
      }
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
      window.removeEventListener('pointercancel', cancel)
      window.removeEventListener('blur', cancel)
    },
  }
}
