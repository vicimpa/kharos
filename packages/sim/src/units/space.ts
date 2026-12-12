import type { Entity } from '@kharos/engine/ecs'
import { keyTile, tileKey } from '@kharos/engine/terrain'
import { UnitGrid } from './grid'
import { Landing, Path, Position, Unit } from '../components'
import type { Sim } from '../state'
import { MAX_UNIT_RADIUS, UNITS } from './unitTypes'

const CELL = 8

interface Body {
  entity: Entity
  x: number
  y: number
  radius: number
}

function indexUnits(sim: Sim) {
  const { world } = sim
  const ground = new UnitGrid<Body>(CELL)
  const air = new UnitGrid<Body>(CELL)
  world.batch([Position, Unit], (entity, position, unit) => {
    const { kind, radius } = UNITS[unit.type]
    const grid = kind === 'air' && world.get(entity, Landing)?.height !== 0 ? air : ground
    const { x, y } = position
    grid.add(x, y, { entity, x, y, radius })
  })
  const cells: (readonly Body[])[] = []
  const inRange = (left: number, top: number, right: number, bottom: number, flying: boolean, visit: (body: Body) => void) => {
    const grid = flying ? air : ground
    const count = grid.cells(left, top, right, bottom, cells)
    for (let i = 0; i < count; i++) for (const body of cells[i]) visit(body)
  }
  return {
    inRange,
    standing(ignore: ReadonlySet<Entity>, radius: number, air: boolean, jamTries: number) {
      const span = radius + MAX_UNIT_RADIUS
      // Маска одного поиска. Дальние ячейки не обходятся, пустые не выделяют массив тайлов.
      const tiles = new Map<number, Uint8Array | null>()
      // Соседние тайлы пути обычно попадают в ту же ячейку.
      let left = Infinity
      let top = Infinity
      let blocked: Uint8Array | null | undefined
      return {
        has(key: number) {
          const { x, y } = keyTile(key)
          return this.hasTile(x, y)
        },
        hasTile(x: number, y: number) {
          if (x >= left && x < left + CELL && y >= top && y < top + CELL) {
            return !!blocked?.[(y - top) * CELL + x - left]
          }
          const cx = Math.floor(x / CELL)
          const cy = Math.floor(y / CELL)
          const cell = tileKey(cx, cy)
          left = cx * CELL
          top = cy * CELL
          blocked = tiles.get(cell)
          if (blocked === undefined) {
            blocked = null
            const right = left + CELL - 1
            const bottom = top + CELL - 1
            inRange(left - span, top - span, right + span + 1, bottom + span + 1, air, body => {
              // Сетка отдаёт соседние ячейки целиком. До чтения пути отсеиваем тех,
              // кто не достаёт даже до ближайшего центра тайла в этой ячейке.
              const reach = radius + body.radius
              if (left + 0.5 - body.x >= reach || body.x - (right + 0.5) >= reach ||
                  top + 0.5 - body.y >= reach || body.y - (bottom + 0.5) >= reach) return
              if (ignore.has(body.entity)) return
              const path = world.get(body.entity, Path)
              if (path && path.tries < jamTries) return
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

/** Уже собранный индекс этого прохода. Если у цели нет подъездов, обходить мир не придётся. */
export const indexedSpace = (sim: Sim) => scopes.get(sim)?.index
