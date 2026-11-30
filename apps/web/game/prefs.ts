/**
 * Настройки интерфейса игрока: то, что дело вкуса, а не мощности устройства, — поэтому не в наборах графики
 * (render/graphics.ts). Хранятся в браузере; отрисовка читает их каждый кадр, так что смена в меню видна сразу.
 */
export interface Prefs {
  /** Яркость колец и рамок выделения: доля от полной. */
  selection: 0.45 | 0.7 | 1
  /** Сторона мини-карты вместе с рамкой, в пикселях CSS. 140 — вровень с нижней панелью, крупнее — выступает над ней. */
  minimap: 140 | 200 | 260
  /** Список первых шагов новичка: развёрнут, свёрнут в заголовок или скрыт совсем. */
  steps: 'open' | 'folded' | 'off'
  /** Камера движется, когда мышь касается края свободного поля. Рамку можно тянуть за край при любом значении. */
  edgeScroll: boolean
  /** Физические клавиши двенадцати ячеек командной панели, слева направо по рядам. */
  gridKeys: readonly string[]
}

export const SELECTION_LEVELS: readonly Prefs['selection'][] = [0.45, 0.7, 1]
export const MINIMAP_SIDES: readonly Prefs['minimap'][] = [140, 200, 260]
export const STEPS_SHOWN: readonly Prefs['steps'][] = ['open', 'folded', 'off']
export const DEFAULT_GRID_KEYS = ['KeyT', 'KeyY', 'KeyU', 'KeyI', 'KeyG', 'KeyH', 'KeyJ', 'KeyK', 'KeyB', 'KeyN', 'KeyM', 'Comma'] as const
// WASD двигают камеру, R открывает исследования, P задаёт патруль, X останавливает отряд.
export const AVAILABLE_GRID_KEYS = [...'QETYUIOFGHJKLZCVBNM'].map(letter => `Key${letter}`).concat('Comma')
export const keyLabel = (code: string) => code === 'Comma' ? ',' : code.slice(3)

const DEFAULTS: Prefs = { selection: 0.7, minimap: 200, steps: 'folded', edgeScroll: false, gridKeys: DEFAULT_GRID_KEYS }
const KEY = 'kharos.prefs'

const pick = <T>(value: unknown, allowed: readonly T[], fallback: T) => (allowed.includes(value as T) ? (value as T) : fallback)

function validGridKeys(value: unknown): value is string[] {
  return Array.isArray(value) && value.length === DEFAULT_GRID_KEYS.length &&
    new Set(value).size === value.length && value.every(code => AVAILABLE_GRID_KEYS.includes(code))
}

function load(): Prefs {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Partial<Prefs> | null
    if (!saved) return { ...DEFAULTS }
    return {
      selection: pick(saved.selection, SELECTION_LEVELS, DEFAULTS.selection),
      minimap: pick(saved.minimap, MINIMAP_SIDES, DEFAULTS.minimap),
      steps: pick(saved.steps, STEPS_SHOWN, DEFAULTS.steps),
      edgeScroll: saved.edgeScroll === true,
      gridKeys: validGridKeys(saved.gridKeys) ? saved.gridKeys : DEFAULT_GRID_KEYS,
    }
  } catch {
    return { ...DEFAULTS }
  }
}

let current: Prefs | null = null

/** Текущие настройки. Объект заменяется целиком при смене — не меняй его. */
export function prefs(): Prefs {
  current ??= load()
  return current
}

export function setPrefs(next: Prefs) {
  current = { ...next }
  try {
    localStorage.setItem(KEY, JSON.stringify(current))
  } catch {
    // Хранилище недоступно: настройки действуют до перезагрузки.
  }
}

/** Если клавиша уже занята ячейкой, обе ячейки меняются клавишами. */
export function bindGridKey(index: number, code: string) {
  const value = prefs()
  if (!Number.isInteger(index) || index < 0 || index >= value.gridKeys.length || !AVAILABLE_GRID_KEYS.includes(code)) return
  const next = [...value.gridKeys]
  const other = next.indexOf(code)
  if (other >= 0) next[other] = next[index]
  next[index] = code
  setPrefs({ ...value, gridKeys: next })
}
