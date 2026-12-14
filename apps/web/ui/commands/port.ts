import { t } from '@kharos/i18n'
import { RESOURCES, TRANSFER_CAPACITY } from '@kharos/sim/economy'
import type { HudState } from '../../game/hud/read'
import { BACK, CANCEL, DEMOLISH, LIST, putList, type Actions, type Deal, type FerryDraft, type Page, type Slot, type Slots } from './grid'

/** Кнопки продажи и закупки космопорта: начало нижнего ряда. Отмена заказа техники у космопорта тогда — на месте «Назад». */
export const TRADE = 8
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
export function dealOf(trade: Trade, credits: number, page: Market, deal: Deal) {
  if (page === 'autoSale') {
    if (!trade.autoSale || trade.autoSale.lack) return null
    const resource = RESOURCES.find(item => item === deal.resource)
    if (!resource) return null
    // Порог можно задать до поступления первого груза. Поле ввода вмещает шесть цифр.
    const max = 999_999
    return { page, resource, amount: Math.max(0, Math.min(max, Math.floor(deal.amount) || 0)), max } as const
  }
  const buying = page === 'buy'
  if (!marketAvailable(trade)) return null
  const purchase = trade.purchases.find(({ resource }) => resource === deal.resource)
  const offer = trade.offers.find(({ resource }) => resource === deal.resource)
  const item = buying ? purchase : offer
  if (!item) return null
  const { resource, price } = item
  const room = purchase?.room ?? 0
  const max = buying ? Math.max(0, Math.min(room, Math.floor(credits / price))) : offer!.available
  return { page, resource, amount: Math.max(0, Math.min(max, Math.floor(deal.amount) || 0)), price, max, room }
}

type Trade = NonNullable<HudState['trade']>
type Market = Extract<Page, 'sell' | 'buy' | 'autoSale'>

function marketCommands(slots: Slots, trade: Trade, credits: number, page: Market, deal: Deal | null, { send, pick, open }: Actions) {
  const { port, flightSeconds: seconds } = trade
  const buying = page === 'buy'
  const picked = deal && dealOf(trade, credits, page, deal)
  if (!picked && page === 'autoSale') {
    if (!trade.autoSale) return
    const { rule, lack } = trade.autoSale
    putList(slots, RESOURCES.map(resource => ({
      label: t(`goods.${resource}`), good: resource, active: rule?.resource === resource,
      disabled: !!lack,
      title: lack ? t(`grid.${lack}`) : t('grid.autoSaleTip'),
      run: () => pick({ resource, amount: rule?.resource === resource ? rule.keep : DEAL_START }),
    })))
    if (rule) slots[CANCEL] = {
      label: t('common.turnOff'), title: t('grid.stopAutoSale'),
      run: () => {
        send({ type: 'stopAutoSale', port })
        open('root')
      },
    }
    slots[BACK] = { label: t('common.back'), run: () => open('root') }
  } else if (!picked) {
    // Сначала — что продать или купить: ячейка на ресурс. Количество — на следующем шаге.
    putList(
      slots,
      (buying ? trade.purchases : trade.offers).map((item): Slot => {
        const { resource, price } = item
        const limit = dealOf(trade, credits, page, { resource, amount: DEAL_START })!
        return {
          label: buying ? t(`goods.${resource}`) : `${t(`goods.${resource}`)} ×${limit.max}`,
          good: resource,
          disabled: limit.max < 1,
          title: limit.max >= 1
            ? buying ? t('grid.buyPrice', { price, seconds })
              : 'here' in item && item.here < limit.max ? t('grid.sellFar', { price, here: item.here }) : t('grid.sellPrice', { price })
            : limit.room === 0 ? t('grid.noRoom') : t('grid.noCredits'),
          run: () => pick({ resource, amount: limit.amount }),
        }
      }),
    )
    slots[BACK] = { label: t('common.back'), run: () => open('root') }
  } else {
    // Верхний ряд — прибавить, второй — убавить; «Всё» — сколько есть в запасе или на сколько хватает кредитов и трюма.
    const { resource, amount, max } = picked
    const set = (next: number) => pick({ resource, amount: Math.max(0, Math.min(max, next)) })
    DEAL_STEPS.forEach((step, i) => {
      slots[i] = { label: `+${step}`, disabled: amount >= max, run: () => set(amount + step) }
      slots[i + 4] = { label: `−${step}`, disabled: amount <= 0, run: () => set(amount - step) }
    })
    if (picked.page === 'autoSale') {
      slots[DEAL_STEPS.length] = { label: '0', active: !amount, run: () => set(0) }
      slots[TRADE] = {
        label: t('grid.keepStock', { amount }), good: resource, title: t('grid.autoSaleTip'),
        run: () => {
          send({ type: 'autoSale', port, resource, keep: amount })
          open('root')
        },
      }
      slots[BACK] = { label: t('common.back'), run: () => pick(null) }
      return
    }
    const { price } = picked
    slots[DEAL_STEPS.length] = { label: t('grid.all'), active: amount >= max, title: `×${max}`, run: () => set(max) }
    slots[TRADE] = {
      label: `${t(buying ? 'grid.buy' : 'grid.sell')} ×${amount}`,
      good: resource,
      cost: amount * price,
      gain: !buying,
      disabled: amount < 1,
      title: t(buying ? 'grid.buyPrice' : 'grid.sellPrice', { price, seconds }),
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

function ferryCommands(slots: Slots, state: HudState, page: Page, ferry: FerryDraft | null, trade: Trade, blocked: string | undefined, actions: Actions) {
  const { port } = trade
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
    title: blocked ?? (empty ? t('grid.ferryEmpty') : t('grid.giveTip', { seconds: trade.flightSeconds })),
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
    if (trade.autoSale) {
      const { rule, lack } = trade.autoSale
      // В паузе оставляем доступ к отключению правила.
      slots[FERRY + 1] = {
        label: lack && !rule ? t(`grid.${lack}`) : t('grid.autoSale'),
        disabled: !!lack && !rule,
        active: !!rule && !lack && !off,
        ...(rule ? { good: rule.resource } : { building: 'exchange' }),
        title: lack ? t('buildingInfo.exchange') : t('grid.autoSaleTip'),
        run: () => open('autoSale'),
      }
    }
    const blocked = off ? t('hud.switchedOff') : transfer ? t('grid.giveBusyTip') : undefined
    slots[TRADE] = {
      label: t('grid.sell'),
      building: 'spaceport',
      active: !!order,
      hint: sellHint && available,
      disabled: !available && !order,
      title: order ? t('grid.sellingTip') : blocked ?? t('grid.sellTip', { seconds: trade.flightSeconds }),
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
      title: ferryBlocked ?? (allies ? t('grid.giveTip', { seconds: trade.flightSeconds }) : t('grid.noAllies')),
      run: () => open(ferry ? 'ferryGoods' : 'ally'),
    }
  } else if (page === 'ally' || page === 'ferryGoods' || (page === 'ferryMore' && ferry)) {
    ferryCommands(slots, state, page, ferry, trade, ferryBlocked, actions)
  } else if (page === 'buy' || page === 'sell' || page === 'autoSale') {
    if (available || page === 'autoSale') return marketCommands(slots, trade, state.credits, page, deal, actions)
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
