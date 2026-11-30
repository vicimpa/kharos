import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { DEFAULT_CONFIG, type GeneratorConfig } from '@kharos/engine/terrain'
import { DEFAULT_LIMITS, type ConnectLimits } from './limits'
import type { Lang } from '@kharos/i18n/catalog'
import { DEFAULT_SEND_RATE } from '@kharos/session/host'
import { DEFAULT_PORT } from '@kharos/session/protocol'
import { DEFAULT_WORLD_SIZE } from '@kharos/sim/settings'
import { SESSION_RULES, type Rules } from '@kharos/sim/rules'
import { DEFAULT_WEATHER, type WeatherOptions } from '@kharos/sim/weather'
import { DEFAULT_TLS, type TlsSettings } from './tls'

/** Настройки сервера из settings.json. */
export interface ServerSettings {
  port: number
  /** Язык самого сервера: ответы в его консоли, «Игрок N» и подпись /say. Сообщения в чате каждый игрок читает на своём. */
  lang: Lang
  /** Пароль на вход; пустой — заходит кто угодно. */
  password: string
  /** Пароль режима администратора, /admin в чате; пустой — режима нет. */
  admin: string
  /** Файл сохранения мира, двоичный, см. packages/session/src/save.ts. */
  save: string
  /**
   * Сторона карты в тайлах. Как и generator, fog и weather, действует только на новый мир. Меньше 1024 при правилах
   * сессии брать не стоит: на 256 харита не хватает на одно дерево исследований.
   */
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
   * у игрока на экране, см. рассылку в packages/session/src/host/host.ts. Ноль снимает ограничение.
   */
  sendRate: number
}

/** Настройки по умолчанию; seed у каждого нового сервера свой. */
export const defaultSettings = (): ServerSettings => ({
  port: DEFAULT_PORT,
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
      if (!(key in base)) warnings.push(`${name}: неизвестный параметр`)
      // Списки в настройках — строк.
      else if (Array.isArray(result[key])) {
        if (Array.isArray(item) && item.every((entry) => typeof entry === 'string')) result[key] = item
        else warnings.push(`${name}: ожидался список строк`)
      } else if (typeof result[key] === 'object') result[key] = merge(result[key] as object, item, name)
      else if (typeof item !== typeof result[key] || (typeof item === 'number' && !Number.isFinite(item))) warnings.push(`${name}: ожидалось ${typeof result[key]}`)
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
