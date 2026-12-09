import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { DEFAULT_CONFIG, type GeneratorConfig } from '@kharos/engine/terrain'
import { DEFAULT_LIMITS, type ConnectLimits } from './limits'
import { isLang, type Lang } from '@kharos/i18n/catalog'
import { DEFAULT_SEND_RATE } from '@kharos/session/host'
import { DEFAULT_PORT } from '@kharos/session/protocol'
import { type Rules, SESSION_RULES } from '@kharos/sim/rules'
import { DEFAULT_WORLD_SIZE } from '@kharos/sim/settings'
import { DEFAULT_WEATHER, type WeatherOptions } from '@kharos/sim/terrain'
import { DEFAULT_TLS, type TlsSettings } from './tls'
import type { TimerMode } from './timer'

/** Настройки сервера из settings.json. */
interface ServerSettings {
  port: number
  timer: TimerMode
  /** Язык самого сервера: ответы в его консоли, «Игрок N» и подпись /say. Сообщения в чате каждый игрок читает на своём. */
  lang: Lang
  /** Пароль на вход; пустой — заходит кто угодно. */
  password: string
  /** Пароль режима администратора, /admin в чате; пустой — режима нет. */
  admin: string
  /** Файл сохранения мира, двоичный, см. packages/session/src/save/index.ts. */
  save: string
  /** Сторона новой карты в тайлах. Обеспеченность ресурсами проверяет `bun run balance research`. */
  size: number
  /** Туман войны. */
  fog: boolean
  generator: GeneratorConfig
  weather: WeatherOptions
  /** Правила игры. В отличие от остального применяются и к миру из сохранения. */
  rules: Rules
  /** wss: off, auto (Let's Encrypt) или files (свои сертификат и ключ). */
  tls: TlsSettings
  /** Ограничения на подключения с одного адреса; ноль снимает ограничение. */
  limits: ConnectLimits
  /**
   * Сколько КБ в секунду сервер шлёт одному игроку: в большом бою то, что не влезло, приходит реже — сначала то, что
   * у игрока на экране, см. рассылку в packages/session/src/host/index.ts. Ноль снимает ограничение.
   */
  sendRate: number
}

/** Настройки по умолчанию; seed у каждого нового сервера свой. */
export const defaultSettings = (): ServerSettings => ({
  port: DEFAULT_PORT,
  timer: 'compensated',
  lang: 'ru',
  password: '',
  admin: '',
  save: 'save.kharos',
  size: DEFAULT_WORLD_SIZE,
  fog: true,
  generator: { ...DEFAULT_CONFIG, seed: Math.floor(Math.random() * 2 ** 31) },
  weather: { ...DEFAULT_WEATHER },
  rules: { ...SESSION_RULES },
  tls: { ...DEFAULT_TLS },
  limits: { ...DEFAULT_LIMITS },
  sendRate: DEFAULT_SEND_RATE,
})

function validNumber(name: string, value: number) {
  if (!Number.isFinite(value)) return false
  if (name === 'port') return Number.isInteger(value) && value >= 0 && value <= 65535
  if (name === 'size') return Number.isSafeInteger(value) && value > 0
  if (name.startsWith('limits.')) return Number.isSafeInteger(value) && value >= 0
  if (name === 'sendRate') return value >= 0
  return true
}

/**
 * Накладывает прочитанное из файла на значения по умолчанию. Берёт только известные ключи того же типа, что
 * и по умолчанию; про остальное пишет в warnings, чтобы опечатка не пропала молча.
 */
export function mergeSettings(defaults: ServerSettings, source: unknown, warnings: string[] = []): ServerSettings {
  const merge = <T extends object>(base: T, value: unknown, path: string): T => {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
      warnings.push(`${path || 'настройки'}: ожидался объект`)
      return base
    }
    const result = { ...base } as Record<string, unknown>
    for (const [key, item] of Object.entries(value)) {
      const name = path ? `${path}.${key}` : key
      if (!Object.hasOwn(base, key)) warnings.push(`${name}: неизвестный параметр`)
      else if (name === 'timer' && item !== 'compensated' && item !== 'interval') warnings.push('timer: ожидается compensated или interval')
      else if (name === 'lang' && !isLang(item)) warnings.push('lang: неизвестный язык')
      else if (typeof item === 'number' && !validNumber(name, item)) warnings.push(`${name}: недопустимое число`)
      else if (typeof result[key] === 'object') result[key] = merge(result[key] as object, item, name)
      else if (typeof item !== typeof result[key]) warnings.push(`${name}: ожидалось ${typeof result[key]}`)
      else result[key] = item
    }
    return result as T
  }
  return merge(defaults, source, '')
}

export function readSettings(path: string): ServerSettings {
  const defaults = defaultSettings()
  if (!existsSync(path)) {
    writeFileSync(path, JSON.stringify(defaults, null, 2) + '\n')
    console.log(`настройки по умолчанию записаны в ${path}`)
    return defaults
  }
  const warnings: string[] = []
  const settings = mergeSettings(defaults, JSON.parse(readFileSync(path, 'utf8')), warnings)
  for (const warning of warnings) console.log(`${path}: ${warning} — пропущено`)
  return settings
}
