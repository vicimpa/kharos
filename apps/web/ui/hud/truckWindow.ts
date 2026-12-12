import type { HudState } from '../../game/hud/state'
import { t } from '@kharos/i18n'
import type { Good } from '@kharos/sim/economy'
import type { PlayerCommand } from '@kharos/sim/orders'
import type { Ui } from '../frame'
import { COLORS, SHADOW, res } from '../widgets'
import type { HudActions } from './view'

const CARRY_STEP = 10

export function createTruckWindow() {
  let pickedCargo: { building: number; resource: Good; amount: number } | null = null
  return function drawTruckWindow(ui: Ui, state: HudState, game: HudActions) {
    const menu = state.truckMenu!
    const units = state.haul!.units
    if (pickedCargo && pickedCargo.building !== menu.building) pickedCargo = null
    const chosen = pickedCargo
    const item = menu.take.find(({ resource }) => resource === chosen?.resource)
    const available = item?.amount ?? 0
    const amount = chosen ? Math.max(1, Math.min(available, chosen.amount)) : 0
    const name = menu.type ? t(`buildings.${menu.type}`) : ''
    const close = () => game.truckMenu(null)
    const order = (command: PlayerCommand) => {
      game.send(command)
      close()
    }
    const width = Math.min(440, ui.width - 24)
    ui.box({ id: 'truck:backdrop', anchor: { left: 0, right: 0, top: 0, bottom: 0 }, background: 'rgb(0 0 0 / 0.35)' })
    if (ui.clicked('truck:backdrop')) return close()
    const goods = (list: { resource: Good; amount: number }[], prefix: string, pick: (resource: Good, have: number) => void, active?: Good) => {
      ui.box({ direction: 'column', gap: 4, align: 'stretch' }, () => {
        for (const { resource, amount: have } of list) {
          if (ui.button(`${prefix}:${resource}`, { height: 36, padding: [0, 10], justify: 'start', active: active === resource }, () => {
            res(ui, resource, { amount: have })
            ui.text(t(`goods.${resource}`), SHADOW)
          })) pick(resource, have)
        }
      })
    }
    ui.box({ id: 'truck', anchor: { centerX: 0, centerY: 0 }, width, maxHeight: ui.height - 24, scroll: true, skin: 'panel', padding: [16, 18], direction: 'column', gap: 10, align: 'stretch' }, () => {
      ui.box({ direction: 'row', align: 'center', gap: 8 }, () => {
        ui.box({ grow: 1 }, () => ui.text(t('truck.title', { name }), { color: COLORS.bright, wrap: width - 90 }))
        if (ui.button('truck:close', { height: 36, padding: [0, 10] }, () => ui.text('✕', SHADOW))) close()
        ui.tip('truck:close', t('truck.closeTip'))
      })
      if (menu.take.length) {
        ui.box({ direction: 'column', gap: 6, align: 'stretch' }, () => {
          ui.text(t('truck.take'), { color: COLORS.soft })
          goods(menu.take, 'truck:take', (resource, have) => (pickedCargo = { building: menu.building, resource, amount: have }), chosen?.resource)
          if (chosen && available >= 1) {
            const plane = state.freight?.plane
            if (plane && !plane.flight && item?.air) {
              const load = Math.min(amount, item.air)
              if (ui.button('truck:flight', { height: 36, skin: 'button-primary' }, () => ui.text(t('freight.flyTo') + ' ×' + load, SHADOW))) {
                game.freight({ kind: 'flyTo', plane: plane.plane, units: plane.units, cargo: { from: menu.building, resource: chosen.resource, amount: load } })
              }
            }
            ui.box({ direction: 'row', align: 'center', gap: 4 }, () => {
              if (ui.button('truck:less', { height: 36, padding: [0, 10], disabled: amount <= 1 }, () => ui.text(`−${CARRY_STEP}`, SHADOW))) pickedCargo = { ...chosen, amount: Math.max(1, amount - CARRY_STEP) }
              ui.box({ minWidth: 56, direction: 'row', justify: 'center' }, () => res(ui, chosen.resource, { amount }))
              if (ui.button('truck:more', { height: 36, padding: [0, 10], disabled: amount >= available }, () => ui.text(`+${CARRY_STEP}`, SHADOW))) pickedCargo = { ...chosen, amount: Math.min(available, amount + CARRY_STEP) }
              if (ui.button('truck:all', { height: 36, padding: [0, 10], active: amount >= available }, () => ui.text(t('grid.all'), SHADOW))) pickedCargo = { ...chosen, amount: available }
              if (ui.button('truck:where', { height: 36, padding: [0, 10], skin: 'button-primary' }, () => ui.text(t('truck.where'), SHADOW))) game.carry({ from: menu.building, resource: chosen.resource, amount })
              ui.tip('truck:where', t('truck.whereTip', { capacity: menu.capacity }))
            })
          }
        })
      }
      if (menu.unload.length) {
        ui.box({ direction: 'column', gap: 6, align: 'stretch' }, () => {
          ui.text(t('truck.unload'), { color: COLORS.soft })
          goods(menu.unload, 'truck:unload', (resource, have) => order({ type: 'carry', units, from: -1, to: menu.building, resource, amount: have }))
        })
      }
      if (menu.mine || menu.supply) {
        ui.box({ direction: 'column', gap: 6, align: 'stretch' }, () => {
          if (menu.mine && ui.button('truck:mine', { height: 36, padding: [0, 10], justify: 'start' }, () => ui.text(t('truck.mine'), SHADOW))) order({ type: 'haul', units, mine: menu.building })
          if (menu.supply && ui.button('truck:supply', { height: 36, padding: [0, 10], justify: 'start' }, () => ui.text(t('truck.supply'), SHADOW))) order({ type: 'supply', units, target: menu.building })
        })
      }
      if (!menu.take.length && !menu.unload.length && !menu.mine && !menu.supply) ui.text(t('truck.nothing'), { color: COLORS.soft, wrap: width - 36 })
    })
  }
}
