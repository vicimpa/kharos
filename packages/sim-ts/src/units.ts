import type { Entity } from '@kharos/ecs'
import { UNITS, flies, onFoot, unitSpec, type UnitType } from './unitTypes'
import { Biome, Terrain, biomeAt, isCliffFoot, isPassable, terrainAt, keyTile, tileKey } from '@kharos/shared/terrain'
import { FOUNDATION_SPEED, ROAD_SPEED, isPaved } from './paved'
import { isOwn } from './common'
import { BUILDINGS, CORE, isOpenGate, type Occupancy } from './buildings'
import { Armed, Converting, Hauler, Health, Magazine, Owner, Repair, Path, Position, Producer, Unit } from './components'
import { unitSight } from './vision'
import { STARTING_CREDITS, addCredits } from './economy'
import { equipStorage } from './storage'
import { SEARCH_LIMIT, beyondWindow, findPath, searchCut, smoothPath } from './path'
import type { Sim } from './sim'
import { mountTurrets, turretSpec } from './turrets'

export { UNITS, UNIT_TYPES, SUPPLY, flies, onFoot, unitSpec, type UnitType } from './unitTypes'

/** Боевой ли вид: вооружён сам или несёт вооружённые турели. */
export const isFighter = (type: UnitType) => {
  const { weapon, mounts } = unitSpec(type)
  return !!weapon || !!mounts?.some(({ turret }) => turretSpec(turret).weapon)
}

/** Лежит ли тайл внутри карты. */
export function inBounds(sim: Sim, x: number, y: number) {
  const { bounds } = sim
  return x >= bounds.left && y >= bounds.top && x < bounds.right && y < bounds.bottom
}

/**
 * Может ли юнит находиться в тайле: наземному нужен проходимый тайл без здания, летающему — любой внутри карты.
 * foot — пехота: ей можно и к подножию обрыва, см. isWalkable.
 */
export const canStand = (sim: Sim, air: boolean, x: number, y: number, foot = false, occupancy: Pick<Occupancy, 'at'> = sim.occupancy) =>
  air ? inBounds(sim, x, y) : isWalkable(sim, x, y, foot, occupancy)

/** Какую долю прочности пехотинец восстанавливает сам за секунду. */
export const INFANTRY_REGEN = 0.02

/**
 * С чем игрок появляется в мире: MCV, две багги и взвод пехоты — отбиться от первого налёта. Строителей нет: их
 * заказывают в развёрнутом главном здании, на это есть кредиты (STARTING_CREDITS).
 */
export const STARTING_UNITS: readonly UnitType[] = ['mcv', 'buggy', 'buggy', 'infantry', 'infantry', 'infantry']

/**
 * Может ли наземный юнит находиться в тайле: внутри карты, на песке или скале, не в здании (открытые ворота не в счёт) и не у подножия обрыва —
 * туда можно только пехоте (foot), и то медленно, см. terrainSpeed. Без foot — правила техники: так ищут место
 * для всех, кто может оказаться там, а не только для пехоты.
 */
export function isWalkable(sim: Sim, x: number, y: number, foot = false, occupancy: Pick<Occupancy, 'at'> = sim.occupancy) {
  if (!inBounds(sim, x, y)) return false
  if (!isPassable(terrainAt(sim.land, x, y)) || (!foot && isCliffFoot(sim.land, x, y))) return false
  const building = occupancy.at(x, y)
  return building === undefined || isOpenGate(sim, building)
}

/**
 * Куда техника доедет из тайла (x, y): тайлы заливкой по isWalkable, не больше limit штук; ключи — tileKey.
 * Сам тайл (x, y) в наборе, даже если стоять в нём нельзя (например, под ним здание). foot — куда дойдёт пехота.
 */
export function vehicleReach(sim: Sim, x: number, y: number, limit: number, foot = false): Set<number> {
  const reached = new Set([tileKey(x, y)])
  const queue = [x, y]
  for (let at = 0; at < queue.length && reached.size < limit; at += 2) {
    const fromX = queue[at]
    const fromY = queue[at + 1]
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const tileX = fromX + dx
      const tileY = fromY + dy
      const key = tileKey(tileX, tileY)
      if (reached.has(key) || !isWalkable(sim, tileX, tileY, foot)) continue
      reached.add(key)
      queue.push(tileX, tileY)
    }
  }
  return reached
}

/** Сколько тайлов вокруг точки появления должно быть доступно технике: иначе база заперта обрывами. */
const SPAWN_ROOM = 2000

/** Не заперто ли место (x, y): техника отсюда доедет хотя бы до SPAWN_ROOM тайлов. */
export const notWalledIn = (sim: Sim, x: number, y: number) => isWalkable(sim, x, y) && vehicleReach(sim, x, y, SPAWN_ROOM).size >= SPAWN_ROOM

type SpawnTile = { x: number; y: number }

/** Ближайшая пригодная точка с выездом для техники. В тесном мире выбираем крупнейший доступный карман. */
export function openSpawn(sim: Sim, x: number, y: number, radius?: number): SpawnTile
export function openSpawn(sim: Sim, x: number, y: number, radius: number, fits: (x: number, y: number) => boolean): SpawnTile | undefined
export function openSpawn(sim: Sim, x: number, y: number, radius = 64, fits?: (x: number, y: number) => boolean): SpawnTile | undefined {
  const { left, top, right, bottom } = sim.bounds
  const checked = new Set<number>()
  let best: SpawnTile | undefined
  let bestRoom = 0
  const consider = (tileX: number, tileY: number) => {
    if (checked.has(tileKey(tileX, tileY)) || !isWalkable(sim, tileX, tileY) || (fits && !fits(tileX, tileY))) return false
    const room = vehicleReach(sim, tileX, tileY, SPAWN_ROOM)
    if (room.size >= SPAWN_ROOM) return true
    if (room.size > bestRoom) {
      bestRoom = room.size
      best = { x: tileX, y: tileY }
    }
    for (const key of room) checked.add(key)
    return false
  }
  if (consider(x, y)) return { x, y }
  for (let ring = 1; ring <= radius; ring++) {
    for (let cx = Math.max(left, x - ring); cx <= Math.min(right - 1, x + ring); cx++) {
      if (y - ring >= top && consider(cx, y - ring)) return { x: cx, y: y - ring }
      if (y + ring < bottom && consider(cx, y + ring)) return { x: cx, y: y + ring }
    }
    for (let cy = Math.max(top, y - ring + 1); cy <= Math.min(bottom - 1, y + ring - 1); cy++) {
      if (x - ring >= left && consider(x - ring, cy)) return { x: x - ring, y: cy }
      if (x + ring < right && consider(x + ring, cy)) return { x: x + ring, y: cy }
    }
  }
  return best ?? (fits ? undefined : { x, y })
}

/** Медленнее этой доли скорости местность не замедляет: иначе юнит застрял бы навсегда. */
const SLOWEST = 0.05

/**
 * Сколько тайлов в поперечнике покрытия нужно юниту, чтобы ехать по нему быстрее: юниту шире тайла — полоса в два.
 */
const paveWidthOf = (type: UnitType) => (UNITS[type].radius > 0.5 ? 2 : 1)

/** Хватает ли юниту ширины покрытия в тайле (x, y): тайл лежит в квадрате готового покрытия его ширины. */
function pavedFor(sim: Sim, type: UnitType, x: number, y: number) {
  const width = paveWidthOf(type)
  const paved = (tileX: number, tileY: number) => isPaved(sim, 'road', tileX, tileY) || isPaved(sim, 'foundation', tileX, tileY)
  for (let top = y - width + 1; top <= y; top++) {
    search: for (let left = x - width + 1; left <= x; left++) {
      for (let tileY = top; tileY < top + width; tileY++) for (let tileX = left; tileX < left + width; tileX++) if (!paved(tileX, tileY)) continue search
      return true
    }
  }
  return false
}

/**
 * Видит ли юнит готовую дорогу: в радиусе его обзора. Дорогу, которой юнит не видит, поиск пути не ищет: оценка с запасом
 * на дорогу дороже, и в поле она только тратила бы поиск. Увидит дорогу по пути — перестроит путь, см. movement.ts.
 */
export function roadInSight(sim: Sim, entity: Entity) {
  // Покрытия нет вовсе — и смотреть нечего.
  if (!sim.paving.size) return false
  const position = sim.world.get(entity, Position)
  const unit = sim.world.get(entity, Unit)
  if (!position || !unit) return false
  const sight = unitSight(unit.type)
  const centerX = Math.floor(position.x)
  const centerY = Math.floor(position.y)
  const reach = Math.ceil(sight)
  for (let dy = -reach; dy <= reach; dy++) {
    for (let dx = -reach; dx <= reach; dx++) {
      if (dx * dx + dy * dy > sight * sight) continue
      if (isPaved(sim, 'road', centerX + dx, centerY + dy)) return true
    }
  }
  return false
}

/** Самая высокая доля скорости, какая бывает у юнита: по нему поиск пути оценивает, сколько ещё ехать. */
export const fastestOf = (type: UnitType) => (UNITS[type].kind === 'heavy' || UNITS[type].kind === 'air' ? 1 : ROAD_SPEED)

/** Доля полной скорости юнита type на тайле (x, y): по скале и в воздухе — 1, песок и болото замедляют, см. Rules; дорога ускоряет. */
export function terrainSpeed(sim: Sim, type: UnitType, x: number, y: number) {
  const { kind } = UNITS[type]
  if (kind === 'air') return 1
  // Покрытие убирает замедление местности: болото под мостом не вязнет. Быстрее скалы по нему едут колёсные и пехота,
  // и то, если покрытие не уже их самих; гусеничным всё равно, по чему ехать.
  const road = isPaved(sim, 'road', x, y)
  if (road || isPaved(sim, 'foundation', x, y)) {
    if (kind === 'heavy' || !pavedFor(sim, type, x, y)) return 1
    return road ? ROAD_SPEED : FOUNDATION_SPEED
  }
  // Пехота лезет через обрыв; технике туда нельзя вовсе, см. isWalkable.
  if (kind === 'infantry' && isCliffFoot(sim.land, x, y)) return Math.max(SLOWEST, 1 - sim.rules.infantryCliff)
  const terrain = terrainAt(sim.land, x, y)
  if (terrain === Terrain.Sand) return Math.max(SLOWEST, 1 - sim.rules[`${kind}Sand`])
  if (terrain === Terrain.Swamp) {
    // На солончаках болото промёрзло: вязнут в нём меньше.
    const frozen = biomeAt(sim.land, x, y) === Biome.SaltFlats ? sim.rules.frozenSwamp : 1
    return Math.max(SLOWEST, 1 - sim.rules[`${kind}Swamp`] * frozen)
  }
  return 1
}

/** Набор тайлов, про который можно только спросить, входит ли в него тайл; ключ — tileKey. */
export interface TileSet {
  has(key: number): boolean
}

/**
 * Тайлы, занятые стоящими юнитами: путь прокладывается в обход них. Идущие юниты сюда не попадают —
 * к тому времени, как до них дойдут, они уйдут; с ними юнит расходится на ходу, см. movement.ts.
 * ignore — кого не считать: сам идущий и те, кто трогается вместе с ним. radius — радиус идущего:
 * тайл занят, если, встав в его центр, идущий задел бы стоящего. Так крупная машина не лезет в щель между соседями.
 * air — считать летающих, а не наземных: друг другу они не мешают. jammed — считать и застрявших в заторе.
 */
export function standingUnits(sim: Sim, ignore: ReadonlySet<Entity>, radius: number, air = false, jammed = false): TileSet {
  const { world } = sim
  const tiles = new Set<number>()
  for (const [entity, position, unit] of world.query(Position, Unit)) {
    if (ignore.has(entity) || flies(unit.type) !== air) continue
    // Идущий не помеха. Но застрявший в заторе (jammed) никуда не уйдёт: для того, кто сам из него выбирается, он стоит.
    const path = world.get(entity, Path)
    if (path && !(jammed && path.tries >= JAM_TRIES)) continue
    const reach = UNITS[unit.type].radius + radius
    const right = Math.floor(position.x + reach)
    const bottom = Math.floor(position.y + reach)
    for (let y = Math.floor(position.y - reach); y <= bottom; y++) {
      const dy = y + 0.5 - position.y
      for (let x = Math.floor(position.x - reach); x <= right; x++) {
        const dx = x + 0.5 - position.x
        if (dx * dx + dy * dy < reach * reach) tiles.add(tileKey(x, y))
      }
    }
  }
  return tiles
}

/**
 * После скольких перепрокладок пути подряд юнит считается застрявшим в заторе: сам он дальше ищет путь в обход
 * таких же застрявших, а не сквозь них, см. orderMove и movement.ts.
 */
export const JAM_TRIES = 3

/** Сколько тайлов осматривает поиск пути, когда к цели надо только подойти на расстояние. */
const APPROACH_LIMIT = 3000

/** Дальше скольких колец от цели места группе не ищутся: армия в тысячи юнитов встаёт плотнее, а не расползается. */
const MAX_GROUP_RADIUS = 40

/** Шаг между местами юнитов в группе, в тайлах: крупные машины не помещаются в один тайл. */
const GROUP_SPACING = 2

/**
 * Проходимые тайлы вокруг точки, от ближних к дальним: места для группы юнитов, через GROUP_SPACING тайлов.
 * Возвращает не больше count тайлов (x, y подряд); если рядом их меньше — сколько нашлось.
 * fromRadius — с какого кольца начинать: 1 пропускает саму точку. blocked — тайлы, которые тоже не годятся.
 * air — места для летающих: им годится любой тайл карты.
 */
export function freeTilesNear(sim: Sim, x: number, y: number, count: number, fromRadius = 0, blocked?: TileSet, air = false, foot = false) {
  // Кольца до восьмого — всегда; большой армии — столько, чтобы места хватило каждому, с запасом на непроходимое.
  const searchRadius = Math.min(MAX_GROUP_RADIUS, Math.max(8, Math.ceil(Math.sqrt(count))))
  const tiles: number[] = []
  for (let radius = fromRadius; radius <= searchRadius && tiles.length < count * 2; radius++) {
    for (let dy = -radius; dy <= radius; dy++) {
      for (let dx = -radius; dx <= radius; dx++) {
        // Только кольцо на расстоянии radius: внутренние тайлы уже проверены.
        if (Math.max(Math.abs(dx), Math.abs(dy)) !== radius) continue
        const tileX = x + dx * GROUP_SPACING
        const tileY = y + dy * GROUP_SPACING
        if (tiles.length >= count * 2 || blocked?.has(tileKey(tileX, tileY))) continue
        if (canStand(sim, air, tileX, tileY, foot)) tiles.push(tileX, tileY)
      }
    }
  }
  return tiles
}

/** Создаёт юнит в центре тайла (x, y). */
export function spawnUnit(sim: Sim, type: UnitType, player: number, x: number, y: number) {
  const position = { x: x + 0.5, y: y + 0.5 }
  const { world } = sim
  const spec = unitSpec(type)
  // Пехоту не чинят: она поправляется сама.
  const infantry = spec.kind === 'infantry'
  const entity = world.spawn(Position(position), Unit({ type, prevX: position.x, prevY: position.y }), Owner({ player }), Health(infantry ? { repairable: false, regen: INFANTRY_REGEN } : {}))
  if (type === 'mcv') world.add(entity, Producer)
  if (spec.hauls) world.add(entity, Hauler)
  if (spec.weapon) world.add(entity, Armed)
  if (spec.ammo) world.add(entity, Magazine({ ammo: spec.ammo }))
  if (spec.repair) world.add(entity, Repair({ radius: spec.repair }))
  equipStorage(world, entity, spec)
  mountTurrets(sim.world, entity)
  return entity
}

/** Выбирает проходимые позиции MCV и охраны, учитывая место для будущего основания. */
export function startingFormation(sim: Sim, x: number, y: number) {
  if (!isWalkable(sim, x, y)) return
  const { width, height } = BUILDINGS[CORE]
  const left = x - Math.floor(width / 2)
  const top = y - Math.floor(height / 2)
  // Охрана стоит за пределами основания в том же проходимом кармане. На узкой карте допустим строй плотнее.
  const room = vehicleReach(sim, x, y, width * height + STARTING_UNITS.length * 5)
  const usual = freeTilesNear(sim, x, y, STARTING_UNITS.length)
  if (usual.length === STARTING_UNITS.length * 2 && usual.every((v, i) => i % 2 !== 0 || room.has(tileKey(v, usual[i + 1])))) return usual
  const tiles = [[x, y]]
  const compact: number[][] = []
  for (const key of room) {
    const cell = keyTile(key)
    if (cell.x >= left && cell.x < left + width && cell.y >= top && cell.y < top + height) continue
    const list = (cell.x - x) % 2 === 0 && (cell.y - y) % 2 === 0 ? tiles : compact
    list.push([cell.x, cell.y])
    if (tiles.length === STARTING_UNITS.length) break
  }
  tiles.push(...compact.slice(0, STARTING_UNITS.length - tiles.length))
  if (tiles.length === STARTING_UNITS.length) return tiles.flat()
}

/**
 * Стартовый набор игрока вокруг тайла (x, y) и стартовые кредиты.
 * Возвращает созданных юнитов; их меньше, если места не хватило.
 */
export function spawnStartingUnits(sim: Sim, player: number, x: number, y: number) {
  addCredits(sim, player, STARTING_CREDITS)
  const tiles = startingFormation(sim, x, y) ?? freeTilesNear(sim, x, y, STARTING_UNITS.length)
  const units: Entity[] = []
  for (let i = 0; i < STARTING_UNITS.length && i * 2 < tiles.length; i++) {
    units.push(spawnUnit(sim, STARTING_UNITS[i], player, tiles[i * 2], tiles[i * 2 + 1]))
  }
  return units
}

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
function nearestStand(sim: Sim, x: number, y: number, fromX: number, fromY: number, foot: boolean, taken: TileSet) {
  for (let ring = 1; ring <= STAND_RADIUS; ring++) {
    let best: { x: number; y: number } | undefined
    let bestOrder = Infinity
    for (let dy = -ring; dy <= ring; dy++) {
      for (let dx = -ring; dx <= ring; dx++) {
        if (Math.max(Math.abs(dx), Math.abs(dy)) !== ring) continue
        const tileX = x + dx
        const tileY = y + dy
        if (!isWalkable(sim, tileX, tileY, foot) || taken.has(tileKey(tileX, tileY))) continue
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
  if (!near && taken.has(tileKey(x, y))) {
    const [freeX, freeY] = freeTilesNear(sim, x, y, 1, 1, taken, air, onFoot(type))
    if (freeX === undefined) return void world.remove(entity, Path)
    x = freeX
    y = freeY
  }
  if (air) {
    // Летающему преград нет: он летит к цели по прямой.
    if (!inBounds(sim, x, y)) return void world.remove(entity, Path)
    world.add(entity, Path({ points: [x + 0.5, y + 0.5], goalX: x, goalY: y, wait: 0, tries, near, direct: false, stuck: false, best: -1, slot: false }))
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
    return isWalkable(sim, tileX, tileY, foot) && !taken.has(tileKey(tileX, tileY))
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
  if (points.length) world.add(entity, Path({ points, goalX: x, goalY: y, wait: 0, tries, near, roads: fastest < 1, direct: false, stuck: false, best: -1, slot: false }))
  // Из затора пока не выбраться: приказ остаётся, юнит попробует снова.
  else if (!jam) world.remove(entity, Path)
}

/**
 * Отправляет группу к тайлу (x, y): каждому юниту достаётся свой тайл рядом с целью.
 * Летающие и наземные расходятся по местам порознь: друг другу они не мешают.
 */
export function orderGroupMove(sim: Sim, all: Entity[], x: number, y: number) {
  const ground: Entity[] = []
  const flying: Entity[] = []
  for (const entity of all) {
    const group = flies(sim.world.get(entity, Unit)!.type) ? flying : ground
    group.push(entity)
  }
  if (ground.length) aimGroup(sim, ground, x, y, false)
  if (flying.length) aimGroup(sim, flying, x, y, true)
}

/** Проходимость и занятость мест считаются раз для всей группы одного слоя. */
function aimGroup(sim: Sim, units: Entity[], x: number, y: number, air: boolean) {
  let radius = 0
  let foot = true
  for (const entity of units) {
    const { type } = sim.world.get(entity, Unit)!
    radius = Math.max(radius, UNITS[type].radius)
    foot &&= onFoot(type)
  }
  const taken = standingUnits(sim, new Set(units), radius, air)
  const tiles = freeTilesNear(sim, x, y, units.length, 0, taken, air, foot)
  if (!tiles.length) return
  const { world } = sim
  units.forEach((entity, i) => {
    if (world.has(entity, Converting)) return
    const at = Math.min(i * 2, tiles.length - 2)
    const x = tiles[at]
    const y = tiles[at + 1]
    world.add(entity, Path({ points: [x + 0.5, y + 0.5], goalX: x, goalY: y, wait: 0, tries: 0, near: 0, roads: false, direct: !air, stuck: false, best: -1, slot: false }))
  })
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
export function unitsIn(sim: Sim, x: number, y: number, width: number, height: number) {
  const inside: Entity[] = []
  for (const [entity, position, unit] of sim.world.query(Position, Unit)) {
    if (flies(unit.type)) continue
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
