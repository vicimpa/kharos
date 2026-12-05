export const GUTTER = 8
export const CELL_GAP = 4
export const DOCK_PADDING = 10
export const NARROW_WIDTH = 600
const SELECTION_WIDTH = 360
const DESKTOP_CELL = 172

export const topHeight = (width: number) => width < NARROW_WIDTH ? 60 : 46

/** Окна партии на широком экране, узком экране стоя и низком экране лёжа. */
export function hudLayout(width: number, height: number, minimap: number) {
  const portrait = height > width
  const column = !portrait && height < 500
  const screen = Math.max(0, width - 2 * GUTTER)
  const columns = column ? 2 : 4
  const padding = 2 * DOCK_PADDING + (columns - 1) * CELL_GAP
  const wide = width >= SELECTION_WIDTH + columns * DESKTOP_CELL + padding + 3 * GUTTER
  const room = column ? Math.min(316, Math.floor(screen * 0.53)) : screen
  const cellWidth = Math.max(1, Math.min(wide && !portrait ? DESKTOP_CELL : portrait ? room : 156, Math.floor((room - padding) / columns)))
  const dockWidth = columns * cellWidth + padding
  const compact = portrait && cellWidth < 120
  const beside = column || (!portrait && wide)
  return {
    portrait,
    column,
    compact,
    beside,
    columns,
    cellWidth,
    cellHeight: portrait ? compact ? 56 : 52 : 44,
    dockWidth,
    selectionWidth: portrait ? screen : Math.min(SELECTION_WIDTH, beside ? screen - dockWidth - GUTTER : screen),
    minimapSide: Math.min(minimap, Math.floor(Math.min(width, height) * 0.3)),
  }
}

export type HudLayout = ReturnType<typeof hudLayout>
