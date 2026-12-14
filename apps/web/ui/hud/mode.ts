import { t, type Key } from '@kharos/i18n'
import { ROUTE_LIMIT, SALVAGE_RADIUS, SERVE_LIMIT } from '@kharos/sim/logistics'
import type { ModeState } from '../../game/hud/read'
import type { PaveTool } from '../../game/scene'
import type { Ui } from '../frame'
import { COLORS, SHADOW, key } from '../widgets'
import { GUTTER } from './layout'
import type { HudActions } from './view'

function toolName(tool: PaveTool) {
  if (tool === 'remove') return t('grid.remove')
  if (tool === 'wall' || tool === 'gate') return t(`buildings.${tool}`)
  return t(`grid.tools.${tool}`)
}

function modeTip(mode: NonNullable<ModeState>) {
  switch (mode.kind) {
    case 'freight': {
      if (mode.action === 'salvage') {
        const hint = t('freight.tips.salvage', { radius: SALVAGE_RADIUS })
        const count = mode.piles === undefined ? '' : ' ' + t('freight.piles', { count: mode.piles })
        const timer = mode.decay === undefined ? '' : ' ' + t('freight.decay', { seconds: mode.decay })
        return hint + count + timer
      }
      const extra = mode.count !== undefined ? ' ×' + mode.count : mode.cargo ? ' ×' + mode.cargo : ''
      return t(`freight.tips.${mode.action}`) + extra
    }
    case 'carryTarget': return t('mode.tips.carryTarget', { amount: mode.amount, name: t(`goods.${mode.resource}`) })
    case 'placing': return t('mode.tips.placing')
    case 'paving':
      if (mode.tool === 'remove') return t('mode.tips.remove')
      if (!mode.tiles) return t('mode.tips.pavingStart')
      return t('mode.tips.paving', { tiles: mode.tiles, cost: mode.cost }) + (mode.short ? t('mode.tips.pavingShort', { short: mode.short }) : '')
    case 'routing': return t('mode.tips.routing', { stops: `${mode.stops}/${ROUTE_LIMIT}` })
    case 'serving': return t('mode.tips.serving', { count: `${mode.count}/${SERVE_LIMIT}` })
    default: return t(`mode.tips.${mode.kind}`)
  }
}

/** Режим занимает место сетки команд. Касание подтверждает стройку из центра поля. */
export const modeBar = (ui: Ui, mode: NonNullable<ModeState>, width: number, game: HudActions, touch: boolean) => {
  const placement = touch && (mode.kind === 'placing' || mode.kind === 'deploying')
  const done = mode.kind === 'routing' || mode.kind === 'serving' || (mode.kind === 'freight' && mode.count !== undefined)
  const name = mode.kind === 'placing' ? t('mode.placing', { name: t(('buildings.' + mode.building) as Key) })
    : mode.kind === 'freight' ? t(`freight.${mode.action}`)
    : mode.kind === 'paving' ? toolName(mode.tool) : t(('mode.' + mode.kind) as Key)
  const tip = placement ? t(mode.kind === 'placing' ? 'mode.tips.placingTouch' : 'mode.tips.deployingTouch') : modeTip(mode)
  ui.box({ id: 'mode', anchor: { right: GUTTER, bottom: GUTTER }, width, skin: 'panel', padding: 10, direction: 'column', align: 'stretch', gap: 6 }, () => {
    ui.text(name, { color: COLORS.team, wrap: width - 20 })
    ui.text(tip, { font: touch ? 'small' : 'body', color: COLORS.soft, wrap: width - 20 })
    ui.box({ direction: 'row', gap: 6 }, () => {
      if (ui.button('mode:cancel', { grow: 1, height: touch ? 42 : 36 }, () => {
        ui.text(t('mode.cancel'), SHADOW)
        if (!touch) key(ui, 'Esc', COLORS.gold)
      })) game.cancelMode()
      if (placement && ui.button('mode:place', { grow: 1, height: 42, skin: 'button-primary', disabled: !mode.allowed }, () => ui.text(t('mode.place'), SHADOW))) game.confirmPlacement()
      if (done && ui.button('mode:done', { grow: 1, height: touch ? 42 : 36, skin: 'button-primary' }, () => {
        ui.text(t('mode.done'), SHADOW)
        if (!touch) key(ui, 'Enter', COLORS.gold)
      })) game.finishMode()
    })
  })
}
