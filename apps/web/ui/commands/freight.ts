import { t } from '@kharos/i18n'
import { type Good, ORES, WARES } from '@kharos/sim/economy'
import type { HudState } from '../../game/hud/read'
import { BACK, CANCEL, type Actions, type Deal, type Page, type Slots } from './grid'

// Десять прежних грузов сохраняют клавиши. Внизу остаются переход и возврат.
export function warePage(slots: Slots, goods: readonly Good[], page: Page, first: Page, more: Page, open: Actions['open']) {
  const size = BACK - 1
  const rest = WARES.slice(size)
  const extra = rest.some(good => goods.includes(good))
  if (extra) slots[size] = { label: t(page === first ? 'grid.more' : 'freight.goods'), run: () => open(page === first ? more : first) }
  return (page === more ? rest : WARES.slice(0, size)).map(good => goods.includes(good) ? good : null)
}

export function haulerCommands(slots: Slots, haul: NonNullable<HudState['haul']>, mode: HudState['mode'], page: Page, { send, route, serve, carry, open }: Actions) {
  const { units, filter, job } = haul
  if (page === 'root') {
    // Верхний ряд — режим работы: грузовик работает в одном, он и подсвечен. «Сам» снимает остальные.
    slots[0] = {
      label: t('grid.truckAuto'),
      active: job.kind === 'auto' && !haul.paused,
      title: t('grid.truckAutoTip'),
      run: () => send({ type: 'serve', units, buildings: [] }),
    }
    slots[1] = {
      label: t('grid.carry'),
      active: job.kind === 'carry' || haul.carrying,
      title: t('grid.carryTip'),
      run: () => carry(haul.carrying ? null : 'source'),
    }
    slots[2] = {
      label: mode?.kind === 'routing' ? t('grid.routeStops', { stops: mode.stops }) : t('grid.route'),
      active: job.kind === 'route' || mode?.kind === 'routing',
      title: t('grid.routeTip'),
      run: () => route(mode?.kind !== 'routing'),
    }
    slots[3] = {
      label: mode?.kind === 'serving' ? t('grid.serveCount', { count: mode.count }) : t('grid.serve'),
      active: job.kind === 'serve' || mode?.kind === 'serving',
      title: t('grid.serveTip'),
      run: () => serve(mode?.kind !== 'serving'),
    }
    // Ниже — что возить: настройка «Сама» и маршрута, а не режим. Сбросить её — рядом: на странице грузов места нет.
    slots[4] = {
      label: filter.length ? t('grid.filterCount', { count: filter.length }) : t('grid.filter'),
      active: filter.length > 0,
      title: t('grid.filterTip'),
      run: () => open('filter'),
    }
    if (filter.length) slots[5] = { label: t('grid.all'), title: t('grid.allTip'), run: () => send({ type: 'filter', units, goods: [] }) }
  } else if (page === 'filter' || page === 'filterMore') {
    /** Руда в фильтре — вся сразу: по видам её различает месторождение, а не игрок. */
    const has = (goods: readonly Good[]) => goods.every((good) => filter.includes(good))
    const toggle = (goods: readonly Good[]) => {
      const next = has(goods) ? filter.filter((good) => !goods.includes(good)) : [...filter, ...goods.filter((good) => !filter.includes(good))]
      send({ type: 'filter', units, goods: next })
    }
    const goods = warePage(slots, haul.goods, page, 'filter', 'filterMore', open)
    goods.forEach((ware, i) => {
      if (!ware) return
      slots[i] = { label: t(`goods.${ware}`), good: ware, active: has([ware]), title: t('grid.carryOrNot'), run: () => toggle([ware]) }
    })
    if (page === 'filterMore' || !slots[BACK - 1]) slots[goods.length] = { label: t('grid.ore'), good: ORES[0], active: has(ORES), title: t('grid.oreTip'), run: () => toggle(ORES) }
    slots[BACK] = { label: t('common.back'), run: () => open('root') }
  }
}

export function reserveCommands(slots: Slots, reserve: NonNullable<HudState['reserve']>, page: Page, { send, open }: Actions) {
  const { buildings, amount, capacity } = reserve
  const set = (next: number) => send({ type: 'reserve', buildings, amount: Math.max(0, Math.min(capacity, next)) })
  if (page === 'root') {
    slots[0] = {
      label: amount > 0 ? t('grid.reserveCount', { amount }) : t('grid.reserve'),
      active: amount > 0,
      title: t('grid.reserveTip'),
      run: () => open('reserve'),
    }
  } else if (page === 'reserve') {
    // Верхний ряд — прибавить, второй — убавить: по 10 и по 50.
    ;[10, 50].forEach((step, i) => {
      slots[i] = { label: `+${step}`, disabled: amount >= capacity, title: t('grid.reserveCount', { amount }), run: () => set(amount + step) }
      slots[i + 4] = { label: `−${step}`, disabled: amount <= 0, title: t('grid.reserveCount', { amount }), run: () => set(amount - step) }
    })
    slots[2] = { label: t('grid.reserveAll'), active: amount >= capacity, title: t('grid.reserveAllTip'), run: () => set(capacity) }
    slots[CANCEL] = { label: t('grid.reserveNone'), active: amount <= 0, title: t('grid.reserveNoneTip'), run: () => set(0) }
    slots[BACK] = { label: t('common.back'), run: () => open('root') }
  }
}

export function requestCommands(slots: Slots, request: NonNullable<HudState['request']>, page: Page, deal: Deal | null, { open, send, pick }: Actions) {
  const { buildings, wanted, capacity } = request
  if (page === 'root') {
    const count = Object.keys(wanted).length
    slots[0] = {
      label: count ? t('grid.requestCount', { count }) : t('grid.request'),
      active: count > 0,
      title: t('grid.requestTip'),
      run: () => open('request'),
    }
  } else if ((page === 'request' || page === 'requestMore') && !deal) {
    // Сначала — какой груз: ячейка на каждый, с заказанным количеством. Количество — на следующем шаге.
    warePage(slots, request.goods, page, 'request', 'requestMore', open).forEach((ware, i) => {
      if (!ware) return
      const amount = wanted[ware] ?? 0
      slots[i] = {
        label: amount ? `${t(`goods.${ware}`)} ×${amount}` : t(`goods.${ware}`),
        good: ware,
        active: amount > 0,
        title: t('grid.requestGoodTip'),
        run: () => pick({ resource: ware, amount }),
      }
    })
    slots[BACK] = { label: t('common.back'), run: () => open('root') }
  } else if ((page === 'request' || page === 'requestMore') && deal) {
    // Верхний ряд — прибавить, второй — убавить; «Всё» — сколько осталось места на складе за вычетом других заказов.
    const { resource } = deal
    const amount = wanted[resource] ?? 0
    let others = 0
    for (const ware of WARES) if (ware !== resource) others += wanted[ware] ?? 0
    const max = Math.max(0, capacity - others)
    const set = (next: number) => send({ type: 'want', buildings, resource, amount: Math.max(0, Math.min(max, next)) })
    const title = t('grid.requestAmount', { good: t(`goods.${resource}`), amount })
    ;[10, 50].forEach((step, i) => {
      slots[i] = { label: `+${step}`, good: resource, disabled: amount >= max, title, run: () => set(amount + step) }
      slots[i + 4] = { label: `−${step}`, good: resource, disabled: amount <= 0, title, run: () => set(amount - step) }
    })
    slots[2] = { label: t('grid.all'), active: amount >= max, title: `×${max}`, run: () => set(max) }
    slots[CANCEL] = { label: t('grid.requestNone'), active: amount <= 0, title: t('grid.requestNoneTip'), run: () => set(0) }
    slots[BACK] = { label: t('common.back'), run: () => pick(null) }
  }
}
