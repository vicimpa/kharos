import { World, component } from '@kharos/engine/ecs'
import { columnScan, columnUpdate, createColumns, readRow, writeRow, type Columns } from './columns'
import { applyOrder, copyUnit, emptyUnit, type Order, type UnitState } from './scenario'
import { updateUnit, type TickFrame } from './tick'

const Motion = component('LabMotion', emptyUnit)
const Active = component('LabActive')

export interface Storage {
  read(id: number, into: UnitState): void
  apply(orders: readonly Order[]): void
  advance(frame: TickFrame): number
}

export function ecsStorage(units: readonly Readonly<UnitState>[], batch: boolean): Storage {
  const world = new World()
  const byId = units.map(unit => {
    const entity = world.spawn(Motion(unit))
    if (unit.active) world.add(entity, Active)
    return entity
  })
  return {
    read: (id, into) => copyUnit(world.get(byId[id], Motion)!, into),
    apply(orders) {
      for (const order of orders) {
        const entity = byId[order.id]
        const unit = world.get(entity, Motion)!
        applyOrder(unit, order)
        if (order.toggle) {
          if (unit.active) world.add(entity, Active)
          else world.remove(entity, Active)
        }
      }
    },
    advance(frame) {
      if (batch) return world.batch([Motion, Active], (entity, unit) => updateUnit(unit, entity - 1, frame))
      let active = 0
      for (const [entity, unit] of world.query(Motion, Active)) {
        updateUnit(unit, entity - 1, frame)
        active++
      }
      return active
    },
  }
}

export function objectStorage(units: readonly Readonly<UnitState>[], indexed: boolean): Storage {
  const rows = units.map((unit, id) => ({ ...unit, id }))
  return {
    read: (id, into) => copyUnit(rows[id], into),
    apply(orders) {
      for (const order of orders) applyOrder(rows[order.id], order)
    },
    advance(frame) {
      let active = 0
      if (indexed) {
        for (let id = 0; id < rows.length; id++) if (rows[id].active) {
          updateUnit(rows[id], id, frame)
          active++
        }
      } else {
        for (const unit of rows) if (unit.active) {
          updateUnit(unit, unit.id, frame)
          active++
        }
      }
      return active
    },
  }
}

export function columnStorage(units: readonly Readonly<UnitState>[], backing: boolean | Columns, selective = false) {
  const columns = typeof backing === 'boolean' ? createColumns(units.length, backing) : backing
  units.forEach((unit, id) => writeRow(columns, id, unit))
  const state = emptyUnit()
  return {
    columns,
    read: (id: number, into: UnitState) => readRow(columns, id, into),
    apply(orders: readonly Order[]) {
      for (const order of orders) {
        readRow(columns, order.id, state)
        applyOrder(state, order)
        writeRow(columns, order.id, state)
      }
    },
    advance: columnScan(columns, 0, units.length, selective),
  }
}

/** Активные ID хранятся в начале перестановки. При смене метки достаточно переставить два ID. */
class ActiveRows {
  readonly ids: Uint32Array
  readonly rows: Uint32Array
  count = 0

  constructor(units: readonly Readonly<UnitState>[]) {
    this.ids = new Uint32Array(units.length)
    this.rows = new Uint32Array(units.length)
    let last = units.length
    units.forEach((unit, id) => {
      const row = unit.active ? this.count++ : --last
      this.ids[row] = id
      this.rows[id] = row
    })
  }

  move(id: number, active: boolean) {
    const from = this.rows[id]
    const to = active ? this.count++ : --this.count
    const other = this.ids[to]
    this.ids[to] = id
    this.ids[from] = other
    this.rows[id] = to
    this.rows[other] = from
    return to
  }
}

/** Список активных ID оставляет данные на строке ID. Разделённая таблица переносит всю строку вслед за ID. */
export function activeStorage(units: readonly Readonly<UnitState>[], partitioned: boolean): Storage {
  const columns = createColumns(units.length, false)
  const active = new ActiveRows(units)
  const rowOf = (id: number) => partitioned ? active.rows[id] : id
  units.forEach((unit, id) => writeRow(columns, rowOf(id), unit))
  const state = emptyUnit()
  const swapped = emptyUnit()
  const update = columnUpdate(columns)
  return {
    read: (id, into) => readRow(columns, rowOf(id), into),
    apply(orders) {
      for (const order of orders) {
        const from = rowOf(order.id)
        readRow(columns, from, state)
        applyOrder(state, order)
        let to = from
        if (order.toggle) {
          const slot = active.move(order.id, state.active)
          if (partitioned && slot !== from) {
            to = slot
            readRow(columns, to, swapped)
            writeRow(columns, from, swapped)
          }
        }
        writeRow(columns, to, state)
      }
    },
    advance(frame) {
      const { ids, count } = active
      if (partitioned) {
        for (let row = 0; row < count; row++) update(row, ids[row], frame)
      } else {
        for (let row = 0; row < count; row++) update(ids[row], ids[row], frame)
      }
      return count
    },
  }
}
