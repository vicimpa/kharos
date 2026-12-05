import { emptyUnit, type UnitState } from './scenario'
import { updateUnit, type TickFrame } from './tick'
import type { Columns } from './system'
export type { Columns } from './system'

/** Фиксированная схема строки. Координаты и прочность сохраняют точность обычного number. */
export function createColumns(size: number, shared: boolean): Columns {
  const BufferType = shared ? SharedArrayBuffer : ArrayBuffer
  const real = () => new Float64Array(new BufferType(8 * size))
  return {
    x: real(), y: real(), goalX: real(), goalY: real(), health: real(),
    cargo: new Uint16Array(new BufferType(2 * size)), active: new Uint8Array(new BufferType(size)),
  }
}

export function readRow(columns: Columns, row: number, into: UnitState) {
  into.x = columns.x[row]
  into.y = columns.y[row]
  into.goalX = columns.goalX[row]
  into.goalY = columns.goalY[row]
  into.health = columns.health[row]
  into.cargo = columns.cargo[row]
  into.active = columns.active[row] !== 0
}

export function writeRow(columns: Columns, row: number, unit: UnitState) {
  columns.x[row] = unit.x
  columns.y[row] = unit.y
  columns.goalX[row] = unit.goalX
  columns.goalY[row] = unit.goalY
  columns.health[row] = unit.health
  columns.cargo[row] = unit.cargo
  columns.active[row] = +unit.active
}

/** Итератор и рабочая строка создаются один раз на исполнителя. */
export function columnUpdate(columns: Columns) {
  const state = emptyUnit()
  return (row: number, id: number, frame: TickFrame) => {
    readRow(columns, row, state)
    updateUnit(state, id, frame)
    writeRow(columns, row, state)
  }
}

/** Читает поля текущей фазы и записывает только поля, которые она может изменить. */
function selectiveUpdate(columns: Columns) {
  const state = emptyUnit()
  return (row: number, id: number, frame: TickFrame) => {
    state.x = columns.x[row]
    state.y = columns.y[row]
    state.goalX = columns.goalX[row]
    state.goalY = columns.goalY[row]
    if (frame.grid) state.health = columns.health[row]
    if (frame.arrivals) state.cargo = columns.cargo[row]
    const arrived = updateUnit(state, id, frame)
    columns.x[row] = state.x
    columns.y[row] = state.y
    if (frame.grid) columns.health[row] = state.health
    if (arrived) {
      columns.goalX[row] = state.goalX
      columns.goalY[row] = state.goalY
      columns.cargo[row] = state.cargo
    }
  }
}

export function columnScan(columns: Columns, from = 0, to = columns.x.length, selective = false) {
  const update = selective ? selectiveUpdate(columns) : columnUpdate(columns)
  return (frame: TickFrame) => {
    let active = 0
    for (let id = from; id < to; id++) if (columns.active[id]) {
      update(id, id, frame)
      active++
    }
    return active
  }
}
