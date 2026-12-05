import type { Ui } from '../frame'

/**
 * Экран приложения: загрузка, меню над витриной, игра, редактор. Экран описывает свои панели каждый кадр
 * интерфейса и отвечает, сколько с краёв экрана ими закрыто, — игра ставит камеру между ними.
 */
export interface Screen {
  draw(ui: Ui): void
  /** Экрану нужен кадр интерфейса каждый кадр, а не раз в 100 мс: на нём что-то движется (рамки камер игроков). */
  readonly animate?: boolean
  /** Отступы панелей в пикселях CSS. До их первой раскладки экран возвращает null. */
  insets?(width: number, height: number): { top: number; bottom: number; right: number } | null
  destroy(): void
}

export type { ScreenOverlay } from '../../game/start'
