import type { Entity } from '@kharos/engine/ecs'
import { keyTile, tileKey } from '@kharos/engine/terrain'
import { siteAt } from '../base/buildings'
import { allied } from '../players/allies'
import { ownerOf, rectDistance } from '../common'
import { Converting, Path, Position, Unit } from '../components'
import { findPathToArea, smoothPath } from './path'
import type { Sim } from '../state'
import { indexedSpace, unitSpace } from './space'
import { JAM_TRIES } from './destination'
import { UNITS, flies, onFoot } from './unitTypes'
import { canStand, fastestOf, roadInSight, terrainSpeed, vehicleReach } from './passability'

interface Target {
  x: number
  y: number
  width: number
  height: number
  radius: number
}

const MARGIN = 0.5
const YIELD_DISTANCE = 6
/** Заливка меньшего размера означает, что тайл в замкнутом кармане. */
export const POCKET_TILES = 48

// Для следующей машины у той же остановки подходят только тайлы, не зависящие от места старта.
// Индекс юнитов живёт один проход. Занятость и путь проверяются заново для каждой машины.
const openAreas = new WeakMap<ReturnType<typeof unitSpace>, ReturnType<typeof approachArea>>()

function approachArea(sim: Sim, target: Target, span: number, air: boolean, foot: boolean, from: number, claimed?: Set<number>) {
  const { x, y, width, height } = target
  const goals = new Set<number>()
  for (let ty = Math.ceil(y - span - 0.5); ty <= Math.floor(y + height + span - 0.5); ty++) {
    for (let tx = Math.ceil(x - span - 0.5); tx <= Math.floor(x + width + span - 0.5); tx++) {
      const distance = rectDistance(x, y, width, height, tx + 0.5, ty + 0.5)
      const key = tileKey(tx, ty)
      if (distance > span || (width > 0 && distance === 0) || claimed?.has(key) || !canStand(sim, air, tx, ty, foot) || siteAt(sim, tx, ty) !== undefined) continue
      goals.add(key)
    }
  }
  // Закрытый карман у здания можно обнаружить короткой заливкой, не обыскивая всю карту со стороны юнита.
  let open = false
  if (!air) {
    const initial = goals.size
    for (const key of goals) {
      const { x, y } = keyTile(key)
      const pocket = vehicleReach(sim, x, y, POCKET_TILES, foot)
      if (pocket.size >= POCKET_TILES) {
        open = goals.size === initial
        break
      }
      if (pocket.has(from)) break
      for (const tile of pocket) goals.delete(tile)
    }
  }
  const area = { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity }
  for (const key of goals) {
    const { x, y } = keyTile(key)
    area.left = Math.min(area.left, x)
    area.top = Math.min(area.top, y)
    area.right = Math.max(area.right, x)
    area.bottom = Math.max(area.bottom, y)
  }
  return { x, y, width, height, span, foot, goals, area, open }
}

/** Подводит юнита к любой свободной точке, откуда он достаёт до цели. Радиус включает вылет от центра юнита. */
export function approachTarget(sim: Sim, entity: Entity, target: Target, radius: number, claimed?: Set<number>) {
  const { world } = sim
  const position = world.get(entity, Position)
  const unit = world.get(entity, Unit)
  if (!position || !unit || world.has(entity, Converting)) return false
  const { x, y, width, height } = target
  const span = Math.max(0, radius - MARGIN) + target.radius
  const fromX = Math.floor(position.x)
  const fromY = Math.floor(position.y)
  const air = flies(unit.type)
  const foot = onFoot(unit.type)
  const size = UNITS[unit.type].radius
  const stand = (tx: number, ty: number) => canStand(sim, air, tx, ty, foot)
  const index = indexedSpace(sim)
  const last = index && !air && !claimed ? openAreas.get(index) : undefined
  const region = last && last.x === x && last.y === y && last.width === width && last.height === height && last.span === span && last.foot === foot
    ? last
    : approachArea(sim, target, span, air, foot, tileKey(fromX, fromY), claimed)
  const { goals, area } = region
  if (!goals.size) {
    world.remove(entity, Path)
    return false
  }

  const space = index ?? unitSpace(sim)
  if (region !== last && region.open && !claimed) openAreas.set(space, region)
  const fastest = fastestOf(unit.type) > 1 && roadInSight(sim, entity) ? 1 / fastestOf(unit.type) : 1
  const slowness = (tx: number, ty: number) => 1 / terrainSpeed(sim, unit.type, tx, ty)
  const ignore = new Set([entity])
  const plan = (taken: ReturnType<typeof space.standing>) => {
    const reached = (tx: number, ty: number) => {
      if (tx < area.left || tx > area.right || ty < area.top || ty > area.bottom) return false
      const key = tileKey(tx, ty)
      return goals.has(key) && !taken.hasTile(tx, ty)
    }
    let tx = fromX
    let ty = fromY
    let points: number[]
    if (air) {
      // Для летающего грузовика путь до точки прямой. Учитываем только занятость самой точки.
      let best = Infinity
      for (const key of goals) {
        if (taken.has(key)) continue
        const { x, y } = keyTile(key)
        const distance = (x + 0.5 - position.x) ** 2 + (y + 0.5 - position.y) ** 2
        if (distance >= best) continue
        best = distance
        tx = x
        ty = y
      }
      if (best === Infinity) return false
      points = [tx + 0.5, ty + 0.5]
    } else {
      const walkable = (x: number, y: number) => (x === fromX && y === fromY) || (stand(x, y) && !taken.hasTile(x, y))
      const path = findPathToArea(walkable, fromX, fromY, area, reached, slowness, fastest)
      if (!path) return false
      const { tiles } = path
      tx = path.x
      ty = path.y
      // Если юнит уже в нужном тайле, его центр всё ещё может быть вне радиуса работы.
      points = tiles.length ? smoothPath(walkable, position.x, position.y, tiles.map(value => value + 0.5), slowness) : [tx + 0.5, ty + 0.5]
    }
    if (goals.has(tileKey(tx, ty))) claimed?.add(tileKey(tx, ty))
    world.set(entity, Path, Path.create({ points, goalX: tx, goalY: ty, roads: fastest < 1, interaction: true }))
    return true
  }

  const planAround = () => plan(space.standing(ignore, size, air, JAM_TRIES))
  if (planAround()) return true
  // Соседи у здания могут уступить проезд. Чужих стоящих и разворачивающиеся MCV по-прежнему объезжаем.
  const owner = ownerOf(sim, entity)
  const reach = span + YIELD_DISTANCE
  space.inRange(x - reach, y - reach, x + width + reach, y + height + reach, air, body => {
    const other = body.entity
    if (other !== entity && !world.has(other, Converting) && rectDistance(x, y, width, height, body.x, body.y) <= reach) {
      const side = ownerOf(sim, other)
      const path = world.get(other, Path)
      if ((side === owner || allied(sim, owner, side)) && (!path || path.tries >= JAM_TRIES)) ignore.add(other)
    }
  })
  if (ignore.size > 1 && planAround()) return true
  world.remove(entity, Path)
  return false
}
