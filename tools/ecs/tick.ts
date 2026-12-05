import type { Scenario, UnitState } from './scenario'
import { CELL, WIDTH, type Frame } from './system'

export { updateUnit } from './system'

export function createFrame(size: number, scenario: Scenario, shared: boolean) {
  const BufferType = shared ? SharedArrayBuffer : ArrayBuffer
  const grid = scenario === 'battle' ? {
    x: new Float64Array(new BufferType(8 * size)),
    y: new Float64Array(new BufferType(8 * size)),
    head: new Int32Array(new BufferType(4 * WIDTH * WIDTH)),
    next: new Int32Array(new BufferType(4 * size)),
  } : null
  const arrivals = scenario === 'logistics' ? new Uint16Array(new BufferType(2 * size)) : null
  return { grid, arrivals }
}

export type TickFrame = Frame

/** Соседи читаются с начала тика. Поступления каждый юнит пишет в свою ячейку. */
export function prepare(frame: TickFrame, size: number, read: (id: number, into: UnitState) => void, state: UnitState) {
  frame.arrivals?.fill(0)
  const grid = frame.grid
  if (!grid) return
  const { x, y, head, next } = grid
  head.fill(-1)
  for (let id = size - 1; id >= 0; id--) {
    read(id, state)
    if (!state.active) continue
    x[id] = state.x
    y[id] = state.y
    const cell = Math.floor(state.y / CELL) * WIDTH + Math.floor(state.x / CELL)
    next[id] = head[cell]
    head[cell] = id
  }
}

