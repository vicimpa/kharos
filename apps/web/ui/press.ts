// Музыка меню слушает только кнопки. В партии звучат также клавиши сетки приказов.
export const GUI_PRESS = 'kharos:gui-press'
export const GRID_PRESS = 'kharos:grid-press'

export interface Press {
  disabled: boolean
  group: boolean
  hover?: boolean
}
