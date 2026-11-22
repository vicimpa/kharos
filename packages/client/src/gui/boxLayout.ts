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

export type GuiLeaf =
  | { kind: 'text'; text: string; font: FontName; color: string; shadow?: string; lift: number; wrap?: number | true; ellipsis?: boolean; lines: string[] }
  | { kind: 'image'; image: CanvasImageSource; width: number; height: number; smooth: boolean; live: boolean }
  | { kind: 'space' }
  | { kind: 'input'; value: string; options: FieldOptions }
  | { kind: 'range'; value: number; options: RangeOptions }
  | { kind: 'checkbox'; checked: boolean; disabled: boolean }

export interface GuiNode {
  style: BoxStyle
  leaf: GuiLeaf | null
  children: GuiNode[]
  /** Желаемый размер — считается при раскладке. */
  want: { width: number; height: number }
  rect: Rect
  /** Высота содержимого с отступами — у прокручиваемого узла она больше его самого. */
  content: number
  /** Строки ряда с переносом (wrap): дети по строкам. */
  lines?: GuiNode[][]
  button?: { active: boolean; disabled: boolean; group: boolean; progress?: number }
}

/** Новый узел до первого прохода раскладки. */
export function makeBox(style: BoxStyle, leaf: GuiLeaf | null = null): GuiNode {
  return { style, leaf, children: [], want: { width: 0, height: 0 }, rect: { x: 0, y: 0, width: 0, height: 0 }, content: 0 }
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
export const fraction = (value: number) => clamp(value, 0, 1)

/** Узел уступает место в тесном ряду: его ширина не задана, а текст умеет переноситься или сокращаться. */
const yields = (node: GuiNode) => node.style.width === undefined && (!!node.style.grow || !!node.style.shrink || (node.leaf?.kind === 'text' && (!!node.leaf.wrap || !!node.leaf.ellipsis)))

/**
 * Желаемый размер узла: заданный стилем или набранный детьми (или содержимым листа). room — сколько места по ширине
 * даёт родитель: в него переносится и сокращается текст, а тесный ряд делит его между уступчивыми детьми. column —
 * родитель кладёт детей столбцом: растущий прокручиваемый узел тогда высоты под содержимое не просит.
 */
function measure(node: GuiNode, room = Infinity, column = false): { width: number; height: number } {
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
      const lines: GuiNode[][] = [[]]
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
      const widthOf = (line: GuiNode[]) => line.reduce((sum, child) => sum + child.want.width, 0) + gap * (line.length - 1)
      const heightOf = (line: GuiNode[]) => line.reduce((most, child) => Math.max(most, child.want.height), 0)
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
function place(node: GuiNode, rect: Rect) {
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
      const part: GuiNode = { ...node, style: { ...style, wrap: false, padding: 0, scroll: false }, children: line, lines: undefined }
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
function anchored(node: GuiNode, width: number, height: number, anchor: Anchor): Rect {
  const { want } = node
  const w = anchor.left !== undefined && anchor.right !== undefined ? width - anchor.left - anchor.right : want.width
  const h = anchor.top !== undefined && anchor.bottom !== undefined ? height - anchor.top - anchor.bottom : want.height
  const x = anchor.left ?? (anchor.right !== undefined ? width - anchor.right - w : anchor.centerX !== undefined ? (width - w) / 2 + anchor.centerX : 0)
  const y = anchor.top ?? (anchor.bottom !== undefined ? height - anchor.bottom - h : anchor.centerY !== undefined ? (height - h) / 2 + anchor.centerY : 0)
  return { x, y, width: w, height: h }
}

/** Размеры и места панели и всех её потомков в координатах экрана. */
export function layoutPanel(node: GuiNode, width: number, height: number): void {
  const anchor = node.style.anchor ?? {}
  measure(node, width - (anchor.left ?? 0) - (anchor.right ?? 0))
  place(node, anchored(node, width, height, anchor))
}

/** Выбирает привязку подсказки у указателя или заданного края с отступом от рамки экрана. */
export function positionTooltip(node: GuiNode, width: number, height: number, pointer: { x: number; y: number }, anchor?: Anchor): void {
  measure(node, width - 16)
  const { want } = node
  let x = pointer.x + 14
  if (x + want.width > width - 8) x = pointer.x - 14 - want.width
  let y = pointer.y - want.height - 12
  if (y < 8) y = pointer.y + 20
  const rect = anchor ? anchored(node, width, height, anchor)
    : { x, y, width: want.width, height: want.height }
  node.style.anchor = { left: clamp(rect.x, 8, width - 8 - rect.width), top: clamp(rect.y, 8, height - 8 - rect.height) }
}
