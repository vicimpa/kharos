import type { Amounts, BuildingType, Command, Good, Ware } from '@kharos/sim-ts'
import type { HudState, Stack } from '../game/hud'
import type { PaveIcon } from '../game/portraits'
import type { PaveTool } from '../game/scene'
import { DEFAULT_GRID_KEYS } from '../game/prefs'

/** Три ряда по четыре ячейки соответствуют привязкам клавиш справа от WASD. */
export const GRID_SIZE = DEFAULT_GRID_KEYS.length
export const CANCEL = 9
export const DEMOLISH = 10
export const BACK = 11
/** Верхние восемь ячеек отведены под списки, нижний ряд — под действия. */
export const LIST = 8

/** Страница сетки строителя: корень с разделами или сами здания раздела. */
export type Page = 'root' | 'economy' | 'storage' | 'industry' | 'production' | 'military' | 'defense' | 'paving' | 'logistics' | 'filter' | 'reserve' | 'request' | 'sell' | 'buy' | 'ally' | 'ferryGoods' | 'ferryMore' | 'gift' | 'scuttle'

/** Ячейка сетки команд. */
export interface Slot {
  label: string
  /** Картинка: портрет здания или юнита, либо значок груза. */
  building?: BuildingType
  unit?: HudState['units'][number]['type']
  good?: Good
  /** Значок покрытия. */
  pave?: PaveIcon
  /** Раздел, а не действие: сколько в нём открытых кнопок. Рисуется стопкой карточек со счётчиком. */
  group?: number
  cost?: number
  /** cost — не трата, а доход: продажа, возврат за разбор. */
  gain?: boolean
  /** Кредитов на всю цену сейчас нет, но нажать можно: стройку оплачивают по ходу, и она подождёт. */
  short?: boolean
  /** Новое: игрок ещё не наводил на эту кнопку стройки и не нажимал её, а у раздела — в нём есть такая. См. seen.ts. */
  fresh?: boolean
  /** Что отметить знакомым, когда на кнопку навели или её нажали: вид здания или инструмент протяжки. */
  seen?: string
  /** Сюда ведёт текущий первый шаг новичка, см. firstSteps.ts: подсвечено ярче нового. */
  hint?: boolean
  power?: number
  /** Сколько энергии просит здание без дела, если не столько же, сколько в работе (power). */
  idle?: number
  materials?: Stack[]
  disabled?: boolean
  active?: boolean
  /** Переключатель: лампа в углу горит, пока включено (true), и гаснет красным выключенное. */
  lamp?: boolean
  /** Пока курсор на ячейке, на карте видны границы зон строительства: кнопка здания или трубы, даже недоступная. */
  zones?: boolean
  /** Что это такое: описание на карточке. */
  about?: string
  /** Пояснение или почему кнопка недоступна. */
  title?: string
  run(): void
}

export interface Actions {
  send: (command: Command) => void
  place: (building: BuildingType | null) => void
  pave: (tool: PaveTool | null) => void
  route: (start: boolean) => void
  serve: (start: boolean) => void
  /** Ручной приказ грузовикам: начать выбор, откуда взять ('source'), или бросить его (null). */
  carry: (pick: 'source' | null) => void
  patrol: (start: boolean) => void
  /** Начать наводку ядерного удара шахтой или бросить её (null). */
  aim: (silo: number | null) => void
  /** Начать выбор места, где развернуть MCV, или бросить его (null). */
  deploy: (mcv: number | null) => void
  open: (page: Page) => void
  /** Набрать сделку космопорта или бросить её (null). */
  pick: (deal: Deal | null) => void
  /** Набрать подарок союзнику или бросить его (null). */
  draft: (ferry: FerryDraft | null) => void
  /** Открыть окно исследований. */
  tech: () => void
}

/** Сделка, которую игрок набирает у космопорта: что продать или купить и сколько. У станции запроса — груз, чей заказ правят. */
export interface Deal {
  resource: Ware
  amount: number
}

/**
 * Подарок союзнику, который игрок набирает у космопорта: кому, сколько денег и какого груза. Юнитов так
 * не передают — их отдают сразу, из меню юнитов, см. gift.
 * editing — что правится сейчас: null — список груза, иначе количество; amount — набираемое число, его
 * кладёт в черновик «Добавить».
 */
export interface FerryDraft {
  to: number
  name: string
  credits: number
  goods: Amounts
  editing: { kind: 'good'; good: Good } | { kind: 'credits' } | null
  amount: number
}

export type Slots = (Slot | null)[]

export function putList(slots: Slots, items: Slot[]) {
  items.slice(0, LIST).forEach((item, index) => (slots[index] = item))
}
