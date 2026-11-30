import type { Entity } from '@kharos/engine/ecs'
import { keyTile, tileKey } from '@kharos/engine/terrain'
import { Path, Position, Unit } from './components'
import type { Sim } from './sim'
import { flies, MAX_UNIT_RADIUS, UNITS } from './unitTypes'

const CELL = 8

interface Body {
  entity: Entity
  x: number
  y: number
  radius: number
}

function indexUnits(sim: Sim) {
  const { world } = sim
  const layers = [new Map<number, Body[]>(), new Map<number, Body[]>()]
  for (const [entity, position, unit] of world.query(Position, Unit)) {
    const cells = layers[+flies(unit.type)]
    const { x, y } = position
    const key = tileKey(Math.floor(x / CELL), Math.floor(y / CELL))
    let cell = cells.get(key)
    if (!cell) cells.set(key, (cell = []))
    cell.push({ entity, x, y, radius: UNITS[unit.type].radius })
  }
  const inRange = (left: number, top: number, right: number, bottom: number, air: boolean, visit: (body: Body) => void) => {
    const cells = layers[+air]
    const rightCell = Math.floor(right / CELL)
    const bottomCell = Math.floor(bottom / CELL)
    for (let cy = Math.floor(top / CELL); cy <= bottomCell; cy++) {
      for (let cx = Math.floor(left / CELL); cx <= rightCell; cx++) {
        const cell = cells.get(tileKey(cx, cy))
        if (cell) for (const body of cell) visit(body)
      }
    }
  }
  return {
    inRange,
    standing(ignore: ReadonlySet<Entity>, radius: number, air: boolean, jamTries: number) {
      const span = radius + MAX_UNIT_RADIUS
      // Маска одного поиска. Дальние ячейки не обходятся, пустые не выделяют массив тайлов.
      const tiles = new Map<number, Uint8Array | null>()
      return {
        has(key: number) {
          const { x, y } = keyTile(key)
          const cx = Math.floor(x / CELL)
          const cy = Math.floor(y / CELL)
          const cell = tileKey(cx, cy)
          const left = cx * CELL
          const top = cy * CELL
          let blocked = tiles.get(cell)
          if (blocked === undefined) {
            blocked = null
            const right = left + CELL - 1
            const bottom = top + CELL - 1
            inRange(left - span, top - span, right + span + 1, bottom + span + 1, air, body => {
              if (ignore.has(body.entity)) return
              const path = world.get(body.entity, Path)
              if (path && path.tries < jamTries) return
              const reach = radius + body.radius
              const maxX = Math.min(right, Math.floor(body.x + reach))
              const maxY = Math.min(bottom, Math.floor(body.y + reach))
              for (let ty = Math.max(top, Math.floor(body.y - reach)); ty <= maxY; ty++) {
                for (let tx = Math.max(left, Math.floor(body.x - reach)); tx <= maxX; tx++) {
                  if ((tx + 0.5 - body.x) ** 2 + (ty + 0.5 - body.y) ** 2 < reach * reach) {
                    (blocked ??= new Uint8Array(CELL * CELL))[(ty - top) * CELL + tx - left] = 1
                  }
                }
              }
            })
            tiles.set(cell, blocked)
          }
          return !!blocked?.[(y - top) * CELL + x - left]
        },
      }
    },
  }
}

const scopes = new WeakMap<Sim, { index?: ReturnType<typeof indexUnits> }>()

/** В пределах прохода позиции и состав юнитов постоянны. Приказы проверяются по живым компонентам. */
export function withUnitSpace<T>(sim: Sim, run: () => T): T {
  if (scopes.has(sim)) return run()
  scopes.set(sim, {})
  try {
    return run()
  } finally {
    scopes.delete(sim)
  }
}

export function unitSpace(sim: Sim) {
  const scope = scopes.get(sim)
  return scope ? scope.index ??= indexUnits(sim) : indexUnits(sim)
}
