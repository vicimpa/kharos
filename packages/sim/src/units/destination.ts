import type { Entity } from '@kharos/engine/ecs'
import { airborne, UNITS, flies, onFoot } from './unitTypes'
import { tileKey } from '@kharos/engine/terrain'
import { isOwn } from '../common'
import { Converting, Path, Position, Unit } from '../components'
import { SEARCH_LIMIT, beyondWindow, findPath, searchCut, smoothPath } from './path'
import type { GameView, Sim } from '../state'
import { unitSpace } from './space'
import { fastestOf, freeTilesNear, inBounds, isWalkable, roadInSight, terrainSpeed, vehicleReach } from './passability'

/**
 * Тайлы, занятые стоящими юнитами: путь прокладывается в обход них. Идущие юниты сюда не попадают —
 * к тому времени, как до них дойдут, они уйдут; с ними юнит расходится на ходу, см. movement.ts.
 * ignore — кого не считать: сам идущий и те, кто трогается вместе с ним. radius — радиус идущего:
 * тайл занят, если, встав в его центр, идущий задел бы стоящего. Так крупная машина не лезет в щель между соседями.
 * air — считать летающих, а не наземных: друг другу они не мешают. jammed — считать и застрявших в заторе.
 */
function standingUnits(sim: Sim, ignore: ReadonlySet<Entity>, radius: number, air = false, jammed = false) {
  return unitSpace(sim).standing(ignore, radius, air, jammed ? JAM_TRIES : Infinity)
}

/**
 * После скольких перепрокладок пути подряд юнит считается застрявшим в заторе: сам он дальше ищет путь в обход
 * таких же застрявших, а не сквозь них, см. orderMove и movement.ts.
 */
export const JAM_TRIES = 3

/** Сколько тайлов осматривает поиск пути, когда к цели надо только подойти на расстояние. */
const APPROACH_LIMIT = 3000

/** Во сколько раз дольше ищется путь, если обычный поиск не дошёл до цели: см. orderMove. */
const LONG_SEARCH = 4
/**
 * Сколько тайлов заливает проверка кармана перед долгим поиском: цель в замкнутом месте меньше этого, куда юниту
 * не попасть, долго не ищется — поиск осмотрел бы всё, до чего дотянется, и не дошёл бы.
 */
const LONG_POCKET = 1000
/** На сколько колец от цели, в которую не встать (здание, гора), ищется тайл, куда встать можно. */
const STAND_RADIUS = 8

/**
 * Ближайший к (x, y) тайл, где наземный юнит может стоять и где нет стоящих (taken), не дальше STAND_RADIUS колец;
 * среди равноудалённых — ближний к (fromX, fromY). undefined — такого нет.
 */
function nearestStand(sim: Sim, x: number, y: number, fromX: number, fromY: number, foot: boolean, taken: ReturnType<typeof standingUnits>) {
  for (let ring = 1; ring <= STAND_RADIUS; ring++) {
    let best: { x: number; y: number } | undefined
    let bestOrder = Infinity
    for (let dy = -ring; dy <= ring; dy++) {
      for (let dx = -ring; dx <= ring; dx++) {
        if (Math.max(Math.abs(dx), Math.abs(dy)) !== ring) continue
        const tileX = x + dx
        const tileY = y + dy
        if (!isWalkable(sim, tileX, tileY, foot) || taken.hasTile(tileX, tileY)) continue
        const order = (dx * dx + dy * dy) * 1e6 + (tileX - fromX) ** 2 + (tileY - fromY) ** 2
        if (order >= bestOrder) continue
        best = { x: tileX, y: tileY }
        bestOrder = order
      }
    }
    if (best) return best
  }
  return undefined
}

/**
 * Отправляет юнит в тайл (x, y): прокладывает путь и кладёт его в компонент Path.
 * Стоящих юнитов путь обходит; если в самой цели кто-то стоит, юнит идёт на свободный тайл рядом.
 * Если идти некуда, юнит остаётся на месте.
 * ignore — кто из стоящих юнитов не препятствие; tries — который раз прокладывается путь к этой цели.
 * near — на сколько тайлов достаточно подойти к цели; тогда сама цель может быть занята или недоступна.
 * limit — сколько тайлов можно осмотреть в поиске пути; по умолчанию — сколько позволяет path.ts.
 */
export function orderMove(sim: Sim, entity: Entity, x: number, y: number, ignore?: ReadonlySet<Entity>, tries = 0, near = 0, limit?: number) {
  const { world } = sim
  const position = world.get(entity, Position)
  // Юнит, который разворачивается, с места не трогается.
  if (!position || world.has(entity, Converting)) return
  const { type } = world.get(entity, Unit)!
  const air = flies(type)
  // Застрявший в заторе объезжает таких же застрявших: сквозь них путь уже не вышел.
  const jam = tries >= JAM_TRIES
  const taken = standingUnits(sim, ignore ?? new Set([entity]), UNITS[type].radius, air, jam)
  if (!near && taken.hasTile(x, y)) {
    const [freeX, freeY] = freeTilesNear(sim, x, y, 1, 1, taken, air, onFoot(type))
    if (freeX === undefined) return void world.remove(entity, Path)
    x = freeX
    y = freeY
  }
  if (air) {
    // Летающему преград нет: он летит к цели по прямой.
    if (!inBounds(sim, x, y)) return void world.remove(entity, Path)
    world.set(entity, Path, Path.create({ points: [x + 0.5, y + 0.5], goalX: x, goalY: y, tries, near }))
    return
  }
  const fromX = Math.floor(position.x)
  const fromY = Math.floor(position.y)
  const foot = onFoot(type)
  // В цель не встать — на здании, в горе: юнит идёт на ближайший к ней тайл, куда встать можно. Иначе поиск осмотрел
  // бы всё, до чего дотянется, так и не дойдя, — и так при каждой перепрокладке.
  if (!near && !(x === fromX && y === fromY) && !isWalkable(sim, x, y, foot)) {
    const stand = nearestStand(sim, x, y, fromX, fromY, foot, taken)
    if (stand) {
      x = stand.x
      y = stand.y
    }
  }
  // Свой тайл проходим всегда: иначе юнит, вставший вплотную к соседу, не смог бы тронуться.
  const walkable = (tileX: number, tileY: number) => {
    if (tileX === fromX && tileY === fromY) return true
    return isWalkable(sim, tileX, tileY, foot) && !taken.hasTile(tileX, tileY)
  }
  // Шаг по тайлу стоит столько, сколько по нему ехать: медленные пески и болота путь объезжает, если выходит быстрее.
  const slowness = (tileX: number, tileY: number) => 1 / terrainSpeed(sim, type, tileX, tileY)
  // Подход на расстояние ищется недолго: не вышло обойти — юнит встанет поближе и попробует оттуда.
  // Оценка с запасом на дорогу дороже обычной — поиск осматривает больше тайлов; нужна она, только если дорога в виду.
  const fastest = fastestOf(type) > 1 && roadInSight(sim, entity) ? 1 / fastestOf(type) : 1
  let tiles = findPath(walkable, fromX, fromY, x, y, near, near ? APPROACH_LIMIT : limit, slowness, fastest)
  // С ценой шага поиск осматривает в разы больше тайлов: в лабиринте песков и болот он упирается в лимит раньше,
  // чем дойдёт, хотя путь есть. Тогда — ещё раз с запасом. Путь без цены шага не годится: он ведёт напрямик через
  // едкое болото, и оно сжигает грузовик в дороге.
  const reaches = (path: number[]) => {
    if (!path.length) return fromX === x && fromY === y
    const dx = path[path.length - 2] - x
    const dy = path[path.length - 1] - y
    return dx * dx + dy * dy <= near * near
  }
  // Поиск оборвала норма тика, а не преграда: прежний путь остаётся как был, юнит попробует в следующий тик.
  if (searchCut() && !reaches(tiles)) return
  // Долгий поиск — только если цель не в замкнутом кармане, куда отсюда не попасть: туда не дойдёт и он.
  const open = () => {
    const pocket = vehicleReach(sim, x, y, LONG_POCKET, foot)
    return pocket.size >= LONG_POCKET || pocket.has(tileKey(fromX, fromY))
  }
  if (!near && !reaches(tiles) && !beyondWindow(fromX, fromY, x, y) && open()) {
    const longer = findPath(walkable, fromX, fromY, x, y, near, (limit ?? SEARCH_LIMIT) * LONG_SEARCH, slowness, fastest)
    if (reaches(longer)) tiles = longer
  }
  // Уже достаточно близко, а идти всё равно велят: значит, надо подойти вплотную. Цель рядом — и искать недолго.
  if (near && !tiles.length && (fromX - x) ** 2 + (fromY - y) ** 2 <= near * near) return orderMove(sim, entity, x, y, ignore, tries, 0, APPROACH_LIMIT)
  // Юнит идёт по центрам тайлов.
  const points = smoothPath(
    walkable,
    position.x,
    position.y,
    tiles.map((value) => value + 0.5),
    slowness,
  )
  if (points.length) world.set(entity, Path, Path.create({ points, goalX: x, goalY: y, tries, near, roads: fastest < 1 }))
  // Из затора пока не выбраться: приказ остаётся, юнит попробует снова.
  else if (!jam) world.remove(entity, Path)
}

interface Formation {
  units: Entity[]
  radius: number
  air: boolean
  foot: boolean
}

/**
 * Отправляет группу к тайлу (x, y): каждому юниту достаётся свой тайл рядом с целью.
 * Летающие и наземные расходятся по местам порознь: друг другу они не мешают.
 */
export function orderGroupMove(sim: Sim, all: Entity[], x: number, y: number) {
  const ground: Formation = { units: [], radius: 0, air: false, foot: true }
  const flying: Formation = { units: [], radius: 0, air: true, foot: false }
  for (const entity of all) {
    const { type } = sim.world.get(entity, Unit)!
    const group = flies(type) ? flying : ground
    group.units.push(entity)
    group.radius = Math.max(group.radius, UNITS[type].radius)
    group.foot &&= onFoot(type)
  }
  if (ground.units.length) aimGroup(sim, ground, x, y)
  if (flying.units.length) aimGroup(sim, flying, x, y)
}

/** Проходимость и занятость мест считаются раз для всей группы одного слоя. */
function aimGroup(sim: Sim, group: Formation, x: number, y: number) {
  const { units, radius, air, foot } = group
  const taken = standingUnits(sim, new Set(units), radius, air)
  const tiles = freeTilesNear(sim, x, y, units.length, 0, taken, air, foot)
  if (!tiles.length) return
  const { world } = sim
  for (let i = 0; i < units.length; i++) {
    const entity = units[i]
    if (world.has(entity, Converting)) continue
    const at = Math.min(i * 2, tiles.length - 2)
    const x = tiles[at]
    const y = tiles[at + 1]
    const path = Path.create()
    path.points.push(x + 0.5, y + 0.5)
    path.goalX = x
    path.goalY = y
    path.direct = !air
    world.set(entity, Path, path)
  }
}

/** Рассылает юнитов по тайлам (x, y подряд), каждого в свой. Друг другу юниты group не препятствие. */
function sendToTiles(sim: Sim, units: Entity[], tiles: number[], group: ReadonlySet<Entity>) {
  if (!tiles.length) return
  units.forEach((entity, i) => {
    // Мест может оказаться меньше, чем юнитов; тогда лишние идут в последнее.
    const at = Math.min(i * 2, tiles.length - 2)
    orderMove(sim, entity, tiles[at], tiles[at + 1], group)
  })
}

/** Наземные юниты, чей центр лежит внутри прямоугольника в тайлах. Летающие не в счёт: земли они не занимают. */
export function unitsIn(sim: GameView, x: number, y: number, width: number, height: number) {
  const inside: Entity[] = []
  for (const [entity, position, unit] of sim.world.query(Position, Unit)) {
    if (airborne(sim, entity, unit.type)) continue
    if (position.x >= x && position.x < x + width && position.y >= y && position.y < y + height) inside.push(entity)
  }
  return inside
}

/**
 * Отправляет юнитов, оказавшихся внутри основания здания, на свободные тайлы рядом.
 * inside — кого именно отправлять; по умолчанию всех, кто там есть.
 */
function evictUnits(sim: Sim, x: number, y: number, width: number, height: number, inside = unitsIn(sim, x, y, width, height)) {
  if (!inside.length) return
  const group = new Set(inside)
  const taken = standingUnits(sim, group, UNITS.mcv.radius)
  // Путь наружу идёт и сквозь тех, кто стоит вплотную к основанию: они уступят дорогу. Иначе строитель, которого
  // обступили свои, — соседний строитель, боец, — а с других сторон здания и трубы, не выходил бы с площадки никогда.
  const passable = new Set([...group, ...unitsIn(sim, x - EVICT_MARGIN, y - EVICT_MARGIN, width + EVICT_MARGIN * 2, height + EVICT_MARGIN * 2)])
  sendToTiles(sim, inside, freeTilesNear(sim, x + Math.floor(width / 2), y + Math.floor(height / 2), inside.length, 1, taken), passable)
}

/** На сколько тайлов вокруг основания стоящие юниты не мешают выселенному выйти, см. evictUnits. */
const EVICT_MARGIN = 2

/**
 * Освобождает прямоугольник в тайлах под здание игрока player и говорит, свободен ли он. Свои стоящие юниты
 * с evict уходят сами; тех, кто едет, не трогают: проедут. Чужих остаётся только ждать.
 * ignore — кто не в счёт вовсе; stays — кого не выгонять, хотя место он занимает.
 */
export function clearGround(
  sim: Sim, player: number, x: number, y: number, width: number, height: number,
  evict: boolean, ignore?: Entity, stays?: (entity: Entity) => boolean,
) {
  const inside = unitsIn(sim, x, y, width, height).filter((entity) => entity !== ignore)
  if (!inside.length) return true
  if (evict) {
    const own = inside.filter((entity) => isOwn(sim, player, entity) && !sim.world.has(entity, Path) && !stays?.(entity))
    evictUnits(sim, x, y, width, height, own)
  }
  return false
}
