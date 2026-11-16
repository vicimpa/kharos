import { expect, test } from 'bun:test'
import { DOCK_PADDING, GUTTER, hudLayout } from '@kharos/client/gui/layout'

test('широкий HUD ставит сведения рядом с сеткой 4×3, а мини-карту ограничивает короткая сторона', () => {
  const layout = hudLayout(1280, 800, 360)
  expect(layout.beside).toBe(true)
  expect(layout.columns).toBe(4)
  expect(layout.cellWidth).toBe(172)
  expect(layout.selectionWidth).toBe(360)
  expect(layout.minimapSide).toBe(240)
  expect(layout.dockWidth + layout.selectionWidth + 3 * GUTTER).toBeLessThan(1280)
})

test('док на телефоне стоя занимает доступную ширину и оставляет место для карточки над ним', () => {
  for (const width of [320, 390, 430]) {
    const layout = hudLayout(width, 844, 200)
    expect(layout.portrait).toBe(true)
    expect(layout.compact).toBe(true)
    expect(layout.columns).toBe(4)
    expect(layout.cellHeight).toBe(56)
    expect(layout.beside).toBe(false)
    expect(layout.dockWidth + 2 * GUTTER).toBeLessThanOrEqual(width)
    expect(layout.selectionWidth).toBe(width - 2 * GUTTER)
  }
})

test('на низком экране команды в двух колонках справа, выбранное помещается рядом', () => {
  for (const width of [568, 844]) {
    const layout = hudLayout(width, 390, 200)
    expect(layout.column).toBe(true)
    expect(layout.columns).toBe(2)
    expect(layout.cellWidth).toBeGreaterThan(DOCK_PADDING)
    expect(layout.dockWidth + layout.selectionWidth + 3 * GUTTER).toBeLessThanOrEqual(width)
  }
})
