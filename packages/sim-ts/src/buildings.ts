import type { Entity, World } from '@kharos/ecs'
import { BUILDABLE, BUILDINGS, BUILDING_TYPES, buildingSpec, type BuildingSpec, type BuildingType } from './buildingTypes'
import { Terrain, isBuildable, isCliffFoot, terrainAt, tileKey } from '@kharos/shared/terrain'
import { isOwn } from './common'
import { Accumulator, Assembly, Building, Gate, Health, Interceptor, Inventory, Reactor, Repair, Owner, Position, Producer, Shield, Silo, Site, Wanted } from './components'
import { equipStorage } from './storage'
import type { Amounts, Good, Product } from './resources'
import type { Sim } from './sim'
import { mountTurrets } from './turrets'
import { isPaved, isRoadway } from './paved'
import { hasResearch, type Topic } from './topics'
import { TRACE_CELL } from './traces'

export { BUILDABLE, BUILDINGS, BUILDING_TYPES, CORE, buildingSpec, type BuildingSpec, type BuildingType } from './buildingTypes'

export { PIPE_REACH } from '@kharos/base/buildings'

/** Дальше скольких тайлов по прямой колодец не видит парный: подземный отрезок длиннее не проложить. */
export const UNDERGROUND_REACH = 10

/** Сколько ресурсов помещается в производящем юнитов здании: материалы на очередной заказ. */
const PRODUCER_HOLD = 100

/** Сколько кредитов цены здания один строитель возводит за секунду: здание за 300 строится 15 секунд. */
export const BUILD_RATE = 20

/** Доля обычной прочности у оборонительной постройки на песке. */
export const SAND_DURABILITY = 0.7

/** Хранилище ли это: его склад входит в запас игрока, туда свозят добытое и оттуда берут на нужды зоны. */
export const isStore = (sim: Sim, entity: Entity) => {
  const type = sim.world.get(entity, Building)?.type
  return type !== undefined && !!buildingSpec(type).stores
}

/** Выше этого уровня здания не улучшают. */
export const MAX_LEVEL = 3
/** На какую долю от первого уровня каждый следующий поднимает то, что здание делает: второй — в полтора раза, третий — вдвое. */
const LEVEL_BONUS = 0.5
/** Во сколько раз здание этого уровня сильнее первого. */
export const levelFactor = (level: number) => 1 + LEVEL_BONUS * (level - 1)
/** Уровень здания; у стройки и у того, что не здание, — первый. */
export const levelOf = (world: World, entity: Entity) => world.get(entity, Building)?.level ?? 1

/**
 * Что уровень поднимает у здания: добычу, скорость переработки, ёмкость, трюм и время рейса, выработку или радиус
 * разведки — у радара вместе с ним растёт и потребление.
 */
export type LevelGain = 'extract' | 'refine' | 'store' | 'trade' | 'power' | 'scan'

/** Что даёт уровень зданию этого вида; undefined — его не улучшают. */
export function levelGain(type: BuildingType): LevelGain | undefined {
  const spec = buildingSpec(type)
  if (spec.extract) return 'extract'
  if (spec.refines) return 'refine'
  if (spec.stores) return 'store'
  if (spec.trades) return 'trade'
  if (spec.scan) return 'scan'
  // Реактор не улучшают: выработка с уровнем росла бы, а расход стержней — нет.
  return (spec.power ?? 0) > 0 && !spec.burns ? 'power' : undefined
}

/** Какую долю цены здания стоит в кредитах подъём с первого уровня; с каждого следующего — на столько же больше. */
const UPGRADE_SHARE = 0.5
/** На сколько кредитов цены здания идёт один стройблок за уровень и один компонент на верхних уровнях. */
const UPGRADE_BLOCKS = 30
const UPGRADE_PARTS = 60

/**
 * Цена подъёма здания с уровня level на следующий: кредиты и готовое. Стройблоки нужны всегда, с третьего уровня —
 * ещё и компоненты: первый подъём по силам базе с одним цехом, дальше нужна вся цепочка изделий. scale — во сколько
 * раз дороже по правилам мира (Rules.upgradeScale); единица — цена матча.
 */
export function upgradeCost(type: BuildingType, level: number, scale = 1): { credits: number; materials: Amounts } {
  const { cost } = buildingSpec(type)
  const materials: Amounts = { blocks: Math.ceil(Math.ceil(cost / UPGRADE_BLOCKS) * level * scale) }
  if (level >= 2) materials.parts = Math.ceil(Math.ceil(cost / UPGRADE_PARTS) * (level - 1) * scale)
  return { credits: Math.round(cost * UPGRADE_SHARE * level * scale), materials }
}

/**
 * Сколько кредитов вложено в уровни здания сверх его цены — по цене матча, без Rules.upgradeScale: по какой цене
 * поднимали на самом деле, здание не помнит, а правила между запусками сервера меняются. Разбор возвращает долю этого.
 */
export function upgradeSpent(type: BuildingType, level: number) {
  let spent = 0
  for (let below = 1; below < level; below++) spent += upgradeCost(type, below).credits
  return spent
}

/** Подгоняет склад здания под его уровень: хранилище и трюм космопорта с уровнем вмещают больше. */
export function applyLevel(world: World, entity: Entity) {
  const building = world.get(entity, Building)
  const inventory = world.get(entity, Inventory)
  if (!building || !inventory) return
  const spec = buildingSpec(building.type)
  if ((spec.stores || spec.trades) && spec.inventory) inventory.capacity = Math.round(spec.inventory * levelFactor(building.level))
}

/** Что здание само заказывает на свой склад: патроны турели и станции поставки, стержни реактора; undefined — ничего. */
export const feedOf = (spec: BuildingSpec): Product | undefined => (spec.ammo || spec.depot ? 'ammo' : spec.burns?.good)

/** Выключается ли здание игроком: потребитель энергии и реактор — тот бережёт стержни. */
export const isSwitchable = (type: BuildingType) => (buildingSpec(type).power ?? 0) < 0 || !!buildingSpec(type).burns

/** Труба ли это или колодец. */
export const isPipe = (type: BuildingType) => !!buildingSpec(type).pipe

/** Дерево технологий по видам зданий: см. BuildingSpec.requires. */
export const REQUIRES = Object.fromEntries(BUILDING_TYPES.flatMap((type) => (BUILDINGS[type].requires ? [[type, BUILDINGS[type].requires]] : []))) as Partial<
  Record<BuildingType, readonly BuildingType[]>
>

/** Какое исследование открывает здание: см. BuildingSpec.research. */
export const RESEARCH_FOR = Object.fromEntries(BUILDING_TYPES.flatMap((type) => (BUILDINGS[type].research ? [[type, BUILDINGS[type].research]] : []))) as Partial<
  Record<BuildingType, Topic>
>

/** Каких готовых зданий из списка у игрока нет. */
export function missingBuildings(sim: Sim, player: number, needs: readonly BuildingType[] | undefined): BuildingType[] {
  if (!needs?.length) return []
  const have = new Set<BuildingType>()
  for (const [entity, building] of sim.world.query(Building)) if (needs.includes(building.type) && isReady(sim, player, entity)) have.add(building.type)
  return needs.filter((type) => !have.has(type))
}

/** Открыто ли игроку здание: строится строителями и все нужные для него здания стоят. */
export const isUnlocked = (sim: Sim, player: number, type: BuildingType) =>
  BUILDABLE.includes(type) && (!sim.rules.techTree || (missingBuildings(sim, player, REQUIRES[type]).length === 0 && hasResearch(sim, player, RESEARCH_FOR[type])))

/** Хранилища — по одному на каждое готовое. */
export const STORES = BUILDING_TYPES.filter((type) => buildingSpec(type).stores)
/** Хранилище, которое принимает этот груз; у руды его нет. */
export const storeFor = (good: Good) => STORES.find((type) => buildingSpec(type).accepts?.includes(good))

/** Какие тайлы заняты зданиями. Обновляется сам: следит за появлением и исчезновением зданий в мире. */
export interface Occupancy {
  /** Здание, занимающее тайл, или undefined. */
  at(x: number, y: number): Entity | undefined
  /**
   * Здания, основание которых задевает ячейку стороной TRACE_CELL тайлов; cell — tileKey от номера ячейки, как
   * у Vision.seenCells. Так здания в обзоре игрока находят по ячейкам обзора, а не перебором всех.
   */
  inCell(cell: number): ReadonlySet<Entity> | undefined
  destroy(): void
}

export function createOccupancy(world: World): Occupancy {
  const tiles = new Map<number, Entity>()
  const cells = new Map<number, Set<Entity>>()
  const stop = world.observe([Position, Building], (entity, position, building) => {
    const { width, height } = BUILDINGS[building.type]
    const keys: number[] = []
    for (let y = position.y; y < position.y + height; y++) {
      for (let x = position.x; x < position.x + width; x++) keys.push(tileKey(x, y))
    }
    for (const key of keys) tiles.set(key, entity)
    const spots: number[] = []
    for (let y = Math.floor(position.y / TRACE_CELL); y <= Math.floor((position.y + height - 1) / TRACE_CELL); y++) {
      for (let x = Math.floor(position.x / TRACE_CELL); x <= Math.floor((position.x + width - 1) / TRACE_CELL); x++) spots.push(tileKey(x, y))
    }
    for (const spot of spots) {
      const found = cells.get(spot)
      if (found) found.add(entity)
      else cells.set(spot, new Set([entity]))
    }
    return () => {
      for (const key of keys) if (tiles.get(key) === entity) tiles.delete(key)
      for (const spot of spots) {
        const found = cells.get(spot)
        if (found?.delete(entity) && !found.size) cells.delete(spot)
      }
    }
  })
  return {
    at: (x, y) => (tiles.size ? tiles.get(tileKey(x, y)) : undefined),
    inCell: (cell) => cells.get(cell),
    destroy: stop,
  }
}

/** Готовое здание игрока: не площадка, не недострой и не под разбором. */
export const isReady = (sim: Sim, player: number, building: Entity) =>
  sim.world.has(building, Building) && !sim.world.has(building, Site) && isOwn(sim, player, building)

/** Открытые ли это ворота: готовые и с поднятой створкой. Через такие ходят, и выстрел они не держат. См. gates.ts. */
export const isOpenGate = (sim: Sim, building: Entity) => sim.world.get(building, Gate)?.open === true && !sim.world.has(building, Site)

/** Стена ли это здание: только стены и закрытые ворота укрывают от выстрелов. См. wallOnPath в combat.ts. */
export const isWall = (sim: Sim, entity: Entity) => {
  const type = sim.world.get(entity, Building)?.type
  return type === 'wall' || (type === 'gate' && !isOpenGate(sim, entity))
}

/** Площадка, основание которой накрывает тайл (x, y), или undefined. Площадок мало, поэтому простой перебор. */
export function siteAt(sim: Sim, x: number, y: number): Entity | undefined {
  for (const [entity, position, site] of sim.world.query(Position, Site)) {
    const { width, height } = BUILDINGS[site.type]
    if (x >= position.x && x < position.x + width && y >= position.y && y < position.y + height) return entity
  }
  return undefined
}

/**
 * Можно ли поставить здание левым верхним углом основания в тайл (x, y): основное здание целиком на скале
 * или фундаменте, оборонительное — ещё и на песке; не у подножия обрыва и не на дороге; внутри границ карты и без
 * других зданий и площадок. Это же правило у разворачивания MCV, см. canDeploy. gap — зазор до соседних зданий в тайлах.
 * При проверке переноса occupancy описывает освобождённые тайлы, vacating — в том числе перенесённые недострои.
 */
export function canPlace(sim: Sim, type: BuildingType, x: number, y: number, gap = 0,
  occupancy: Pick<Occupancy, 'at'> & { vacating?: ReadonlySet<Entity> } = sim.occupancy) {
  if (!Number.isInteger(x) || !Number.isInteger(y)) return false
  const spec: BuildingSpec = BUILDINGS[type]
  const { width, height } = spec
  const { bounds } = sim
  if (x < bounds.left || y < bounds.top || x + width > bounds.right || y + height > bounds.bottom) return false
  // Оборону и трубы ставят и на песок.
  const accepts = spec.defense || spec.pipe ? (terrain: Terrain) => terrain === Terrain.Sand || isBuildable(terrain) : isBuildable
  for (let tileY = y; tileY < y + height; tileY++) {
    for (let tileX = x; tileX < x + width; tileX++) {
      // Готовый фундамент делает песок пригодным для любого здания.
      if (!accepts(terrainAt(sim.land, tileX, tileY)) && !isPaved(sim, 'foundation', tileX, tileY)) return false
      // У подножия обрыва стоит его стенка: здание на ней смотрелось бы как танк на стене, и проезд под обрывом
      // закрыт и так. Ярусы здание не ограничивают: через пологий въезд оно может стоять на двух.
      if (isCliffFoot(sim.land, tileX, tileY)) return false
      // Дорога — для транспорта: на ней и на той, что кладут, не строят ничего, даже трубу.
      if (isRoadway(sim, tileX, tileY)) return false
    }
  }
  for (let tileY = y - gap; tileY < y + height + gap; tileY++) {
    for (let tileX = x - gap; tileX < x + width + gap; tileX++) {
      if (occupancy.at(tileX, tileY) !== undefined) return false
    }
  }
  // Площадка, которую ещё не начали строить, тайлов не занимает, но место за ней уже закреплено.
  for (const [entity, position, site] of sim.world.query(Position, Site)) {
    if (occupancy.vacating?.has(entity)) continue
    const other = BUILDINGS[site.type]
    if (x - gap < position.x + other.width && x + width + gap > position.x) {
      if (y - gap < position.y + other.height && y + height + gap > position.y) return false
    }
  }
  return true
}

/**
 * Максимальная доля прочности здания на этом месте. Оборона на песке без фундамента получает 70%; на скале и у обычных
 * зданий предел равен единице. Для многотайловой обороны достаточно одного песчаного тайла под основанием.
 */
export function durabilityOf(sim: Sim, type: BuildingType, x: number, y: number) {
  const spec: BuildingSpec = BUILDINGS[type]
  if (!spec.defense) return 1
  for (let tileY = y; tileY < y + spec.height; tileY++) {
    for (let tileX = x; tileX < x + spec.width; tileX++) {
      if (terrainAt(sim.land, tileX, tileY) === Terrain.Sand && !isPaved(sim, 'foundation', tileX, tileY)) return SAND_DURABILITY
    }
  }
  return 1
}

/** Заготовка компонента нового здания: сдвиг анимации у каждого свой. */
export const newBuilding = (world: World, type: BuildingType) => Building({ type, phase: world.count(Building) * 5 })

/** Даёт готовому зданию то, что положено его виду помимо производства. */
export function equip(world: World, entity: Entity, type: BuildingType) {
  const spec = buildingSpec(type)
  if (spec.repair) world.add(entity, Repair({ radius: spec.repair }))
  if (spec.shield) world.add(entity, Shield())
  if (spec.battery) world.add(entity, Accumulator())
  if (spec.requester) world.add(entity, Wanted())
  if (spec.burns) world.add(entity, Reactor())
  if (spec.warhead) world.add(entity, Silo())
  if (spec.intercept) world.add(entity, Interceptor())
  if (spec.produces && !spec.inventory) {
    equipStorage(world, entity, { inventory: PRODUCER_HOLD })
  }
  equipStorage(world, entity, spec)
  // Завод изделий стоит выключенным, пока игрок его не включит: иначе он сразу съел бы сырьё зоны.
  if (spec.assembles) world.add(entity, Assembly({ recipe: spec.assembles }))
  mountTurrets(world, entity)
}

/** Ставит здание без проверок. player — владелец; 0 — ничьё. */
export function placeBuilding(world: World, type: BuildingType, x: number, y: number, player = 0, durability = 1) {
  const entity = world.spawn(Position({ x, y }), newBuilding(world, type), Health({ value: durability, max: durability }), Owner({ player }))
  if (buildingSpec(type).produces && player) world.add(entity, Producer)
  equip(world, entity, type)
  return entity
}
