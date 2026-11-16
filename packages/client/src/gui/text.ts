// Метрики текста для раскладки DOM-узлов; сами строки выводит браузер.

/** Шрифты интерфейса: запись для холста и высота строки в пикселях CSS. */
export const FONTS = {
  body: { font: '12px "Ark Pixel 12", "Kharos Unifont 12"', line: 16 },
  small: { font: '10px "Ark Pixel 10", "Kharos Unifont 10"', line: 14 },
  title: { font: '20px "Ark Pixel 10", "Kharos Unifont 10"', line: 28 },
  logo: { font: '40px "Ark Pixel 10", "Kharos Unifont 10"', line: 56 },
} as const

export type FontName = keyof typeof FONTS

/** Сколько строк помнить: интерфейс показывает сотни строк, а числа в нём меняются. */
const LIMIT = 2000

const widths = new Map<string, number>()
let measurer: CanvasRenderingContext2D | null = null
const loading = new Set<string>()

const context = () => (measurer ??= document.createElement('canvas').getContext('2d')!)

/** Помнит не больше LIMIT записей: старые уходят первыми. */
function remember<T>(map: Map<string, T>, key: string, value: T) {
  if (map.size >= LIMIT) map.delete(map.keys().next().value!)
  map.set(key, value)
}

/** После загрузки шрифта заново меряем строки, которые могли попасть в запасной. */
function ensure(font: string, text: string) {
  const fonts = document.fonts
  if (fonts.check(font, text)) return
  const key = font + '|' + text
  if (loading.has(key)) return
  loading.add(key)
  void fonts.load(font, text).then(() => { widths.clear() }).catch(() => {}).finally(() => { loading.delete(key) })
}

/** Ширина строки в пикселях CSS. */
export function textWidth(name: FontName, text: string): number {
  const { font } = FONTS[name]
  const key = `${name}|${text}`
  let width = widths.get(key)
  if (width === undefined) {
    ensure(font, text)
    const measure = context()
    measure.font = font
    width = Math.ceil(measure.measureText(text).width)
    remember(widths, key, width)
  }
  return width
}

/**
 * Строка, разбитая по словам на строки не шире width. Слово длиннее строки (адрес сервера, ник, текст без пробелов —
 * китайский) рвётся по буквам.
 */
export function wrapText(name: FontName, text: string, width: number): string[] {
  const lines: string[] = []
  let line = ''
  for (const word of text.split(' ')) {
    const next = line ? `${line} ${word}` : word
    if (textWidth(name, next) <= width) {
      line = next
      continue
    }
    if (line) lines.push(line)
    line = ''
    // Длинное слово — сперва по дефисам (как переносит страница), что и так не влезло — по буквам.
    for (const part of word.split(/(?<=-)/)) {
      if (textWidth(name, line + part) <= width) {
        line += part
        continue
      }
      if (line) lines.push(line)
      line = ''
      for (const letter of part) {
        if (line && textWidth(name, line + letter) > width) {
          lines.push(line)
          line = ''
        }
        line += letter
      }
    }
  }
  lines.push(line)
  return lines
}

/** Строка, сокращённая многоточием до width; влезает — как есть. */
export function clipText(name: FontName, text: string, width: number): string {
  if (textWidth(name, text) <= width) return text
  const letters = [...text]
  // Поиск половинным делением: сколько первых букв с многоточием ещё влезает.
  let low = 0
  let high = letters.length
  while (low < high) {
    const middle = Math.ceil((low + high) / 2)
    if (textWidth(name, `${letters.slice(0, middle).join('').trimEnd()}…`) <= width) low = middle
    else high = middle - 1
  }
  return `${letters.slice(0, low).join('').trimEnd()}…`
}
