import { Columns, Frame, Grid, Motion } from './system'

export { advanceRange } from './system'

// Только координатор выделяет объекты. Воркеры получают ссылки в той же линейной памяти.
export function newRow(): Motion { return new Motion() }
export function reals(size: i32): Float64Array { return new Float64Array(size) }
export function links(size: i32): Int32Array { return new Int32Array(size) }
export function amounts(size: i32): Uint16Array { return new Uint16Array(size) }
export function flags(size: i32): Uint8Array { return new Uint8Array(size) }
export function data(view: ArrayBufferView): usize { return view.dataStart }

export function columns(x: Float64Array, y: Float64Array, gx: Float64Array, gy: Float64Array,
  health: Float64Array, cargo: Uint16Array, active: Uint8Array): Columns {
  return new Columns(x, y, gx, gy, health, cargo, active)
}

export function grid(x: Float64Array, y: Float64Array, head: Int32Array, next: Int32Array): Grid {
  return new Grid(x, y, head, next)
}

export function frame(grid: Grid | null, arrivals: Uint16Array | null): Frame {
  return new Frame(grid, arrivals)
}
