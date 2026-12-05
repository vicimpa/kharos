import type { Game } from '../../game/start'
import type { HudState } from '../../game/hud/read'
import { buildingCanvas, unitCanvas } from './portraits'
import { t } from '@kharos/i18n'
import { unitStats, unitStatsLine, unitStatsText } from './unitStats'
import type { Ui } from '../frame'
import { COLORS } from '../widgets'
import { selectionStatuses, type BarDraft } from './selectionStatuses'

export type { BarDraft } from './selectionStatuses'

const PORTRAIT = 40
const GROUP_PORTRAIT = 32

export type SelectionActions = Pick<Game, 'lookAtSelection' | 'narrow'>

function selectionTitle({ building, buildings, mixed, site, units }: HudState) {
  if (building === null) return units.map(({ type, count }) => {
    const name = t(`units.${type}`)
    return count > 1 ? `${name} ×${count}` : name
  }).join(', ')
  const name = t(`buildings.${building}`)
  if (buildings > 1) return mixed ? t('hud.buildingsCount', { count: buildings }) : `${name} ×${buildings}`
  if (!site) return name
  return t(site.undo ? 'hud.undoing' : site.demolish ? 'hud.demolition' : 'hud.construction', { name })
}

/** Сведения о выбранном: портрет (или плитки отряда), название, прочность и всё, что здание или отряд делает сейчас. */
export function selectionDetails(ui: Ui, state: HudState, width: number, height: number, actions: SelectionActions, draft: BarDraft, touch: boolean, touchQueue: boolean) {
  const { units, building, production } = state
  const many = units.length > 1 || (units[0]?.count ?? 0) > 1
  const health = building !== null ? (state.health ?? 1) : (state.army?.health ?? 1)
  const stats = building === null && units.length === 1 ? unitStats(units[0].type) : null
  const statsText = stats ? unitStatsText(stats) : ''
  const title = selectionTitle(state)
  // Плиток отряда в ряд — сколько влезает рядом с текстом (до четырёх). Ширина подробностей — остаток: панель без
  // рамки и отступов, без портрета (или плиток) и промежутка.
  const columns = Math.max(1, Math.min(4, Math.floor((width - 24 - 10 - 150 + 4) / 44)))
  const portraitBox = Math.min(48, height - 20)
  const left = many ? columns * 40 + (columns - 1) * 4 : portraitBox
  const text = Math.max(40, width - 24 - left - 10)
  ui.box({ width, height, skin: 'well', padding: [10, 12], direction: 'row', gap: 10 }, () => {
    if (many) {
      ui.box({ direction: 'column', gap: 4, width: left, maxHeight: height - 20, scroll: true, id: 'info:units' }, () => {
        for (let start = 0; start < units.length; start += columns) {
          ui.box({ direction: 'row', gap: 4 }, () => {
            for (const { type, count } of units.slice(start, start + columns)) {
              const unitId = `unit:${type}`
              const click = ui.button(unitId, { width: 40, height: 40, padding: 0, skin: 'well', direction: 'stack' }, () => {
                ui.box({ self: ['center', 'center'] }, () => ui.image(unitCanvas(type, GROUP_PORTRAIT), GROUP_PORTRAIT, GROUP_PORTRAIT))
                if (count > 1) ui.box({ self: ['end', 'end'], padding: [0, 5, 3, 0] }, () => ui.text(String(count), { color: COLORS.bright, shadow: COLORS.ink }))
              })
              ui.tip(unitId, t('hud.narrowTip', { name: t(`units.${type}`) }))
              if (click) actions.narrow(type, click.shift || touchQueue)
            }
          })
        }
      })
    } else {
      const portrait = building !== null ? buildingCanvas(building, PORTRAIT) : unitCanvas(units[0].type, PORTRAIT)
      const click = ui.button('portrait', { width: portraitBox, height: portraitBox, padding: 0, skin: 'well', direction: 'stack' }, () => {
        ui.box({ self: ['center', 'center'] }, () => ui.image(portrait, Math.min(PORTRAIT, portraitBox - 8), Math.min(PORTRAIT, portraitBox - 8)))
        // Прочность — полоской по низу портрета: красной, когда её мало.
        ui.box({ self: ['start', 'end'], width: Math.max(2, Math.round(portraitBox * health)), height: 6, background: health < 0.35 ? COLORS.bad : '#4fd07a' })
      })
      ui.tip('portrait', t('hud.showOnMap'))
      if (click) actions.lookAtSelection()
    }

    ui.box({ id: 'info:details', direction: 'column', gap: 4, grow: 1, maxHeight: height - 20, scroll: true }, () => {
      ui.box({ id: 'info:title', width: text }, () => ui.text(title, { font: 'title', color: COLORS.bright, shadow: COLORS.ink, lift: 2, ellipsis: true }))
      ui.tip('info:title', many ? title : statsText)
      if (production?.exitBlocked) ui.text(t('hud.exitBlocked'), { color: COLORS.warn, wrap: text })
      if (stats) {
        ui.box({ id: 'info:stats', width: text }, () => ui.text(unitStatsLine(stats), { color: COLORS.dim, ellipsis: true }))
        ui.tip('info:stats', statsText)
      }
      selectionStatuses(ui, state, text, draft, touch)
    })
  })
}
