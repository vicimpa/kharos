import { t } from '@kharos/i18n'
import { REWARDS, type Reward } from '@kharos/sim/economy'
import type { HudState, TopicView } from '../../game/hud/read'
import type { Ui } from '../frame'
import { COLORS, coin } from '../widgets'

/** Сколько секунд сообщение о награде или новой теме висит на экране. */
const TOAST_SECONDS = 5

/** Что открыла тема: здания, юниты и инструменты покрытия, через запятую. */
const opensOf = (view: TopicView) =>
  [...view.buildings.map((type) => t(`buildings.${type}`)), ...view.units.map((type) => t(`units.${type}`)), ...view.paves.map((kind) => t(`grid.tools.${kind}`))].join(', ')

export function createHudToasts(openTech: () => void) {
  /** Всплывающие сообщения: награды и новые темы — с временем, до которого видны. */
  let rewardsSeen = 0
  let toastsReady = false
  const rewards: { key: string; until: number }[] = []
  let topicsSeen = new Set<string>()
  const learned: { view: TopicView; until: number }[] = []

  /** Всплывающие награды и темы: новые с прошлого опроса — на TOAST_SECONDS. Что было до входа в мир — не новое. */
  const update = (state: HudState, now: number) => {
    const done = state.tech.topics.filter(({ status }) => status === 'done')
    if (toastsReady) {
      const until = now + TOAST_SECONDS * 1000
      for (const key of state.rewards.slice(rewardsSeen)) rewards.push({ key, until })
      // Уменьшение числа открытых тем означает перезапуск мира.
      if (done.length >= topicsSeen.size) {
        for (const view of done) if (!topicsSeen.has(view.topic)) learned.push({ view, until })
      }
    }
    toastsReady = state.loaded
    rewardsSeen = state.rewards.length
    topicsSeen = new Set(done.map(({ topic }) => topic))
    for (const list of [rewards, learned]) {
      for (let i = list.length - 1; i >= 0; i--) if (list[i].until <= now) list.splice(i, 1)
    }
  }

  /** Награды и открытия: по центру, на узком экране под верхними окнами. */
  return (ui: Ui, state: HudState, top: number, touch: boolean) => {
    update(state, ui.now)
    const room = Math.min(ui.width - 24, touch ? 280 : 360)
    if (!rewards.length && !learned.length) return
    ui.box({ anchor: { centerX: 0, top }, direction: 'column', align: 'center', gap: 6 }, () => {
      if (rewards.length) {
        ui.box({ skin: 'gold', maxWidth: room, padding: [touch ? 4 : 10, 14], direction: 'column', gap: 4 }, () => {
          for (const { key } of touch ? rewards.slice(-1) : rewards) {
            ui.box({ direction: 'row', align: 'center', gap: 6 }, () => {
              coin(ui)
              ui.text(`+${REWARDS[key as Reward]}`, { color: COLORS.gold })
              ui.text(t(`rewards.${key as Reward}`), { ellipsis: touch })
            })
          }
        })
      }
      for (const { view, until } of touch ? learned.slice(-1) : learned) {
        const id = `learned:${view.topic}`
        const left = (until - ui.now) / (TOAST_SECONDS * 1000)
        const opens = opensOf(view)
        const click = ui.button(id, { skin: 'panel', direction: 'column', align: 'center', gap: 2, padding: [10, 16], alpha: left > 0.2 ? 1 : Math.round((0.3 + (left / 0.2) * 0.7) * 8) / 8 }, () => {
          ui.flow([t(view.trigger ? 'hud.discovered' : 'hud.researched'), ' ', { text: t(`research.${view.topic}`), color: COLORS.team }], { width: room - 32 })
          if (opens) ui.text(t('hud.opens', { list: opens }), { color: COLORS.soft, wrap: touch ? undefined : room - 32, ellipsis: touch })
          if (touch && learned.length > 1) ui.text(`+${learned.length - 1}`, { color: COLORS.dim })
        })
        ui.tip(id, t('tech.openTip'))
        if (click) openTech()
      }
    })
  }
}
