import { t } from '@kharos/i18n'
import type { HudState } from '../../game/hud/read'
import { chainOf } from '../commands/sources'
import type { Ui } from '../frame'
import { COLORS, SHADOW, gridText, res } from '../widgets'

/** Подсказки по месту на карте — правее и ниже указателя, а у правого края — левее него. */
export const hoverTips = (ui: Ui, state: HudState, touch: boolean) => {
  const beside = (x: number, y: number) => (x > ui.width - 260 ? { right: ui.width - x + 16, top: y + 16 } : { left: x + 16, top: y + 16 })
  if (state.zoneHover && !state.mode) {
    const { type, grid, stock, capacity, x, y } = state.zoneHover
    const width = Math.min(280, ui.width - 16)
    const centerX = Math.max(width / 2 + 8, Math.min(ui.width - width / 2 - 8, x)) - ui.width / 2
    ui.box({ anchor: touch ? { centerX, ...(y > 180 ? { bottom: ui.height - y + 22 } : { top: y + 22 }) } : beside(x, y), width, skin: 'panel', padding: [6, 8], direction: 'column', gap: 4, passive: true }, () => {
      ui.text(t(`buildings.${type}`), SHADOW)
      ui.text(gridText(grid), { wrap: width - 16, color: grid.demand > grid.produced ? COLORS.bad : COLORS.power })
      if (capacity > 0) {
        ui.box({ direction: 'row', width: width - 16, wrap: true, gap: 4 }, () => {
          for (const { resource, amount } of stock) res(ui, resource, { amount })
          if (!stock.length) ui.text(t('hud.storesEmpty'))
        })
        ui.text(t('hud.stockTip', { capacity }), { color: COLORS.dim, wrap: width - 16 })
      }
    })
    return
  }
  if (state.hover) {
    const { hover } = state
    ui.box({ anchor: beside(hover.x, hover.y), skin: 'panel', padding: [8, 12], direction: 'column', gap: 2, passive: true }, () => {
      ui.box({ direction: 'row', align: 'center', gap: 6 }, () => {
        res(ui, hover.kind)
        ui.text(t('hud.depositTip', { name: t(`goods.${hover.kind}`) }))
        let reserve = t('hud.leftUnknown')
        if (hover.left !== null) {
          if (!hover.visible) reserve = t('hud.lastKnownReserve', { amount: hover.left })
          else reserve = hover.left > 0 ? t('hud.left', { amount: hover.left }) : t('hud.depleted')
        }
        ui.text(reserve, { color: COLORS.dim })
      })
      // Что из него выйдет и через что: руду ещё надо переработать.
      const chain = chainOf(hover.kind, state.tech)
      if (chain) ui.text(chain, { color: COLORS.dim, wrap: 300 })
    })
  }
  if (state.pipeHover) {
    const { pipeHover } = state
    ui.box({ anchor: beside(pipeHover.x, pipeHover.y), skin: 'panel', padding: [8, 12], direction: 'row', align: 'center', gap: 6, passive: true }, () => {
      ui.text(t('hud.network', { buildings: pipeHover.buildings }))
      ui.box({ direction: 'row', align: 'center', gap: 4 }, () => {
        if (pipeHover.stock.length) for (const { resource, amount } of pipeHover.stock) res(ui, resource, { amount, color: COLORS.dim })
        else ui.text(pipeHover.capacity ? t('hud.storesEmpty') : t('hud.noStores'), { color: COLORS.dim })
      })
    })
  }
}
