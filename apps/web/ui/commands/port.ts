import { t } from '@kharos/i18n'
import { TRANSFER_CAPACITY } from '@kharos/sim/economy'
import type { HudState } from '../../game/hud/read'
import { BACK, CANCEL, DEMOLISH, LIST, putList, type Actions, type Deal, type FerryDraft, type Page, type Slot, type Slots } from './grid'

/** Кнопки продажи и закупки космопорта: начало нижнего ряда. Отмена заказа техники у космопорта тогда — на месте «Назад». */
const TRADE = 8
/** Подарок союзнику — сверху: нижний ряд космопорта уже занят торговлей, разбором и выключателем. */
const FERRY = 0

/** Шаги количества в сделке и с какого числа она начинается. */
const DEAL_STEPS = [10, 50, 100]
const DEAL_START = 50

/** Шаги количества для подарка: груз — десятками, деньги — сотнями. */
const FERRY_STEPS: Record<'good' | 'credits', number[]> = {
  good: DEAL_STEPS,
  credits: [100, 500, 1000],
}

/** Пустой подарок этому союзнику: с него начинается набор. */
const ferryDraftFor = (to: number, name: string): FerryDraft => ({ to, name, credits: 0, goods: {}, editing: null, amount: 0 })

/** Космопорт принимает новую сделку, когда корабль свободен и порт включён, см. canSell. */
export const marketAvailable = (trade: HudState['trade']) => !!trade && !trade.off && !trade.order && !trade.transfer

/**
 * Сделка в пределах возможного: количество — не больше max (продажа — сколько есть в запасе, закупка — на сколько
 * хватает кредитов и места в трюме, room), и почём единица. null — такого ресурса космопорт сейчас не предлагает.
 */
export function dealOf(trade: NonNullable<HudState['trade']>, credits: number, buying: boolean, deal: Deal) {
  if (!marketAvailable(trade)) return null
  const purchase = trade.purchases.find(({ resource }) => resource === deal.resource)
  const offer = trade.offers.find(({ resource }) => resource === deal.resource)
  const item = buying ? purchase : offer
  if (!item) return null
  const { resource, price } = item
  const room = purchase?.room ?? 0
  const max = buying ? Math.max(0, Math.min(room, Math.floor(credits / price))) : offer!.available
  return { resource, amount: Math.max(0, Math.min(max, Math.floor(deal.amount) || 0)), price, max, room }
}

type Trade = NonNullable<HudState['trade']>

function marketCommands(slots: Slots, trade: Trade, credits: number, buying: boolean, deal: Deal | null, { send, pick, open }: Actions) {
  const { port } = trade
  const picked = deal && dealOf(trade, credits, buying, deal)
  if (!picked) {
    // Сначала — что продать или купить: ячейка на ресурс. Количество — на следующем шаге.
    putList(
      slots,
      (buying ? trade.purchases : trade.offers).map((item): Slot => {
        const { resource, price } = item
        const limit = dealOf(trade, credits, buying, { resource, amount: DEAL_START })!
        // Ресурс, который игрок ещё не научился делать, с орбиты не продают: ячейка видна, но закрыта.
        const research = 'research' in item ? item.research : null
        return {
          label: buying ? t(`goods.${resource}`) : `${t(`goods.${resource}`)} ×${limit.max}`,
          good: resource,
          disabled: limit.max < 1 || !!research,
          title: research ? t('grid.needsResearch', { name: t(`research.${research}`) })
            : limit.max >= 1 ? buying ? t('grid.buyPrice', { price })
              : 'here' in item && item.here < limit.max ? t('grid.sellFar', { price, here: item.here }) : t('grid.sellPrice', { price })
            : limit.room < 1 ? t('grid.noRoom') : t('grid.noCredits'),
          run: () => pick({ resource, amount: limit.amount }),
        }
      }),
    )
    slots[BACK] = { label: t('common.back'), run: () => open('root') }
  } else {
    // Верхний ряд — прибавить, второй — убавить; «Всё» — сколько есть в запасе или на сколько хватает кредитов и трюма.
    const { resource, amount, price, max } = picked
    const set = (next: number) => pick({ resource, amount: Math.max(0, Math.min(max, next)) })
    DEAL_STEPS.forEach((step, i) => {
      slots[i] = { label: `+${step}`, disabled: amount >= max, run: () => set(amount + step) }
      slots[i + 4] = { label: `−${step}`, disabled: amount <= 0, run: () => set(amount - step) }
    })
    slots[DEAL_STEPS.length] = { label: t('grid.all'), active: amount >= max, title: `×${max}`, run: () => set(max) }
    slots[TRADE] = {
      label: `${t(buying ? 'grid.buy' : 'grid.sell')} ×${amount}`,
      good: resource,
      cost: amount * price,
      gain: !buying,
      disabled: amount < 1,
      title: t(buying ? 'grid.buyPrice' : 'grid.sellPrice', { price }),
      run: () => {
        send({ type: buying ? 'buy' : 'sell', port, resource, amount })
        pick(null)
      },
    }
    slots[BACK] = { label: t('common.back'), run: () => pick(null) }
  }
}

function ferryAmount(slots: Slots, state: HudState, ferry: FerryDraft, editing: NonNullable<FerryDraft['editing']>, { draft, open }: Actions) {
  const max = editing.kind === 'good'
    ? Math.min(state.stock?.items.find(({ resource }) => resource === editing.good)?.amount ?? 0, TRANSFER_CAPACITY)
    : state.credits
  const loaded = editing.kind === 'good' ? Math.floor(ferry.goods[editing.good] ?? 0) : ferry.credits
  const steps = FERRY_STEPS[editing.kind]
  const set = (next: number) => draft({ ...ferry, amount: Math.max(0, Math.min(max, next)) })
  steps.forEach((step, i) => {
    slots[i] = { label: `+${step}`, disabled: ferry.amount >= max, run: () => set(ferry.amount + step) }
    slots[i + 4] = { label: `−${step}`, disabled: ferry.amount <= 0, run: () => set(ferry.amount - step) }
  })
  slots[steps.length] = { label: t('grid.all'), active: ferry.amount >= max, title: `×${max}`, run: () => set(max) }
  slots[TRADE] = {
    label: `${t('grid.ferryAdd')} ×${ferry.amount}`,
    good: editing.kind === 'good' ? editing.good : undefined,
    disabled: ferry.amount === loaded,
    title: t('grid.ferryAmount'),
    run: () => {
      // Ноль убирает груз из корабля: так набранное и правят, и снимают.
      if (editing.kind === 'credits') return void draft({ ...ferry, credits: ferry.amount, editing: null, amount: 0 })
      const goods = { ...ferry.goods }
      if (ferry.amount > 0) goods[editing.good] = ferry.amount
      else delete goods[editing.good]
      draft({ ...ferry, goods, editing: null, amount: 0 })
    },
  }
  slots[BACK] = {
    label: t('common.back'),
    run: () => {
      draft({ ...ferry, editing: null, amount: 0 })
      open('ferryGoods')
    },
  }
}

function ferryCommands(slots: Slots, state: HudState, page: Page, ferry: FerryDraft | null, port: number, blocked: string | undefined, actions: Actions) {
  const { send, draft, open } = actions
  if (page === 'ally') {
    // Кому корабль: союзник на ячейку, клик — набор подарка ему.
    putList(
      slots,
      state.players
        .filter(({ own, relation }) => !own && relation === 'ally')
        .map(({ player, name }): Slot => ({
          label: name,
          active: ferry?.to === player,
          title: t('grid.ferryWho'),
          run: () => {
            draft(ferryDraftFor(player, name))
            open('ferryGoods')
          },
        })),
    )
    slots[BACK] = { label: t('common.back'), run: () => open('root') }
    return
  }
  if (!ferry) {
    slots[BACK] = { label: t('common.back'), run: () => open('root') }
    return
  }
  if (ferry.editing) return ferryAmount(slots, state, ferry, ferry.editing, actions)
  /** Груз из хранилищ зон, который можно положить в корабль: ячейка на груз, клик — выбрать количество. */
  const goods = (state.stock?.items ?? []).map(({ resource, amount }): Slot => ({
    label: `${t(`goods.${resource}`)} ×${amount}`,
    good: resource,
    title: t('grid.ferryAmount'),
    run: () => draft({ ...ferry, editing: { kind: 'good', good: resource }, amount: Math.floor(ferry.goods[resource] ?? 0) }),
  }))
  if (page === 'ferryMore') {
    goods.slice(LIST).forEach((slot, i) => (slots[i] = slot))
    slots[BACK] = { label: t('common.back'), run: () => open('ferryGoods') }
    return
  }
  putList(slots, goods)
  // Под список восемь ячеек: девятый груз — в свободную ячейку нижнего ряда, а если их больше — там «Ещё».
  if (goods.length === LIST + 1) slots[DEMOLISH] = goods[LIST]
  else if (goods.length > LIST + 1) slots[DEMOLISH] = { label: t('grid.more'), title: t('grid.moreTip'), run: () => open('ferryMore') }
  const empty = !ferry.credits && !Object.keys(ferry.goods).length
  slots[TRADE] = {
    label: `${t('grid.ferrySend')}: ${ferry.name}`,
    building: 'spaceport',
    disabled: empty || !!blocked,
    title: blocked ?? (empty ? t('grid.ferryEmpty') : t('grid.giveTip')),
    run: () => {
      send({ type: 'ferry', port, to: ferry.to, credits: ferry.credits, goods: ferry.goods })
      draft(null)
      open('root')
    },
  }
  slots[TRADE + 1] = {
    label: ferry.credits ? `${t('grid.ferryCredits')} ×${ferry.credits}` : t('grid.ferryCredits'),
    title: t('grid.ferryAmount'),
    run: () => draft({ ...ferry, editing: { kind: 'credits' }, amount: ferry.credits }),
  }
  slots[BACK] = { label: t('common.back'), run: () => open('root') }
}

export function portCommands(slots: Slots, state: HudState, page: Page, deal: Deal | null, ferry: FerryDraft | null, sellHint: boolean, actions: Actions) {
  const trade = state.trade
  if (!trade) return
  const { open, send } = actions
  const { port, order, transfer, off } = trade
  const available = marketAvailable(trade)
  const ferryBlocked = available ? undefined : off ? t('hud.switchedOff') : t('grid.giveBusyTip')
  if (page === 'root') {
    const blocked = off ? t('hud.switchedOff') : transfer ? t('grid.giveBusyTip') : undefined
    slots[TRADE] = {
      label: t('grid.sell'),
      building: 'spaceport',
      active: !!order,
      hint: sellHint && available,
      disabled: !available && !order,
      title: order ? t('grid.sellingTip') : blocked ?? t('grid.sellTip'),
      run: () => open('sell'),
    }
    slots[TRADE + 1] = {
      label: t('grid.buy'),
      building: 'spaceport',
      disabled: !available,
      title: order ? t('grid.buyBusyTip') : blocked ?? t('grid.buyTip'),
      run: () => open('buy'),
    }
    // Подарок союзнику: деньги и груз кораблём. Набранное ждёт возвращения на страницу подарка.
    const allies = state.players.filter(({ own, relation }) => !own && relation === 'ally').length
    slots[FERRY] = {
      label: t('grid.give'),
      building: 'spaceport',
      active: !!ferry,
      disabled: !available || allies < 1,
      title: ferryBlocked ?? (allies ? t('grid.giveTip') : t('grid.noAllies')),
      run: () => open(ferry ? 'ferryGoods' : 'ally'),
    }
  } else if (page === 'ally' || page === 'ferryGoods' || (page === 'ferryMore' && ferry)) {
    ferryCommands(slots, state, page, ferry, port, ferryBlocked, actions)
  } else if (page === 'buy' || page === 'sell') {
    if (available) return marketCommands(slots, trade, state.credits, page === 'buy', deal, actions)
    if (order?.flight === null) {
      slots[CANCEL] = {
        label: order.delivered > 0 ? t('grid.send') : t('grid.dropSale'),
        title: order.delivered > 0 ? t('grid.sendTip') : undefined,
        run: () => send({ type: 'closeSale', port }),
      }
    }
    slots[BACK] = { label: t('common.back'), run: () => open('root') }
  }
}
