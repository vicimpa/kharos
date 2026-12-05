import type { Params, Text } from './messages'

const languages = [
  { lang: 'ru', name: 'Русский', load: () => import('../locales/ru.json') },
  { lang: 'en', name: 'English', load: () => import('../locales/en.json') },
  { lang: 'es', name: 'Español', load: () => import('../locales/es.json') },
  { lang: 'fr', name: 'Français', load: () => import('../locales/fr.json') },
  { lang: 'de', name: 'Deutsch', load: () => import('../locales/de.json') },
  { lang: 'pt', name: 'Português', load: () => import('../locales/pt.json') },
  { lang: 'uk', name: 'Українська', load: () => import('../locales/uk.json') },
  { lang: 'uz', name: "O'zbekcha", load: () => import('../locales/uz.json') },
] as const
export type Lang = typeof languages[number]['lang']

/** Названия доступны до загрузки словаря. Порядок задаёт меню языка. */
export const LANGS: readonly { lang: Lang; name: string }[] = languages

type Dict = typeof import('../locales/ru.json')
type Paths<T, Prefix extends string = ''> = {
  [K in keyof T & string]: T[K] extends string ? `${Prefix}${K}` : Paths<T[K], `${Prefix}${K}.`>
}[keyof T & string]

/** Ключ строки: путь в словаре через точку, «menu.title». */
export type Key = Paths<Dict>

export const isLang = (value: unknown): value is Lang => languages.some(entry => entry.lang === value)

let current: Lang = 'ru'
let strings = new Map<string, string>()
let request = 0

const flatten = (dict: object, prefix = '', out = new Map<string, string>()) => {
  for (const [key, value] of Object.entries(dict)) {
    if (typeof value === 'string') out.set(prefix + key, value)
    else if (typeof value === 'object' && value !== null) flatten(value, `${prefix}${key}.`, out)
  }
  return out
}

export const currentLang = () => current

/** Только последний запрос может опубликовать словарь. */
export async function loadCatalog(lang: Lang): Promise<boolean> {
  const entry = languages.find(entry => entry.lang === lang)
  if (!entry) throw new RangeError(`Неизвестный язык: ${lang}`)
  const pending = ++request
  let dict: Dict
  try {
    dict = (await entry.load()).default
  } catch (reason) {
    if (pending !== request) return false
    throw reason
  }
  if (pending !== request) return false
  strings = flatten(dict)
  current = lang
  return true
}

/** Есть ли такая строка в словаре: для ключей, собранных из того, что пришло по сети. */
export const hasText = (key: string): key is Key => strings.has(key)

const PLACEHOLDER = /\{(\w+)(?::(\w+))?\}/g

const substitute = (value: unknown, modifier: string | undefined) => (modifier === 'lower' && typeof value === 'string' ? value.toLowerCase() : value)

/** Строка словаря с подстановками. Неизвестный ключ и незагруженный словарь отдают сам ключ. */
export function t(key: Key, params?: Params): string {
  const text = strings.get(key)
  if (text === undefined) return key
  if (!params) return text
  return text.replace(PLACEHOLDER, (whole, name: string, modifier?: string) => (Object.hasOwn(params, name) ? String(substitute(params[name], modifier)) : whole))
}

/** Подстановки могут содержать виджеты, например значки грузов. */
export function rich<N>(key: Key, params: Record<string, string | number | N>): (string | N)[] {
  const text = strings.get(key) ?? key
  const parts: (string | N)[] = []
  let last = 0
  for (const match of text.matchAll(PLACEHOLDER)) {
    const [whole, name, modifier] = match
    if (!Object.hasOwn(params, name)) continue
    if (match.index > last) parts.push(text.slice(last, match.index))
    const value = substitute(params[name], modifier) as string | number | N
    parts.push(typeof value === 'number' ? String(value) : value)
    last = match.index + whole.length
  }
  if (last < text.length) parts.push(text.slice(last))
  return parts
}

/** Аргументы команды чата на языке игрока: «<player>» — «<игрок>». Слова не из словаря остаются как есть. */
export const commandLabel = (label: string) =>
  label.replace(/(?<=[<[|])[a-z]+(?=[>\]|])/gi, (word) => {
    const key = `chat.args.${word}`
    return hasText(key) ? t(key) : word
  })

/** Что делает команда чата: из словаря по её имени, а у команды не из него — как назвал хост. */
export const commandHelp = (name: string, fallback: string) => {
  const key = `chat.help.${name}`
  return hasText(key) ? t(key) : fallback
}

export function textOf(text: Text): string {
  if (typeof text === 'string') return text
  const [id, params = {}] = text
  const key = `host.${id}`
  if (!hasText(key)) return String(id)
  // В строках о команде её аргументы и описание — тоже на языке игрока.
  const shown = { ...params }
  if (typeof shown.command === 'string') shown.command = commandLabel(shown.command)
  if (typeof shown.name === 'string' && 'help' in shown) shown.help = commandHelp(shown.name, String(shown.help))
  return t(key, shown)
}
