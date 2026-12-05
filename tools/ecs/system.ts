/// <reference types="assemblyscript/std/portable/index.d.ts" />

export const SIDE = 512
export const CELL = 8
export const WIDTH: i32 = SIDE / CELL
const NEIGHBORS = 24

export class Motion {
  x: f64 = 0
  y: f64 = 0
  goalX: f64 = 0
  goalY: f64 = 0
  health: f64 = 0
  cargo: u16 = 0
}

export class Grid {
  constructor(public x: Float64Array, public y: Float64Array, public head: Int32Array, public next: Int32Array) {}
}

export class Frame {
  constructor(public grid: Grid | null, public arrivals: Uint16Array | null) {}
}

export class Columns {
  constructor(
    public x: Float64Array, public y: Float64Array, public goalX: Float64Array, public goalY: Float64Array,
    public health: Float64Array, public cargo: Uint16Array, public active: Uint8Array,
  ) {}
}

export function updateUnit(unit: Motion, id: i32, frame: Frame): boolean {
  const grid = frame.grid
  const arrivals = frame.arrivals
  const dx = unit.goalX - unit.x
  const dy = unit.goalY - unit.y
  const distance = Math.sqrt(dx * dx + dy * dy)
  const speed = 0.18 + (id % 11) * 0.017
  const fraction = distance > speed ? speed / distance : 1
  let shiftX = dx * fraction
  let shiftY = dy * fraction
  if (grid) {
    const cellX = Math.floor(unit.x / CELL)
    const cellY = Math.floor(unit.y / CELL)
    let seen = 0
    let damage: f64 = 0
    for (let cy = <i32>Math.max(0, cellY - 1); seen < NEIGHBORS && cy <= Math.min(WIDTH - 1, cellY + 1); cy++) {
      for (let cx = <i32>Math.max(0, cellX - 1); seen < NEIGHBORS && cx <= Math.min(WIDTH - 1, cellX + 1); cx++) {
        for (let other = grid.head[cy * WIDTH + cx]; seen < NEIGHBORS && other >= 0; other = grid.next[other]) {
          if (other === id) continue
          seen++
          const ox = unit.x - grid.x[other]
          const oy = unit.y - grid.y[other]
          const near = ox * ox + oy * oy
          if (near < 16) {
            shiftX += ox * (16 - near) * 0.001
            shiftY += oy * (16 - near) * 0.001
            if (near < 4 && (other & 1) !== (id & 1)) damage += 0.025
          }
        }
      }
    }
    unit.health = Math.max(0, unit.health - damage)
  }
  unit.x = Math.min(SIDE - 1, Math.max(0, unit.x + shiftX))
  unit.y = Math.min(SIDE - 1, Math.max(0, unit.y + shiftY))
  if (arrivals && distance <= speed) {
    arrivals[id] = unit.cargo
    unit.cargo = <u16>(5 + id % 19)
    unit.goalX = (unit.goalX + 8 + id % 17) % (SIDE - 4) + 2
    unit.goalY = (unit.goalY + 4 + id % 11) % (SIDE - 4) + 2
    return true
  }
  return false
}

/** Одна рабочая строка на исполнителя. Запись ограничена диапазоном [from, to). */
export function advanceRange(unit: Motion, columns: Columns, frame: Frame, from: i32, to: i32): i32 {
  let active = 0
  for (let id = from; id < to; id++) {
    if (!columns.active[id]) continue
    active++
    unit.x = columns.x[id]
    unit.y = columns.y[id]
    unit.goalX = columns.goalX[id]
    unit.goalY = columns.goalY[id]
    if (frame.grid) unit.health = columns.health[id]
    if (frame.arrivals) unit.cargo = columns.cargo[id]
    const arrived = updateUnit(unit, id, frame)
    columns.x[id] = unit.x
    columns.y[id] = unit.y
    if (frame.grid) columns.health[id] = unit.health
    if (arrived) {
      columns.goalX[id] = unit.goalX
      columns.goalY[id] = unit.goalY
      columns.cargo[id] = unit.cargo
    }
  }
  return active
}
