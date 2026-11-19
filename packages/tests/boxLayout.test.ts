import { expect, test } from 'bun:test'
import { layoutPanel, makeBox, positionTooltip } from '@kharos/client/gui/boxLayout'

test('перенос ряда оставляет растущей области высоту до края, а её содержимому — полную высоту', () => {
  const panel = makeBox({ anchor: { left: 10, right: 10, top: 5, bottom: 5 }, padding: [4, 8], align: 'stretch', gap: 4 })
  const header = makeBox({ direction: 'row', wrap: true, gap: 4, align: 'center' })
  header.children.push(makeBox({ width: 50, height: 12 }), makeBox({ width: 58, height: 16 }), makeBox({ width: 42, height: 10 }))
  const body = makeBox({ direction: 'stack', scroll: true, grow: 1, minHeight: 8 })
  const badge = makeBox({ width: 20, height: 10, self: ['end', 'end'] })
  body.children.push(makeBox({ height: 120 }), badge)
  panel.children.push(header, body)

  layoutPanel(panel, 160, 110)
  expect(panel.rect).toEqual({ x: 10, y: 5, width: 140, height: 100 })
  expect(header.children.map(child => child.rect)).toEqual([
    { x: 18, y: 11, width: 50, height: 12 },
    { x: 72, y: 9, width: 58, height: 16 },
    { x: 18, y: 29, width: 42, height: 10 },
  ])
  expect(body.rect).toEqual({ x: 18, y: 43, width: 124, height: 58 })
  expect(body.content).toBe(120)
  expect(badge.rect).toEqual({ x: 122, y: 153, width: 20, height: 10 })

  layoutPanel(panel, 230, 110)
  expect(header.children[2].rect).toEqual({ x: 134, y: 12, width: 42, height: 10 })
  expect(body.rect).toEqual({ x: 18, y: 29, width: 194, height: 72 })
})

test('подсказка уходит от правого края и сохраняет отступ при явной привязке', () => {
  const tip = makeBox({ width: 40, height: 18 })
  positionTooltip(tip, 120, 80, { x: 100, y: 6 })
  layoutPanel(tip, 120, 80)
  expect(tip.rect).toEqual({ x: 46, y: 26, width: 40, height: 18 })
  positionTooltip(tip, 120, 80, { x: 10, y: 60 }, { right: 0, bottom: 0 })
  layoutPanel(tip, 120, 80)
  expect(tip.rect).toEqual({ x: 72, y: 54, width: 40, height: 18 })
})
