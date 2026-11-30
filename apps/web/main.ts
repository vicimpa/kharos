import { startApp } from './gui/app'
import type { Lang } from '@kharos/i18n'
import { loadLang, preferredLang } from './language'
import { installSkin } from './ui/skin'

const rootElement = document.querySelector<HTMLDivElement>('#root')

if (!rootElement) {
  throw new Error('Root element was not found')
}

// Эти две строки нужны даже тогда, когда не загрузился сам файл перевода.
const bootLabels: Record<Lang, [string, string]> = {
  ru: ['Не удалось загрузить игру.', 'Повторить'],
  en: ['Could not load the game.', 'Try again'],
  uk: ['Не вдалося завантажити гру.', 'Спробувати ще раз'],
  de: ['Das Spiel konnte nicht geladen werden.', 'Erneut versuchen'],
  es: ['No se pudo cargar el juego.', 'Reintentar'],
  fr: ['Impossible de charger le jeu.', 'Réessayer'],
  pt: ['Não foi possível carregar o jogo.', 'Tentar novamente'],
  uz: ['O‘yinni yuklab bo‘lmadi.', 'Qayta urinish'],
}
const lang = preferredLang()
const bootstrap = document.getElementById('bootstrap')
try {
  installSkin()
  await loadLang(lang)
  startApp(rootElement)
  bootstrap?.remove()
} catch (reason) {
  console.error(reason)
  document.documentElement.lang = lang
  const [message, retry] = bootLabels[lang]
  const notice = document.createElement('div')
  notice.className = 'kharos-bootstrap'
  notice.setAttribute('role', 'alert')
  const button = document.createElement('button')
  button.textContent = retry
  button.onclick = () => location.reload()
  notice.append(message, button)
  rootElement.replaceChildren(notice)
}
