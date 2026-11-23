import { fraction, type GuiNode, type Rect } from './boxLayout'
import { FONTS } from './text'

const OUTLINE = 3

export interface Mounted {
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

function tagOf(node: GuiNode) {
  if (node.button) return 'button'
  switch (node.leaf?.kind) {
    case 'input':
    case 'range':
    case 'checkbox':
      return 'input'
    case 'image':
      return node.leaf.live ? 'canvas' : 'img'
    case 'text':
      return 'span'
    default:
      return node.style.forControl ? 'label' : 'div'
  }
}

function mount(node: GuiNode, tag: string): Mounted {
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

function patchElement(dom: Mounted, node: GuiNode, parent: Rect, root: boolean, composing: HTMLInputElement | null) {
  const { element } = dom
  const { style, rect, leaf, button } = node
  const skin = style.skin ? `--ui-skin:var(--skin-${style.skin});` : ''
  const frame = style.skin && element instanceof HTMLInputElement ? 'border:4px solid transparent;border-image:var(--ui-skin) 4 fill / 8px;' : ''
  const scrollClip = style.clip || style.scroll ? 'overflow:hidden;' : ''
  const paint = style.background ? `background-color:${style.background};` : ''
  const outline = style.outline ? `box-shadow:inset 0 0 0 ${OUTLINE}px ${style.outline};` : ''
  const alpha = style.alpha === undefined ? '' : `opacity:${fraction(style.alpha)};`
  const pointer = style.passive ? 'pointer-events:none;' : root || style.passive === false ? 'pointer-events:auto;' : ''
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
export function reconcile(parent: HTMLElement, previous: Mounted[], nodes: GuiNode[], bounds: Rect, root: boolean, index: Map<string, HTMLElement>, composing: HTMLInputElement | null): Mounted[] {
  const keyed = new Map<string, Mounted>()
  const unkeyed: Mounted[] = []
  for (const dom of previous) {
    if (dom.key) keyed.set(dom.key, dom)
    else unkeyed.push(dom)
  }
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
