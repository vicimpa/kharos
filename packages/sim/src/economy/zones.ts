import type { Entity, WorldView } from '@kharos/engine/ecs'
import { BUILDINGS, CORE, UNDERGROUND_REACH, buildingSpec, canPlace, type BuildingSpec, type BuildingType } from '../base/buildings'
import { rectDistance } from '../common'
import { Building, Inventory, Owner, Position, Site } from '../components'
import type { GameView, Sim } from '../state'

/** Радиус зоны строительства вокруг главного здания, в тайлах от его центра. */
export const CONTROL_RADIUS = BUILDINGS.command.zone!
/** На сколько тайлов от своего центра расширяет зону любое другое готовое здание. */
export const EXPAND_RADIUS = 5

/** Расстояние от точки (cx, cy) до основания (x, y, width, height): так меряют, задевает ли основание круг. */
export const linkGap = (cx: number, cy: number, x: number, y: number, width: number, height: number) =>
  rectDistance(x, y, width, height, cx, cy)

/** Попадает ли точка хотя бы в один круг. circles — x, y и радиус подряд. */
export function inCircles(circles: readonly number[], x: number, y: number) {
  for (let i = 0; i < circles.length; i += 3) {
    if (Math.hypot(x - circles[i], y - circles[i + 1]) <= circles[i + 2]) return true
  }
  return false
}

/**
 * Зона строительства — она же сеть труб: связная группа готовых зданий и труб игрока. Запас, энергия и доставка
 * у каждой сети свои. Здания связаны трубой или стоят вплотную, сторона к стороне, — но только с таким же зданием:
 * склад со складом, лаборатория с лабораторией. Соседи по углу не связаны.
 */
export interface Zone {
  /** Круги, из которых зона состоит: x, y и радиус подряд. */
  circles: number[]
  /** Готовые здания и трубы сети, начиная с главного здания, если оно в ней есть. */
  buildings: Entity[]
  /** Стройки, к основанию которых подведена труба сети: им сеть везёт материалы. Зону они не расширяют. */
  sites: Entity[]
  /** Граф сети: рёбра a, b и длина в тайлах подряд. Узлы — здания, трубы и стройки. */
  edges: number[]
}

/** Посчитанные сети мира: пересчитываются, только когда появилось или пропало здание или стройка. */
interface Cache {
  zones?: Map<number, Zone[]>
  /** Энергосети, см. allGrids. */
  grids?: Map<number, Zone[]>
  /** В какой сети каждое здание, труба и подключённая стройка. */
  index?: Map<Entity, Zone>
  /** В какой энергосети каждое здание и труба. */
  gridIndex?: Map<Entity, Zone>
}
const caches = new WeakMap<WorldView, Cache>()

function cacheOf(world: WorldView) {
  let cache = caches.get(world)
  if (!cache) {
    const fresh: Cache = {}
    const clear = () => {
      fresh.zones = fresh.index = fresh.grids = fresh.gridIndex = undefined
    }
    const reset = () => {
      clear()
      return clear
    }
    world.observe([Building], reset)
    world.observe([Site], reset)
    caches.set(world, (cache = fresh))
  }
  return cache
}

/** Забыть посчитанные сети: так делают, когда меняется то, за чем кэш сам не следит. */
export const resetZones = (sim: Sim) => {
  const cache = cacheOf(sim.world)
  cache.zones = cache.index = cache.grids = cache.gridIndex = undefined
}

/**
 * Сети труб всех игроков, у каждого игрока — сначала сети с главным зданием. Сеть — связная группа готовых зданий
 * и труб: труба связывает соседние по стороне трубы и здания, колодец — ещё и с ближайшим своим колодцем по прямой
 * (подземный отрезок, см. BuildingSpec.pipe), а здания, стоящие вплотную, связаны и без трубы — стыком, но только
 * с таким же зданием: склады со складами, лаборатории с лабораториями; разным связь даёт только труба.
 * Здание без трубы и соседей — сеть само по себе. Зону сети составляют круги её
 * зданий (BuildingSpec.zone, expand или EXPAND_RADIUS) и труб (PIPE_REACH). Стена в сеть не входит.
 */
export function allZones(sim: GameView): Map<number, Zone[]> {
  const cache = cacheOf(sim.world)
  if (!cache.zones) {
    const index = new Map<Entity, Zone>()
    cache.zones = computeZones(sim, index)
    cache.index = index
  }
  return cache.zones
}

/** Сеть, в которую входит здание, труба или подключённая стройка; undefined — ни в какую. */
export function networkOf(sim: GameView, entity: Entity): Zone | undefined {
  allZones(sim)
  return cacheOf(sim.world).index!.get(entity)
}

const SIDES = [[1, 0], [-1, 0], [0, 1], [0, -1]] as const

/** Временный узел связности. После объединения зона хранится только у корня. */
interface Member {
  entity: Entity
  player: number
  type: BuildingType
  parent?: Member
  zone?: Zone
}

function rootOf(member: Member) {
  let root = member
  while (root.parent) root = root.parent
  while (member.parent && member.parent !== root) {
    const next = member.parent
    member.parent = root
    member = next
  }
  return root
}

function computeZones(sim: GameView, index: Map<Entity, Zone>): Map<number, Zone[]> {
  const { world, occupancy } = sim
  const members = new Map<Entity, Member>()
  world.batch([Building, Owner], (entity, building, owner) => {
    if (world.has(entity, Site) || buildingSpec(building.type).isolated) return
    members.set(entity, { entity, player: owner.player, type: building.type })
  })
  const memberAt = (x: number, y: number) => {
    const entity = occupancy.at(x, y)
    return entity === undefined ? undefined : members.get(entity)
  }
  const edges: number[] = []
  const link = (a: Member, b: Member, length: number) => {
    edges.push(a.entity, b.entity, length)
    const one = rootOf(a)
    const two = rootOf(b)
    if (one !== two) two.parent = one
  }
  world.batch([Position, Building], (entity, position, building) => {
    const kind = buildingSpec(building.type).pipe
    if (!kind) return
    const member = members.get(entity)
    if (!member) return
    for (const [dx, dy] of SIDES) {
      const other = memberAt(position.x + dx, position.y + dy)
      if (!other || other.player !== member.player) continue
      // Две соседние трубы видят друг друга дважды: ребро — от меньшей.
      if (other.entity < entity && buildingSpec(other.type).pipe) continue
      link(member, other, 1)
    }
    if (kind !== 'well') return
    // Подземный отрезок — к ближайшему своему колодцу вправо и вниз: влево и вверх его найдёт тот колодец.
    for (const [dx, dy] of [[1, 0], [0, 1]] as const) {
      for (let step = 2; step <= UNDERGROUND_REACH; step++) {
        const other = memberAt(position.x + dx * step, position.y + dy * step)
        if (!other || other.player !== member.player || buildingSpec(other.type).pipe !== 'well') continue
        link(member, other, step)
        break
      }
    }
  })

  // Здания вплотную: стык — от меньшего к большему, только у зданий одного вида, длина — путь между серединами по
  // сторонам, как у трубы. Разные здания связывает лишь труба.
  world.batch([Position, Building], (entity, position, building) => {
    if (buildingSpec(building.type).pipe) return
    const member = members.get(entity)
    if (!member) return
    for (const other of neighbours(sim, entity, position, building.type)) {
      if (other < entity) continue
      const neighbour = members.get(other)
      if (!neighbour || neighbour.player !== member.player || neighbour.type !== member.type) continue
      const there = world.get(other, Position)!
      const length = Math.abs(there.x - position.x) + Math.abs(there.y - position.y)
      link(member, neighbour, Math.max(1, Math.round(length)))
    }
  })

  const result = new Map<number, Zone[]>()
  for (const member of members.values()) {
    const { entity, player, type } = member
    const root = rootOf(member)
    let zone = root.zone
    if (!zone) {
      root.zone = zone = { circles: [], buildings: [], sites: [], edges: [] }
      let list = result.get(player)
      if (!list) result.set(player, (list = []))
      list.push(zone)
    }
    index.set(entity, zone)
    const position = world.get(entity, Position)!
    const { width, height, zone: own, expand }: BuildingSpec = BUILDINGS[type]
    zone.circles.push(position.x + width / 2, position.y + height / 2, own ?? expand ?? EXPAND_RADIUS)
    if (type === CORE) zone.buildings.unshift(entity)
    else zone.buildings.push(entity)
  }
  for (let i = 0; i < edges.length; i += 3) index.get(edges[i] as Entity)!.edges.push(edges[i], edges[i + 1], edges[i + 2])

  // Стройка входит в сеть первой трубы, подведённой к её основанию сбоку, или здания того же вида, к которому она
  // стоит вплотную: как и готовые, разные здания сеть не связывают.
  for (const [entity, position, site, owner] of world.query(Position, Site, Owner)) {
    if (site.demolish || !world.has(entity, Inventory)) continue
    const { width, height } = BUILDINGS[site.type]
    let zone: Zone | undefined
    const touch = (x: number, y: number) => {
      const other = memberAt(x, y)
      if (!other || other.player !== owner.player) return
      if (other.type !== site.type && !buildingSpec(other.type).pipe) return
      const found = index.get(other.entity)!
      if (zone && zone !== found) return
      if (!zone) {
        found.sites.push(entity)
        index.set(entity, found)
      }
      zone = found
      zone.edges.push(entity, other.entity, 1)
    }
    for (let x = position.x; x < position.x + width; x++) {
      touch(x, position.y - 1)
      touch(x, position.y + height)
    }
    for (let y = position.y; y < position.y + height; y++) {
      touch(position.x - 1, y)
      touch(position.x + width, y)
    }
  }
  // Сети с главным зданием — первыми: по первой сети игрока интерфейс показывает его энергию.
  for (const zones of result.values()) {
    zones.sort((a, b) => Number(isCore(world, b.buildings[0])) - Number(isCore(world, a.buildings[0])))
  }
  return result
}

/**
 * Соседи здания по сторонам основания: здания, что занимают тайлы вплотную к нему слева, справа, сверху и снизу,
 * каждое один раз. По углу соседом не считаются.
 */
function neighbours(sim: GameView, entity: Entity, position: { x: number; y: number }, type: BuildingType): Entity[] {
  const { width, height } = BUILDINGS[type]
  const found: Entity[] = []
  const see = (x: number, y: number) => {
    const other = sim.occupancy.at(x, y)
    if (other !== undefined && other !== entity && !found.includes(other)) found.push(other)
  }
  for (let x = position.x; x < position.x + width; x++) {
    see(x, position.y - 1)
    see(x, position.y + height)
  }
  for (let y = position.y; y < position.y + height; y++) {
    see(position.x - 1, y)
    see(position.x + width, y)
  }
  return found
}

/**
 * Энергосети всех игроков: сети труб, слитые по касанию — основание здания или трубы одной сети задевает круг другой.
 * Энергия и доход считаются по энергосети: трубы расширяют зону, и энергия идёт по всей зоне, а ресурсы — только по
 * трубам своей сети. В энергосети buildings — все её здания и трубы, главное здание первым; edges пусты.
 */
export function allGrids(sim: GameView): Map<number, Zone[]> {
  const cache = cacheOf(sim.world)
  if (!cache.grids) {
    const zones = allZones(sim)
    cache.grids = new Map()
    for (const [player, list] of zones) cache.grids.set(player, mergeTouching(sim.world, list))
  }
  return cache.grids
}

/** Рамка всех оснований и кругов отсекает пары сетей с разных баз. Порядок зданий и кругов может различаться. */
function boundsOf(world: WorldView, { buildings, circles }: Zone) {
  const bases: number[] = []
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity
  for (const entity of buildings) {
    const { x, y } = world.get(entity, Position)!
    const { width, height } = BUILDINGS[world.get(entity, Building)!.type]
    bases.push(x, y, width, height)
    left = Math.min(left, x)
    top = Math.min(top, y)
    right = Math.max(right, x + width)
    bottom = Math.max(bottom, y + height)
  }
  for (let i = 0; i < circles.length; i += 3) {
    const x = circles[i], y = circles[i + 1], radius = circles[i + 2]
    left = Math.min(left, x - radius)
    top = Math.min(top, y - radius)
    right = Math.max(right, x + radius)
    bottom = Math.max(bottom, y + radius)
  }
  return { bases, left, top, right, bottom }
}

function touches(bases: number[], circles: number[]) {
  for (let i = 0; i < bases.length; i += 4) {
    const x = bases[i], y = bases[i + 1], width = bases[i + 2], height = bases[i + 3]
    for (let j = 0; j < circles.length; j += 3) {
      const cx = circles[j], cy = circles[j + 1], radius = circles[j + 2]
      if (cx < x - radius || cx > x + width + radius || cy < y - radius || cy > y + height + radius) continue
      if (linkGap(cx, cy, x, y, width, height) <= radius) return true
    }
  }
  return false
}

/** Сливает сети, задевающие друг друга, в энергосети. Порядок — как у сетей: с главным зданием первыми. */
function mergeTouching(world: WorldView, zones: Zone[]): Zone[] {
  const parent = zones.map((_, i) => i)
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i])))
  const bounds = zones.map(zone => boundsOf(world, zone))
  for (let a = 0; a < zones.length; a++) {
    const one = bounds[a]
    for (let b = a + 1; b < zones.length; b++) {
      const two = bounds[b]
      if (one.right < two.left || one.left > two.right || one.bottom < two.top || one.top > two.bottom) continue
      const first = find(a), second = find(b)
      if (first === second) continue
      if (touches(one.bases, zones[b].circles) || touches(two.bases, zones[a].circles)) parent[second] = first
    }
  }
  const merged = new Map<number, Zone>()
  zones.forEach((zone, i) => {
    const root = find(i)
    const grid = merged.get(root)
    if (!grid) merged.set(root, { circles: [...zone.circles], buildings: [...zone.buildings], sites: [...zone.sites], edges: [] })
    else {
      grid.circles.push(...zone.circles)
      // Главное здание — первым в энергосети.
      if (isCore(world, zone.buildings[0]) && !isCore(world, grid.buildings[0])) grid.buildings.unshift(...zone.buildings)
      else grid.buildings.push(...zone.buildings)
      grid.sites.push(...zone.sites)
    }
  })
  return [...merged.values()]
}

/** Энергосеть, в которую входит здание или труба; undefined — ни в какую. */
export function gridOf(sim: GameView, entity: Entity): Zone | undefined {
  const cache = cacheOf(sim.world)
  if (!cache.gridIndex) {
    const grids = allGrids(sim)
    cache.gridIndex = new Map()
    for (const list of grids.values()) for (const grid of list) for (const member of grid.buildings) cache.gridIndex.set(member, grid)
  }
  return cache.gridIndex.get(entity)
}

/** Энергосети одного игрока. */
export const gridsOf = (sim: GameView, player: number): readonly Zone[] => allGrids(sim).get(player) ?? NONE

const isCore = (world: WorldView, entity: Entity) => world.get(entity, Building)?.type === CORE

const NONE: Zone[] = []

/** Зоны строительства одного игрока. */
export const zonesOf = (sim: GameView, player: number): readonly Zone[] => allZones(sim).get(player) ?? NONE

/** Все зоны игрока одним списком кругов: x, y и радиус подряд. */
export const zoneOf = (sim: GameView, player: number): readonly number[] => zonesOf(sim, player).flatMap((zone) => zone.circles)

/**
 * Задевает ли основание здания чужую зону строительства: в чужих зонах строить нельзя.
 * Проверяются центр и углы основания. Там, где зоны двух игроков перекрываются, не строит ни один.
 */
export function inForeignZone(sim: GameView, player: number, x: number, y: number, width: number, height: number) {
  for (const [other, zones] of allZones(sim)) {
    if (other === player) continue
    for (const { circles } of zones) {
      if (inCircles(circles, x + width / 2, y + height / 2)) return true
      if (inCircles(circles, x, y) || inCircles(circles, x + width, y)) return true
      if (inCircles(circles, x, y + height) || inCircles(circles, x + width, y + height)) return true
    }
  }
  return false
}

/** Основание главного здания должно целиком помещаться на площадке и не пересекать чужую зону. */
export function canSettle(sim: GameView, player: number, x: number, y: number) {
  const { width, height } = BUILDINGS[CORE]
  return canPlace(sim, CORE, x, y) && !inForeignZone(sim, player, x, y, width, height)
}
