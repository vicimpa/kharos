import { STEPS } from '../../game/firstSteps'
import type { HudState } from '../../game/hud/state'
import { t } from '@kharos/i18n'
import type { Ui } from '../frame'
import { COLORS, SHADOW, coin, gridText, key } from '../widgets'
import { NARROW_WIDTH, topHeight } from './layout'

const TOP_GUTTER = 6
/** С какой доли выработки энергия на полосе желтеет — по полной нагрузке, когда все потребители в работе. */
const GRID_TIGHT = 0.8

function pulse(ui: Ui) {
  const phase = (ui.now % 1000) / 1000
  // Восемь ступеней: плавнее не разглядеть, а каждая новая — перерисовка холста.
  const level = Math.round((0.65 - 0.35 * Math.cos(phase * Math.PI * 2)) * 8) / 8
  return `rgb(90 169 255 / ${level})`
}

export function topBar(ui: Ui, state: HudState, techOpen: boolean, toggleTech: () => void, touch: boolean, openMenu: () => void) {
  const narrow = ui.width < NARROW_WIDTH
  const height = topHeight(ui.width) - TOP_GUTTER
  ui.box({ anchor: { left: TOP_GUTTER, right: TOP_GUTTER, top: TOP_GUTTER }, height, direction: 'row', align: 'stretch', justify: 'between', gap: TOP_GUTTER, passive: true }, () => {
    resources(ui, state, narrow)
    controls(ui, state, narrow, techOpen, toggleTech, touch, openMenu)
  })
}

function resources(ui: Ui, state: HudState, narrow: boolean) {
  const income = state.income > 0 ? t('hud.perSecond', { amount: state.income }) : ''
  ui.box({
    id: 'top:left', shrink: true, passive: false,
    skin: 'panel', padding: [4, 8], direction: narrow ? 'column' : 'row', align: narrow ? 'start' : 'center', justify: 'center', gap: narrow ? 1 : 12, clip: true,
  }, () => {
    ui.box({ id: 'credits', direction: 'row', align: 'center', gap: 6, shrink: true }, () => {
      coin(ui)
      ui.text(String(state.credits), { font: 'title', color: COLORS.gold, shadow: COLORS.ink, lift: 2 })
      if (income) ui.text(income, { color: COLORS.good, ellipsis: true })
    })
    ui.tip('credits', income ? `${t('common.credits')}: ${state.credits} (${income})` : t('common.credits'))
    ui.box({ direction: 'row', gap: 8, align: 'center', shrink: true }, () => {
      if (state.protection) {
        const protection = t('hud.protection', { left: state.protection })
        ui.box({ id: 'protection', shrink: true }, () => ui.text(protection, { color: COLORS.good, ellipsis: true }))
        ui.tip('protection', `${protection}\n${t('hud.protectionTip')}`)
      }
      const grid = state.powerAlert
      if (grid) {
        let color = COLORS.power
        if (grid.demand > grid.produced || grid.overload) color = COLORS.bad
        else if (grid.peak > grid.produced * GRID_TIGHT) color = COLORS.warn
        ui.box({ id: 'grid', direction: 'row', align: 'center', gap: 6 }, () => {
          ui.text('⚡ ' + grid.demand + '/' + grid.produced, { color })
          if (!narrow) ui.box({ width: 48, height: 8, skin: 'well', padding: 1 }, () => {
            const fill = grid.produced ? Math.min(1, grid.demand / grid.produced) : 1
            ui.box({ width: Math.round(46 * fill), height: 6, background: color })
          })
        })
        ui.tip('grid', gridText(grid))
      }
    })
  })
}

function controls(ui: Ui, state: HudState, narrow: boolean, techOpen: boolean, toggleTech: () => void, touch: boolean, openMenu: () => void) {
  ui.box({ id: 'top:right', shrink: true, passive: false, skin: 'panel', padding: [3, 6], direction: narrow ? 'column' : 'row', align: 'center', justify: 'center', gap: narrow ? 1 : 8 }, () => {
    const clock = () => {
      ui.box({ id: 'clock', direction: 'row', gap: 4 }, () => {
        ui.text(state.clock, { color: COLORS.dim })
        if (state.storm && !narrow) ui.text(t('hud.storm'), { color: COLORS.dim })
      })
      ui.tip('clock', state.storm ? t('hud.clockStorm') : t('hud.clock'))
    }
    if (!narrow) clock()
    ui.box({ direction: 'row', align: 'center', gap: 4, shrink: true }, () => {
      if (!state.editor) {
        const current = state.tech.current && state.tech.topics.find(({ topic }) => topic === state.tech.current)
        const caption = current ? t(`research.${current.topic}`) : t('tech.button')
        const progress = current ? Math.max(0, Math.min(1, current.progress || 0)) : undefined
        const percent = progress === undefined ? '' : `${Math.round(progress * 100)}%`
        const label = current ? `${caption} · ${percent}` : caption
        const hint = state.steps && STEPS[state.steps.indexOf(false)]?.research
        if (ui.button('tech', { active: techOpen, progress, padding: [1, 8], shrink: true, height: 32, label, outline: hint ? pulse(ui) : undefined, gap: 5 }, () => {
          ui.text(caption, { ...SHADOW, ellipsis: true })
          if (current) ui.text(percent, { ...SHADOW, color: COLORS.team })
          if (!touch && !narrow) key(ui, 'R', COLORS.gold)
        })) toggleTech()
        const tip = t('tech.openTip')
        ui.tip('tech', current ? `${label}\n${tip}` : tip)
      }
      if (ui.button('menu', { width: 32, height: 32, padding: 0, label: t('game.menu'), direction: 'column', justify: 'center', gap: 3 }, () => {
        for (let line = 0; line < 3; line++) ui.box({ width: 14, height: 2, background: COLORS.text })
      })) openMenu()
      ui.tip('menu', t('game.menuTip'))
    })
    if (narrow) clock()
  })
}
