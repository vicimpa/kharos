import { peakOf, tileKey } from '@kharos/engine/terrain'
import {
  BUILDINGS, type BuildingSpec, type BuildingType, CORE, UNDERGROUND_REACH, canBuild, canDeployAt, canPlace,
  wallStroke,
} from '@kharos/sim/base'
import { Owner, Pave } from '@kharos/sim/components'
import { creditsOf } from '@kharos/sim/economy'
import { isWellPair, pipeAt, pipeStroke, wellsKept } from '@kharos/sim/logistics'
import type { PlayerCommand } from '@kharos/sim/orders'
import {
  DEPOSIT_SIZE, type DigKind, PAVE_LIMIT, buildingWithin, canPave, depositNear, digsIn, ownDigAt, paveCost,
  paveOwnerAt, peakTiles,
} from '@kharos/sim/terrain'
import type { PaveTool, Scene } from '../scene'

/** Где встанет здание, которое игрок сейчас выбирает место: левый верхний тайл основания и годится ли место. */
interface Placement {
  type: BuildingType
  x: number
  y: number
  allowed: boolean
}

/** С какого расстояния от указателя до центра месторождения шахта сама встаёт на него, в тайлах. */
const SNAP = 3

/**
 * Место под выбранное здание или под главное здание, которым развернётся MCV: основание стоит серединой под
 * указателем мыши. Шахта притягивается к месторождению рядом с указателем: попадать в него тайл в тайл не нужно.
 * Вне режима выбора места — null.
 */
export function placementOf(scene: Scene): Placement | null {
  const { camera } = scene
  const tile = scene.touch && !scene.edit ? camera.focus : camera.pointerTile
  if (!tile) return null
  const tileX = Math.floor(tile.x)
  const tileY = Math.floor(tile.y)
  // Место для MCV — то же главное здание серединой под указателем; годится — где он сможет развернуться.
  const { targeting } = scene
  if (targeting?.type === 'deploy') {
    const x = tileX - Math.floor(BUILDINGS[CORE].width / 2)
    const y = tileY - Math.floor(BUILDINGS[CORE].height / 2)
    return { type: CORE, x, y, allowed: canDeployAt(scene.sim, scene.player, targeting.unit, x, y) }
  }
  if (targeting?.type !== 'place') return null
  const type = targeting.building
  const { width, height, extract }: BuildingSpec = BUILDINGS[type]
  let x = tileX - Math.floor(width / 2)
  let y = tileY - Math.floor(height / 2)
  const near = extract && width === DEPOSIT_SIZE ? depositNear(scene.sim, tileX + 0.5, tileY + 0.5, SNAP) : null
  // К месторождению, которого игрок не нашёл, шахта не липнет: иначе выдала бы, где оно.
  const deposit = near && scene.sim.vision.exploredIn(scene.player, near.x, near.y, DEPOSIT_SIZE, DEPOSIT_SIZE) ? near : null
  if (deposit) {
    x = deposit.x
    y = deposit.y
  }
  // Редактору деньги и технологии не нужны: только место.
  return { type, x, y, allowed: scene.edit ? canPlace(scene.sim, type, x, y) : canBuild(scene.sim, scene.player, type, x, y) }
}


/**
 * Колодцы: от тайла, где зажали кнопку, по прямой вдоль длинной стороны протяжки, не дальше UNDERGROUND_REACH, —
 * пара. Без протяжки — один колодец под указателем: он свяжется с уже стоящим по прямой. Протяжка от своего
 * колодца закладывает только второй, а на своей наземной трубе колодец ложится вместо неё.
 */
function wellStrokeOf(scene: Scene, from: { x: number; y: number }, tile: { x: number; y: number }): PaveStroke {
  const horizontal = Math.abs(tile.x - from.x) >= Math.abs(tile.y - from.y)
  const along = horizontal ? tile.x - from.x : tile.y - from.y
  const length = Math.min(Math.abs(along), UNDERGROUND_REACH) * Math.sign(along)
  const end = horizontal ? { x: from.x + length, y: from.y } : { x: from.x, y: from.y + length }
  const tiles = length ? [from.x, from.y, end.x, end.y] : [from.x, from.y]
  const { sim, player } = scene
  const cost = BUILDINGS.well.cost * 2
  // Конец, где свой колодец уже стоит, не закладывают: от него тянут второй. Своя труба в тайле заменится колодцем.
  const kept = wellsKept(sim, player, tiles)
  const fresh = kept.filter((item) => !item).length
  const fits = pipeStroke(sim, player, tiles, 'well').map((ok, i) => ok || kept[i])
  // Без протяжки — один колодец; протянули, но ближе двух тайлов — пару не положить.
  const single = tiles.length === 2
  const valid = (single || isWellPair(tiles)) && fresh > 0
  const price = (cost / 2) * fresh
  // Колодец — стройка, её оплачивают по ходу: кладут и без кредитов.
  return {
    tool: 'well',
    tiles,
    allowed: fits.map((ok) => ok && valid),
    short: fits.map(() => false),
    cost: valid ? price : 0,
  }
}

/** Тайлы, которые накроет укладка покрытия, пока игрок тянет её мышью, и сколько она стоит. */
type PaveStroke = {
  /** Тайлы x, y подряд; allowed — ляжет ли тут покрытие (или снимется), по тайлу. */
  tiles: number[]
  allowed: boolean[]
  /** Класть тут можно, но кредитов на тайл уже не хватает: он не ляжет. По тайлу. */
  short: boolean[]
  /** Цена всего, что ляжет; у снятия — ноль. */
  cost: number
} & (
  | { tool: Exclude<PaveTool, DigKind> }
  // Для землеройных работ подсвечены сами работы; хост собирает их из исходной рамки.
  | { tool: DigKind; frame: number[] }
)

/** Приказ использует те же разрешённые клетки, которые показаны на карте перед отпусканием. */
export function pavingCommand(stroke: PaveStroke, builders: number[], queue: boolean): PlayerCommand | null {
  const tiles = stroke.tiles.filter((_, i) => stroke.allowed[i >> 1])
  if (!tiles.length) return null
  switch (stroke.tool) {
    case 'peak':
    case 'cliff': return { type: 'dig', kind: stroke.tool, tiles: stroke.frame, builders, queue }
    case 'well': return tiles.length === stroke.tiles.length ? { type: 'wells', tiles, builders, queue } : null
    case 'remove': return { type: 'unpave', tiles, builders, queue }
    case 'pipe': return { type: 'pipes', tiles, builders, queue }
    case 'gate': return { type: 'walls', tiles, builders, queue, gate: true }
    case 'wall': return { type: 'walls', tiles, builders, queue }
    case 'foundation':
    case 'road': return { type: 'pave', kind: stroke.tool, tiles, builders, queue }
  }
}

/** Землеройные работы в рамке tiles: подсвечены тайлы каждой работы; на что не хватит кредитов — жёлтым. */
function digStrokeOf(scene: Scene, tool: DigKind, frame: number[]): PaveStroke {
  const { sim, player } = scene
  const credits = creditsOf(sim, player)
  const tiles: number[] = []
  const allowed: boolean[] = []
  const short: boolean[] = []
  let cost = 0
  for (const job of digsIn(sim, player, tool, frame)) {
    const affordable = cost + job.cost <= credits
    if (affordable) cost += job.cost
    const covered = tool === 'peak' ? peakTiles(sim, { x: job.peakX, y: job.peakY, radius: peakOf(sim.land, job.x, job.y)?.radius ?? 0 }) : [job.x, job.y]
    for (let i = 0; i < covered.length; i += 2) {
      tiles.push(covered[i], covered[i + 1])
      allowed.push(affordable)
      short.push(!affordable)
    }
  }
  return { tool, tiles, allowed, short, cost, frame }
}

/**
 * Что покроет протянутая мышью укладка: от тайла, где зажали кнопку, до тайла под указателем. Фундамент и снятие —
 * прямоугольником, дорога, труба и стена — линией с одним изломом: сначала вдоль длинной стороны, потом поперёк. Пока кнопку
 * не зажали — один тайл под указателем. Больше PAVE_LIMIT тайлов разом не кладут. Вне режима укладки — null.
 */
export function paveStrokeOf(scene: Scene): PaveStroke | null {
  const { targeting } = scene
  const tile = scene.camera.pointerTile
  if (targeting?.type !== 'pave' || !tile) return null
  const { tool } = targeting
  const from = targeting.from ?? tile
  const tiles: number[] = []
  if (tool === 'well') return wellStrokeOf(scene, from, tile)
  if (tool === 'road' || tool === 'pipe' || tool === 'wall' || tool === 'gate') {
    const horizontal = Math.abs(tile.x - from.x) >= Math.abs(tile.y - from.y)
    const corner = horizontal ? { x: tile.x, y: from.y } : { x: from.x, y: tile.y }
    const walk = (a: { x: number; y: number }, b: { x: number; y: number }, skipFirst: boolean) => {
      const stepX = Math.sign(b.x - a.x)
      const stepY = Math.sign(b.y - a.y)
      const length = Math.max(Math.abs(b.x - a.x), Math.abs(b.y - a.y))
      for (let i = skipFirst ? 1 : 0; i <= length && tiles.length < PAVE_LIMIT * 2; i++) tiles.push(a.x + stepX * i, a.y + stepY * i)
    }
    walk(from, corner, false)
    walk(corner, tile, true)
  } else {
    for (let y = Math.min(from.y, tile.y); y <= Math.max(from.y, tile.y) && tiles.length < PAVE_LIMIT * 2; y++) {
      for (let x = Math.min(from.x, tile.x); x <= Math.max(from.x, tile.x) && tiles.length < PAVE_LIMIT * 2; x++) tiles.push(x, y)
    }
  }
  if (tool === 'peak' || tool === 'cliff') return digStrokeOf(scene, tool, tiles)
  const { sim, player } = scene
  const allowed: boolean[] = []
  const short: boolean[] = []
  let cost = 0
  if (tool === 'pipe' || tool === 'wall' || tool === 'gate') {
    // Труба и стена — стройки: их оплачивают по ходу, поэтому ложатся и без кредитов, см. orderPipes и orderWalls.
    const price = BUILDINGS[tool].cost
    for (const ok of tool === 'pipe' ? pipeStroke(sim, player, tiles) : wallStroke(sim, player, tiles, tool)) {
      allowed.push(ok)
      short.push(false)
      if (ok) cost += price
    }
    return { tool, tiles, allowed, short, cost }
  }
  // Покрытие оплачивают сразу: кредиты считаются по тайлу в том же порядке, на что не хватит, то и не ляжет.
  const credits = creditsOf(sim, player)
  const covered = new Set<number>()
  if (tool === 'remove') for (let i = 0; i < tiles.length; i += 2) covered.add(tileKey(tiles[i], tiles[i + 1]))
  for (let i = 0; i < tiles.length; i += 2) {
    const x = tiles[i]
    const y = tiles[i + 1]
    if (tool === 'remove') {
      const entity = sim.paving.at(x, y)
      // Разбирают своё покрытие — недостроенное или готовое, которое ещё не разбирают, — трубы с колодцами и здания,
      // целиком попавшие в рамку.
      const pave = entity === undefined ? paveOwnerAt(sim, x, y) === player : sim.world.get(entity, Owner)?.player === player && !sim.world.get(entity, Pave)?.remove
      allowed.push(pave || pipeAt(sim, player, x, y) !== undefined ||
        buildingWithin(sim, player, x, y, covered) !== undefined || ownDigAt(sim, player, x, y) !== undefined)
      short.push(false)
      continue
    }
    const price = canPave(sim, player, tool, x, y) ? paveCost(sim, tool, x, y) : undefined
    const affordable = price !== undefined && cost + price <= credits
    allowed.push(affordable)
    short.push(price !== undefined && !affordable)
    if (affordable) cost += price
  }
  return { tool, tiles, allowed, short, cost }
}
