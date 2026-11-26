import { isLang, loadCatalog, type Lang } from './catalog'

export { LANGS, commandHelp, commandLabel, currentLang, hasText, isLang, rich, t, textOf, type Key, type Lang } from './catalog'
export { hostText, type HostText, type Params, type Text } from './messages'

const LANG_KEY = 'kharos.lang'
/** Публичный вход также доступен воркерам и инструментам с одними типами ES. */
const page = globalThis as {
  localStorage?: { getItem(key: string): string | null; setItem(key: string, value: string): void }
  navigator?: { languages?: readonly string[] }
  document?: { documentElement: { lang: string } }
}

export function preferredLang(): Lang {
  try {
    const saved = page.localStorage?.getItem(LANG_KEY)
    if (isLang(saved)) return saved
  } catch {
    // Хранилище недоступно: язык берётся у браузера.
  }
  for (const tag of page.navigator?.languages ?? []) {
    const lang = tag.toLowerCase().split('-')[0]
    if (isLang(lang)) return lang
  }
  return 'en'
}

async function applyLanguage(lang: Lang, remember: boolean) {
  if (!await loadCatalog(lang)) return
  if (page.document) page.document.documentElement.lang = lang
  if (!remember) return
  try {
    page.localStorage?.setItem(LANG_KEY, lang)
  } catch {
    // Без хранилища выбор живёт до перезагрузки.
  }
}

export const loadLang = (lang: Lang) => applyLanguage(lang, false)
export const chooseLang = (lang: Lang) => applyLanguage(lang, true)
