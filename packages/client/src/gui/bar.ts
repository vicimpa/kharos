// Компоновка нижних панелей HUD, мини-карта и сетка приказов.

import type { HudState, Stack } from '../game/hud'
import { goodCanvas } from '../game/goodIcons'
import { keyLabel, prefs } from '../game/prefs'
import type { Minimap } from '../game/minimap'
import { buildingCanvas, paveCanvas, unitCanvas } from '../game/portraits'
import { t } from '@kharos/i18n'
import type { Good } from '@kharos/sim-ts'
import { GRID_SIZE, type Slot } from '../ui/commands'
import { markSeen } from '../ui/seen'
import { sourceOf } from '../ui/sources'
import { unitStats } from '../ui/unitStats'
import type { Ui } from './ui'
import { clipText, wrapText } from './text'
import { CELL_GAP, DOCK_PADDING, GUTTER, type HudLayout } from './layout'
import { COLORS, SHADOW, coin, key } from './widgets'
import { selectionDetails, type BarDraft, type SelectionActions } from './selectionDetails'

export type { BarDraft } from './selectionDetails'

/** Сторона картинки в ячейке приказа. */
const TILE = 32

/** Что панели нужно от игры: мини-карта и действия по щелчкам. */
export interface BarActions extends SelectionActions {
  minimap: Minimap
  lookAt(x: number, y: number): void
  moveSelected(x: number, y: number, queue: boolean): void
  send: (command: import('@kharos/sim-ts').Command) => void
  /** Курсор на кнопке здания: на карте видны границы зон. */
  zones(shown: boolean): void
}

/** Мини-карта: левая кнопка (и протяжка) ставит туда камеру, правая шлёт выделенных, Alt — сигнал союзникам. */
export function minimapView(ui: Ui, side: number, actions: BarActions, touch?: { touchPing: boolean; touchQueue: boolean }) {
  const id = 'minimap'
  // Холст карты — пиксель в пиксель с экраном: сторона в пикселях холста интерфейса, рисует его minimap.ts.
  const density = Math.min(2, globalThis.devicePixelRatio || 1)
  const canvas = minimapCanvas(Math.min(1024, Math.round((side - 8) * density)))
  actions.minimap.draw(canvas.getContext('2d')!)
  ui.box({ id, width: side, height: side, skin: 'well', padding: 4 }, () => ui.image(canvas, side - 8, side - 8, { live: true }))
  const held = ui.held(id)
  const click = ui.clicked(id)
  const ping = touch?.touchPing
  if (!held && !click) return
  const rect = ui.rect(id)
  if (!rect) return
  const u = (ui.pointer.x - rect.x - 4) / (rect.width - 8)
  const v = (ui.pointer.y - rect.y - 4) / (rect.height - 8)
  const { x, y } = actions.minimap.tileAt(u, v)
  if (click) {
    if (click.alt || ping) {
      actions.send({ type: 'ping', x, y })
      if (touch) touch.touchPing = false
    } else if (click.button === 2) actions.moveSelected(x, y, click.shift || !!touch?.touchQueue)
    else actions.lookAt(x, y)
  } else if (held && !held.click.alt && !ping) actions.lookAt(x, y)
}

let mapCanvas: HTMLCanvasElement | null = null
/** Холст мини-карты: один на игру, размер — по стороне. */
function minimapCanvas(size: number) {
  mapCanvas ??= document.createElement('canvas')
  if (mapCanvas.width !== size) mapCanvas.width = mapCanvas.height = Math.max(1, size)
  return mapCanvas
}

/** Картинка ячейки: портрет здания или юнита, значок груза или покрытия. */
function slotImage(slot: Slot): HTMLCanvasElement | null {
  if (slot.building) return buildingCanvas(slot.building, TILE)
  if (slot.unit) return unitCanvas(slot.unit, TILE)
  if (slot.good) return goodCanvas(slot.good)
  if (slot.pave) return paveCanvas(slot.pave, TILE)
  return null
}

/** Пульс подсветки ячейки: новая — золотом раз в 1,6 с, подсказка «Первых шагов» — огнями команды раз в секунду. */
function pulse(ui: Ui, rgb: string, period: number, low: number, high: number) {
  const phase = (ui.now % period) / period
  const level = Math.round((low + (high - low) * (0.5 - 0.5 * Math.cos(phase * Math.PI * 2))) * 8) / 8
  return `rgb(${rgb} / ${level})`
}

/**
 * Карточка ячейки: название с клавишей, пояснение, параметры юнита, полная цена и энергия, материалы строками с
 * названием. Чего в хранилищах меньше, чем нужно, — «есть/нужно» и откуда это берётся.
 */
function slotCard(ui: Ui, slot: Slot, hotkey: string, stock: Stack[], width = 264) {
  const stored = (good: Good) => Math.floor(stock.find(({ resource }) => resource === good)?.amount ?? 0)
  const WIDTH = width
  ui.box({ direction: 'column', gap: 4, width: WIDTH, align: 'stretch' }, () => {
    ui.box({ direction: 'row', justify: 'between', align: 'end', gap: 12 }, () => {
      ui.text(slot.label, { font: 'title', color: COLORS.bright })
      if (hotkey) ui.text(hotkey, { font: 'title', color: COLORS.gold })
    })
    if (slot.about) ui.text(slot.about, { color: COLORS.dim, wrap: WIDTH })
    if (slot.title) ui.text(slot.title, { color: slot.about && slot.disabled ? COLORS.warn : COLORS.dim, wrap: WIDTH })
    if (slot.unit) {
      for (const { label, value } of unitStats(slot.unit)) {
        ui.box({ direction: 'row', gap: 10 }, () => {
          ui.box({ width: 90 }, () => ui.text(label, { color: COLORS.dim }))
          ui.text(String(value))
        })
      }
    }
    if (slot.cost !== undefined || slot.power) {
      ui.box({ direction: 'row', align: 'center', gap: 10 }, () => {
        if (slot.cost !== undefined) {
          ui.box({ direction: 'row', align: 'center', gap: 4 }, () => {
            coin(ui)
            ui.text(slot.gain ? `+${slot.cost}` : String(slot.cost), { color: slot.gain ? COLORS.good : COLORS.gold })
          })
        }
        if (slot.power) ui.text(`⚡${slot.power > 0 ? `+${slot.power}` : slot.power}`, { color: COLORS.power })
        if (slot.power && slot.idle !== undefined) ui.text(t('grid.idlePower', { idle: slot.idle }), { color: COLORS.dim })
      })
    }
    for (const { resource, amount } of slot.materials ?? []) {
      const short = stored(resource) < amount
      ui.box({ direction: 'column' }, () => {
        ui.box({ direction: 'row', align: 'center', gap: 6 }, () => {
          ui.image(goodCanvas(resource), 16, 16)
          ui.box({ grow: 1 }, () => ui.text(t(`goods.${resource}`), { ellipsis: true }))
          ui.text(short ? `${stored(resource)}/${amount}` : String(amount), { color: short ? COLORS.warn : COLORS.text })
        })
        if (short) ui.box({ padding: [0, 0, 0, 22] }, () => ui.text(sourceOf(resource), { color: COLORS.dim, wrap: WIDTH - 22 }))
      })
    }
  })
}

/**
 * Сетка команд 4×3: ячейка — кнопка со своей клавишей, картинкой, названием и ценой в кредитах; полная цена с
 * материалами и энергией — в карточке при наведении, над сеткой у правого края.
 */
function commandGrid(ui: Ui, slots: (Slot | null)[], stock: Stack[], layout: HudLayout, actions: BarActions, showDetail: (next: number | null) => void, detail: number | null) {
  const { cellWidth, cellHeight } = layout
  let zones = false
  ui.box({ direction: 'column', gap: CELL_GAP }, () => {
    for (let row = 0; row < 3; row++) {
      ui.box({ direction: 'row', gap: 4 }, () => {
        for (let column = 0; column < 4; column++) {
          const i = row * 4 + column
          const slot = slots[i]
          const hotkey = keyLabel(prefs().gridKeys[i])
          if (!slot) {
            ui.box({ width: cellWidth, height: cellHeight, skin: 'well', alpha: 0.35 })
            continue
          }
          const id = `cell:${i}`
          const picture = slotImage(slot)
          const outline = slot.hint && !slot.disabled ? pulse(ui, '90 169 255', 1000, 0.3, 1) : slot.fresh && !slot.disabled ? pulse(ui, '240 201 90', 1600, 0.2, 0.95) : undefined
          // Отступы — как у кнопки страницы: с картинкой она стоит почти у рамки, без неё текст отходит на 8.
          const click = ui.button(id, { width: cellWidth, height: cellHeight, padding: [0, 6, 0, picture ? 4 : 8], gap: 6, justify: 'start', active: slot.active, disabled: slot.disabled, group: slot.group !== undefined, outline, label: slot.label }, () => {
            if (picture) {
              ui.box({ direction: 'stack' }, () => {
                // Раздел — стопкой из двух карточек: одна выглядывает из-за другой.
                if (slot.group !== undefined) ui.box({ self: ['end', 'start'], width: TILE, height: TILE, background: '#2d4560', padding: [0, 0, 3, 3] })
                ui.box({ width: TILE, height: TILE, background: slot.group !== undefined ? '#1c2b3e' : undefined, padding: slot.good ? 1 : 0 }, () => ui.image(picture, slot.good ? 30 : TILE, slot.good ? 30 : TILE))
                ui.box({ self: ['start', 'start'], background: COLORS.ink, padding: [0, 2] }, () => key(ui, hotkey, slot.disabled ? COLORS.muted : COLORS.gold))
              })
            }
            ui.box({ direction: 'column', grow: 1, gap: 0, clip: true }, () => {
              ui.box({ direction: 'row', gap: 6 }, () => {
                ui.box({ grow: 1 }, () => ui.text(slot.label, { ...SHADOW, color: COLORS.bright, ellipsis: true }))
                if (!picture) key(ui, hotkey, slot.disabled ? COLORS.muted : COLORS.gold)
              })
              ui.box({ direction: 'row', align: 'center', gap: 4 }, () => {
                if (slot.group !== undefined) ui.text(`${slot.group} ▸`, { color: COLORS.dim })
                if (slot.cost !== undefined) {
                  coin(ui)
                  ui.text(slot.gain ? `+${slot.cost}` : String(slot.cost), { ...SHADOW, color: slot.gain ? COLORS.good : slot.short ? COLORS.warn : COLORS.gold })
                }
                if (slot.cost === undefined && slot.materials?.length) ui.text('…', { color: COLORS.dim })
                if (slot.power) ui.text(`⚡${slot.power > 0 ? '+' : ''}${slot.power}`, { color: COLORS.power })
              })
            })
            if (slot.lamp !== undefined) ui.box({ width: 6, height: 6, background: slot.lamp ? COLORS.good : COLORS.bad })
          })
          // Подсказка — карточкой над сеткой, правым краем у указателя.
          if (detail === null) ui.tip(id, () => slotCard(ui, slot, hotkey, stock, 316), cellAnchor(ui, i, 336))
          if (ui.hovered(id) && slot.zones) zones = true
          // Новое под указателем становится знакомым: подсветка с него уходит, а с раздела — когда знакомо всё в нём.
          if (ui.hovered(id) && slot.fresh && slot.seen) markSeen(slot.seen)
          if (ui.clicked(id)?.button === 2) showDetail(i)
          else if (click?.button === 0) {
            showDetail(null)
            slot.run()
          }
        }
      })
    }
  })
  actions.zones(zones)
}

function cellAnchor(ui: Ui, index: number, width: number) {
  const cell = ui.rect(`cell:${index}`) ?? ui.rect('commands')
  if (!cell) return { right: GUTTER, bottom: GUTTER }
  const left = Math.max(GUTTER, Math.min(ui.width - width - GUTTER, cell.x + cell.width / 2 - width / 2))
  return { left, bottom: ui.height - cell.y + 6 }
}

export function floatingBar(ui: Ui, state: HudState, slots: (Slot | null)[], actions: BarActions, draft: BarDraft, layout: HudLayout, touch: boolean, touchQueue: boolean, detail: number | null, showDetail: (index: number | null) => void, top: number, modeHeight: number) {
  const { column, beside, compact, columns, dockWidth, selectionWidth, cellWidth, cellHeight } = layout
  const entries = slots.flatMap((slot, index) => slot ? [{ slot, index }] : [])
  const squeeze = touch || column
  const rows = entries.length ? Math.ceil((squeeze ? entries.length : GRID_SIZE) / columns) : 0
  const wanted = rows * (cellHeight + CELL_GAP) - CELL_GAP + DOCK_PADDING * 2
  const dockHeight = rows ? Math.max(0, Math.min(wanted, ui.height - top - 2 * GUTTER)) : 0
  const dock = dockHeight || modeHeight
  const right = column && dock ? dockWidth + 2 * GUTTER : 0
  const selected = !state.editor && !modeHeight && (state.units.length > 0 || state.building !== null)
  const selectionBottom = GUTTER + (beside || !dockHeight ? 0 : dockHeight + GUTTER)
  const infoHeight = Math.min(compact ? 112 : 174, ui.height - top - selectionBottom - GUTTER)
  const stock = state.stock?.items ?? []
  if (selected && infoHeight >= 48) {
    const anchor = column ? { left: GUTTER, bottom: selectionBottom } : { right: beside && dockHeight ? 2 * GUTTER + dockWidth : GUTTER, bottom: selectionBottom }
    ui.box({ id: 'selection', anchor, skin: 'panel' }, () => {
      selectionDetails(ui, state, selectionWidth, infoHeight, actions, draft, touch, touchQueue)
    })
  }
  if (dockHeight) {
    ui.box({ id: 'commands', anchor: { right: GUTTER, bottom: GUTTER }, width: dockWidth, height: dockHeight, direction: 'column', gap: CELL_GAP, padding: DOCK_PADDING, skin: 'panel', scroll: dockHeight < wanted }, () => {
      if (!squeeze) return commandGrid(ui, slots, stock, layout, actions, showDetail, detail)
      for (let row = 0; row < rows; row++) {
        ui.box({ direction: 'row', gap: 4 }, () => {
          for (const { slot, index } of entries.slice(row * columns, (row + 1) * columns)) {
            const id = `cell:${index}`
            const picture = slotImage(slot)
            const vertical = compact
            const cost = slot.cost === undefined ? '' : `${slot.gain ? '+' : ''}${slot.cost}`
            const outline = slot.hint && !slot.disabled ? pulse(ui, '90 169 255', 1000, 0.3, 1) : slot.fresh && !slot.disabled ? pulse(ui, '240 201 90', 1600, 0.2, 0.95) : undefined
            const color = slot.gain ? COLORS.good : slot.short ? COLORS.warn : COLORS.gold
            const click = ui.button(id, { width: cellWidth, height: cellHeight, padding: 3, direction: 'stack', active: slot.active, disabled: slot.disabled, group: slot.group !== undefined, outline, clip: true, label: slot.label }, () => {
              const labelWidth = cellWidth - (picture && !vertical ? 29 : 6)
              const lines = wrapText('small', slot.label, labelWidth)
              const label = lines.length > 2 ? `${lines[0]}\n${clipText('small', lines.slice(1).join(' '), labelWidth)}` : lines.join('\n')
              ui.box({ self: ['center', 'center'], direction: vertical ? 'column' : 'row', align: 'center', justify: 'center', gap: 2 }, () => {
                if (picture) ui.image(picture, 23, 23)
                ui.box({ width: labelWidth }, () => ui.text(label, { ...SHADOW, font: 'small', ellipsis: true }))
              })
              if (cost) ui.box({ self: ['end', 'start'], skin: 'well', padding: [0, 2], direction: 'row', align: 'center', gap: 2 }, () => {
                coin(ui, 10)
                ui.text(cost, { ...SHADOW, font: 'small', color })
              })
              if (slot.lamp !== undefined) ui.box({ self: ['start', 'start'], width: 6, height: 6, background: slot.lamp ? COLORS.good : COLORS.bad })
            })
            const details = ui.clicked(id)
            if (details && (details.long || details.button === 2)) {
              showDetail(index)
              if (slot.seen) markSeen(slot.seen)
            } else if (click?.button === 0) {
              if (slot.seen) markSeen(slot.seen)
              slot.run()
            }
          }
        })
      }
    })
  }
  if (squeeze || !dockHeight) actions.zones(false)
  const bottom = layout.portrait ? (selected && infoHeight >= 48 ? selectionBottom + infoHeight : dock ? dock + GUTTER : 0) : 0
  return { bottom, right, dockHeight }
}

export function commandDetails(ui: Ui, slot: Slot, index: number, stock: Stack[], touch: boolean, close: () => void) {
  const width = Math.min(340, ui.width - 2 * GUTTER)
  const anchor = cellAnchor(ui, index, width)
  const bottom = Math.max(GUTTER, Math.min(anchor.bottom, ui.height - 180))
  const hotkey = touch ? '' : keyLabel(prefs().gridKeys[index])
  ui.box({ id: 'slot:sheet', anchor: { ...anchor, bottom }, width, direction: 'column', skin: 'panel', padding: 12, gap: 8 }, () => {
    ui.box({ id: 'slot:card', scroll: true, maxHeight: Math.max(44, ui.height - bottom - 84), direction: 'column' }, () => slotCard(ui, slot, hotkey, stock, width - 24))
    ui.box({ direction: 'row', justify: 'between', gap: 4 }, () => {
      if (ui.button('slot:run', { grow: 1, height: 44, disabled: slot.disabled, skin: 'button-primary' }, () => ui.text(slot.label, { ...SHADOW, ellipsis: true }))) {
        close()
        slot.run()
      }
      if (ui.button('slot:close', { width: 44, height: 44, label: t('mode.cancel') }, () => ui.text('×', SHADOW))) close()
    })
  })
}
