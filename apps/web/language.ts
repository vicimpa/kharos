import { isLang, loadCatalog, type Lang } from '@kharos/i18n'

const LANG_KEY = 'kharos.lang'

export function preferredLang(): Lang {
  try {
    const saved = localStorage.getItem(LANG_KEY)
    if (isLang(saved)) return saved
  } catch {
    // Хранилище недоступно: язык берётся у браузера.
  }
  for (const tag of navigator.languages) {
    const lang = tag.toLowerCase().split('-')[0]
    if (isLang(lang)) return lang
  }
  return 'en'
}

async function applyLanguage(lang: Lang, remember: boolean) {
  if (!await loadCatalog(lang)) return
  document.documentElement.lang = lang
  if (!remember) return
  try {
    localStorage.setItem(LANG_KEY, lang)
  } catch {
    // Без хранилища выбор живёт до перезагрузки.
  }
}

export const loadLang = (lang: Lang) => applyLanguage(lang, false)
export const chooseLang = (lang: Lang) => applyLanguage(lang, true)
