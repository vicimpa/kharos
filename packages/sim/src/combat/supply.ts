import type { Entity } from '@kharos/engine/ecs'
import { tileKey } from '@kharos/engine/terrain'
import { buildingSpec, isReady } from '../base/buildings'
import { Landing, Building, Inventory, Magazine, Owner, Path, Position, Tactics, Unit } from '../components'
import { amountOf, put, roomFor, take, transfer } from '../economy/inventory'
import { availableIn, flowsOf, type Flows } from '../logistics/flows'
import { offerIndex } from '../logistics/requests'
import type { GameView, Sim } from '../state'
import { leaveHome, stanceOf } from '../units/tactics'
import { TRACE_CELL } from '../terrain/traces'
import { turretSpec } from './turrets'
import { servicing, flies, unitSpec, type UnitType } from '../units/unitTypes'
import { orderMove } from '../units/destination'
import { WEAPONS, type WeaponSpec, type WeaponType } from './weapons'
import { inCircles, linkGap, networkOf, zonesOf, type Zone } from '../economy/zones'

/**
 * Снабжение войск. Выстрел расходует боеприпасы магазина (Magazine). В кругах своей сети юнит берёт боеприпасы
 * из её хранилищ. При пустых складах и за пределами сети магазины пополняет машина снабжения в радиусе раздачи.
 * Саму машину снабжают грузовики по заявке (см. requestsOf), хранилища сети и станция поставки своим лучом.
 *
 * Авиации доступны аэродром с запасом в его сети и машина снабжения. Держащий позицию юнит ждёт на месте.
 * Остальные опустевшие юниты ищут источник и возвращаются к прежней задаче после пополнения. Если заправка
 * прервалась и до другого источника не добраться, для возврата достаточно патронов на один выстрел.
 */

/** На сколько секунд непрерывного огня всеми стволами хватает полного магазина. */
export const MAGAZINE_SECONDS = 50
/** То же у пехоты: её запас больше, чтобы ответом на снабжение не стала толпа пехоты. */
export const INFANTRY_MAGAZINE_SECONDS = 120
/** Сколько боеприпасов в секунду юнит набирает в своей сети. */
const REFILL_RATE = 10
/** Раз во сколько тиков пополняются магазины. */
const SUPPLY_TICKS = 10
/** Раз во сколько проходов пустой юнит ищет снабжение: поиск пути дорог, а снабжения может и не быть. */
const SEEK_PASSES = 4
/** То же для идущего за снабжением, который не дошёл до сети: путь оборвался или хранилище опустело. */
const RESEEK_PASSES = 10
/** На сколько тайлов от края хранилища достаточно подойти: пополняет вся сеть, а не само хранилище. */
const SEEK_NEAR = 2
/** Насколько ближе края раздачи встаёт пустой, идущий к машине снабжения: она тоже может отъехать. */
const SUPPLIER_MARGIN = 1.5
/** На сколько тайлов от края аэродрома авиация ещё над ним. */
const AIRFIELD_REACH = 1
/** Сколько боеприпасов в секунду машина снабжения грузит из хранилищ своей сети. Станция поставки грузит своим лучом. */
const SUPPLIER_LOAD = 10
const EPSILON = 1e-9

/** Сколько стволов у юнита: его оружие и вооружённые турели. */
function gunsOf(type: UnitType) {
  const spec = unitSpec(type)
  let guns = spec.weapon ? 1 : 0
  for (const mount of spec.mounts ?? []) {
    if (turretSpec(mount.turret).weapon) guns++
  }
  return guns
}

/** Сколько боеприпасов в полном магазине юнита; ноль — стреляет бесплатно. */
export const magazineOf = (type: UnitType) => unitSpec(type).ammo ?? 0

const costs = new Map<string, number>()
/** Сколько боеприпасов тратит выстрел юнита этим оружием: магазин делится на секунды огня всех стволов. */
export function shotCost(type: UnitType, weapon: WeaponSpec) {
  const key = `${type}:${weapon.reload}`
  let cost = costs.get(key)
  if (cost === undefined) {
    const capacity = magazineOf(type)
    const seconds = unitSpec(type).kind === 'infantry' ? INFANTRY_MAGAZINE_SECONDS : MAGAZINE_SECONDS
    cost = capacity ? (capacity * weapon.reload) / (seconds * Math.max(1, gunsOf(type))) : 0
    costs.set(key, cost)
  }
  return cost
}

/** Самый дешёвый выстрел юнита: меньше этого в магазине — юнит пуст. */
const cheapest = new Map<UnitType, number>()
function cheapestShot(type: UnitType) {
  let cost = cheapest.get(type)
  if (cost === undefined) {
    const spec = unitSpec(type)
    const weapons: WeaponType[] = []
    if (spec.weapon) weapons.push(spec.weapon)
    for (const mount of spec.mounts ?? []) {
      const weapon = turretSpec(mount.turret).weapon
      if (weapon) weapons.push(weapon)
    }
    cost = weapons.length ? Math.min(...weapons.map((weapon) => shotCost(type, WEAPONS[weapon]))) : 0
    cheapest.set(type, cost)
  }
  return cost
}

/** Сколько боеприпасов в магазине юнита. Без компонента — полный: так у юнитов из старых сохранений. */
export function ammoOf(sim: GameView, entity: Entity) {
  const magazine = sim.world.get(entity, Magazine)
  if (magazine) return magazine.ammo
  const type = sim.world.get(entity, Unit)?.type
  return type ? magazineOf(type) : 0
}

/** Пуст ли магазин юнита: не хватает на самый дешёвый его выстрел. Без магазина и с выключенным правилом — не пуст. */
export function isEmpty(sim: GameView, entity: Entity) {
  const type = sim.world.get(entity, Unit)?.type
  if (!type || !sim.rules.unitAmmo || !magazineOf(type)) return false
  return ammoOf(sim, entity) < cheapestShot(type) - EPSILON
}

/** Хватит ли юниту боеприпасов на выстрел этим оружием. */
export function unitHasAmmo(sim: GameView, entity: Entity, type: UnitType, weapon: WeaponSpec) {
  if (!sim.rules.unitAmmo) return true
  const cost = shotCost(type, weapon)
  return !cost || ammoOf(sim, entity) >= cost - EPSILON
}

/** Списывает выстрел из магазина юнита. Проверять запас — unitHasAmmo. */
export function spendAmmo(sim: Sim, entity: Entity, type: UnitType, weapon: WeaponSpec) {
  if (!sim.rules.unitAmmo) return
  const cost = shotCost(type, weapon)
  if (!cost) return
  const magazine = sim.world.get(entity, Magazine)
  if (magazine) magazine.ammo = Math.max(0, magazine.ammo - cost)
  else sim.world.add(entity, Magazine({ ammo: Math.max(0, magazineOf(type) - cost) }))
}

/** Идёт ли юнит за боеприпасами: тогда в погоню он не уходит, см. combat/fight.ts. */
export const resupplying = (sim: Sim, entity: Entity) => sim.world.get(entity, Tactics)?.resupply ?? false

/** Центр здания: Position — его левый верхний тайл. */
function centerOf(sim: Sim, entity: Entity) {
  const { x, y } = sim.world.get(entity, Position)!
  const type = sim.world.get(entity, Building)?.type
  const spec = type ? buildingSpec(type) : undefined
  return { x: x + (spec?.width ?? 1) / 2, y: y + (spec?.height ?? 1) / 2, size: Math.max(spec?.width ?? 1, spec?.height ?? 1) }
}

/** Машина снабжения в мире: где стоит, чья, на какой радиус раздаёт и её склад. */
interface Supplier {
  entity: Entity
  player: number
  x: number
  y: number
  radius: number
  rate: number
  stock: ReturnType<typeof Inventory.create>
}

/** Машины снабжения всех игроков. */
function suppliersOf(sim: Sim) {
  const found: Supplier[] = []
  for (const [entity, unit, stock, owner, position] of sim.world.query(Unit, Inventory, Owner, Position)) {
    const supplies = unitSpec(unit.type).supplies
    if (supplies) found.push({ entity, player: owner.player, x: position.x, y: position.y, radius: supplies.radius, rate: supplies.rate, stock })
  }
  return found
}

/**
 * Каждый тик: станции поставки грузят машины снабжения, до которых дотягивается их луч. Каждый тик, а не проходами,
 * потому что луч рисуется по связям нынешнего тика, см. resetBeams. Соседние машины используют одни и те же ячейки зданий.
 */
function loadAtDepots(sim: Sim, suppliers: readonly Supplier[]) {
  const { world, occupancy } = sim
  const cells = new Map<number, Entity[]>()
  function depotsIn(cell: number) {
    let depots = cells.get(cell)
    if (!depots) {
      depots = []
      for (const entity of occupancy.inCell(cell) ?? []) {
        const type = world.get(entity, Building)!.type
        if (!buildingSpec(type).depot) continue
        const stock = world.get(entity, Inventory)
        if (stock && amountOf(stock, 'ammo') > 0) depots.push(entity)
      }
      cells.set(cell, depots)
    }
    return depots
  }
  for (const supplier of suppliers) {
    if (roomFor(supplier.stock, 'ammo') <= EPSILON) continue
    const reach = Math.ceil(supplier.radius + DEPOT_REACH)
    const nearby = new Set<Entity>()
    for (let y = Math.floor((supplier.y - reach) / TRACE_CELL); y <= Math.floor((supplier.y + reach) / TRACE_CELL); y++) {
      for (let x = Math.floor((supplier.x - reach) / TRACE_CELL); x <= Math.floor((supplier.x + reach) / TRACE_CELL); x++) {
        for (const depot of depotsIn(tileKey(x, y))) nearby.add(depot)
      }
    }
    // Последнее место в кузове получает первая станция в прежнем порядке обхода тайлов.
    const ordered = [...nearby].sort((a, b) => {
      const first = world.get(a, Position)!
      const second = world.get(b, Position)!
      return first.y - second.y || first.x - second.x
    })
    for (const depot of ordered) {
      if (isReady(sim, supplier.player, depot)) transfer(sim, depot, supplier.entity, 'ammo')
    }
  }
}
/** Дальше скольких тайлов от машины снабжения станцию не ищут: луч станции короче. */
const DEPOT_REACH = 4

/** Готовый аэродром в мире: где стоит, чей и в какой сети. */
interface Airfield {
  entity: Entity
  player: number
  x: number
  y: number
  width: number
  height: number
  zone: Zone
}

/** Готовые аэродромы всех игроков. */
function airfieldsOf(sim: Sim) {
  const found: Airfield[] = []
  for (const [entity, building, owner, position] of sim.world.query(Building, Owner, Position)) {
    const spec = buildingSpec(building.type)
    if (!spec.rearms || !isReady(sim, owner.player, entity)) continue
    const zone = networkOf(sim, entity)
    if (zone) found.push({ entity, player: owner.player, x: position.x, y: position.y, width: spec.width, height: spec.height, zone })
  }
  return found
}

/** Сеть аэродрома игрока с доступным запасом, над которым стоит самолёт. */
function airfieldAt(airfields: readonly Airfield[], player: number, x: number, y: number, stocked: (zone: Zone) => boolean) {
  for (const airfield of airfields) {
    if (airfield.player !== player) continue
    const distance = linkGap(x, y, airfield.x, airfield.y, airfield.width, airfield.height)
    if (distance <= AIRFIELD_REACH && stocked(airfield.zone)) return airfield.zone
  }
  return undefined
}

/** Ближайшая машина игрока, которая может выдать боеприпасы в этой точке. */
function supplierAt(suppliers: readonly Supplier[], player: number, x: number, y: number) {
  let best: Supplier | undefined
  let bestDistance = Infinity
  for (const supplier of suppliers) {
    if (supplier.player !== player || amountOf(supplier.stock, 'ammo') <= EPSILON) continue
    const distance = Math.hypot(supplier.x - x, supplier.y - y)
    if (distance <= supplier.radius && distance < bestDistance) {
      best = supplier
      bestDistance = distance
    }
  }
  return best
}

/** Доступные источники на один проход. Груз, обещанный перевозчикам, остаётся на складе. */
function ammoSources(sim: Sim, suppliers: readonly Supplier[]) {
  let flows: Flows | undefined
  const offers = offerIndex(sim)
  const storesIn = (zone: Zone) => offers(zone, 'ammo')
  /** Сколько ещё можно взять с хранилища в этом проходе. */
  const remaining = new Map<Entity, number>()
  const availableAt = (source: Entity) => {
    let amount = remaining.get(source)
    if (amount === undefined) {
      flows ??= flowsOf(sim)
      amount = availableIn(sim, flows, source, 'ammo')
      remaining.set(source, amount)
    }
    return amount
  }
  let cachedAirfields: Airfield[] | undefined
  const airfields = () => cachedAirfields ??= airfieldsOf(sim)
  const stocked = (zone: Zone) => storesIn(zone).some(source => availableAt(source) > EPSILON)
  const zoneAt = (player: number, x: number, y: number, airborne = false) => {
    if (airborne) return airfieldAt(airfields(), player, x, y, stocked)
    for (const zone of zonesOf(sim, player)) {
      if (!inCircles(zone.circles, x, y)) continue
      if (stocked(zone)) return zone
    }
  }
  /** Берёт из хранилищ сети до amount боеприпасов; возвращает, сколько взято. */
  const takeFrom = (zone: Zone, amount: number) => {
    let taken = 0
    for (const source of storesIn(zone)) {
      if (amount - taken <= EPSILON) break
      const available = availableAt(source)
      const part = take(sim.world.get(source, Inventory)!, 'ammo', Math.min(amount - taken, available))
      remaining.set(source, available - part)
      taken += part
    }
    return taken
  }
  return { suppliers, storesIn, availableAt, airfields, stocked, zoneAt, takeFrom }
}

type AmmoSources = ReturnType<typeof ammoSources>

function loadFromNetworks(sources: AmmoSources, seconds: number) {
  for (const supplier of sources.suppliers) {
    const room = roomFor(supplier.stock, 'ammo')
    if (room <= EPSILON) continue
    const zone = sources.zoneAt(supplier.player, supplier.x, supplier.y)
    if (zone) put(supplier.stock, 'ammo', sources.takeFrom(zone, Math.min(room, SUPPLIER_LOAD * seconds)))
  }
}

function refillMagazines(sim: Sim, sources: AmmoSources, seconds: number) {
  const { world } = sim
  // Дорогой поиск пути распределён между проходами пополнения.
  const pass = sim.time.tick / SUPPLY_TICKS
  const onPass = (entity: Entity, interval: number) => (pass + entity) % interval === 0
  const seekers: Entity[] = []
  for (const [entity, unit, position, owner] of world.query(Unit, Position, Owner)) {
    if (world.has(entity, Landing)) continue
    const capacity = magazineOf(unit.type)
    if (!capacity) continue
    const magazine = world.get(entity, Magazine)
    if (!magazine) {
      world.add(entity, Magazine({ ammo: capacity }))
      continue
    }
    const tactics = world.get(entity, Tactics)
    const lacking = magazine.ammo < capacity - EPSILON
    const { x, y } = position
    const zone = lacking ? sources.zoneAt(owner.player, x, y, flies(unit.type)) : undefined
    const supplier = lacking && !zone ? supplierAt(sources.suppliers, owner.player, x, y) : undefined
    const inSupply = !!zone || !!supplier
    if (zone) {
      magazine.ammo += sources.takeFrom(zone, Math.min(capacity - magazine.ammo, REFILL_RATE * seconds))
    } else if (supplier) {
      magazine.ammo += take(supplier.stock, 'ammo', Math.min(capacity - magazine.ammo, supplier.rate * seconds))
    }
    if (servicing(sim, entity)) continue
    if (tactics?.resupply) {
      if (inSupply) tactics.supplyTried.length = 0
      // Наполнил — встаёт и возвращается, куда помнит (patrol), и снова воюет по стойке. Путь у идущего за снабжением —
      // всегда снабжения: приказ игрока снимает resupply, см. clearTactics.
      if (magazine.ammo >= capacity - EPSILON) {
        tactics.resupply = false
        world.remove(entity, Path)
      } else if (!inSupply && !world.has(entity, Path) && onPass(entity, RESEEK_PASSES)) {
        seekers.push(entity)
      }
      continue
    }
    if (inSupply || magazine.ammo >= cheapestShot(unit.type) - EPSILON) continue
    // Идущий по приказу идёт, куда велели: за боеприпасами он пойдёт, когда встанет.
    if (world.has(entity, Path) || stanceOf(sim, entity) === 'hold' || !onPass(entity, SEEK_PASSES)) continue
    seekers.push(entity)
  }

  return seekers
}

function nearestSupplyPoint(sim: Sim, sources: AmmoSources, entity: Entity) {
  const { world } = sim
  const player = world.get(entity, Owner)!.player
  const position = world.get(entity, Position)!
  const tried = new Set(world.get(entity, Tactics)?.supplyTried)
  let nearest: { id: Entity; x: number; y: number; near: number } | undefined
  let bestDistance = Infinity
  function consider(id: Entity, x: number, y: number, near: number) {
    if (tried.has(id)) return
    const distance = Math.hypot(x - position.x, y - position.y)
    if (distance < bestDistance) {
      nearest = { id, x, y, near }
      bestDistance = distance
    }
  }
  // При равном расстоянии выигрывает первый источник в порядке обхода.
  for (const supplier of sources.suppliers) {
    if (supplier.player === player && supplier.entity !== entity && amountOf(supplier.stock, 'ammo') > EPSILON) {
      consider(supplier.entity, supplier.x, supplier.y, Math.max(0, supplier.radius - SUPPLIER_MARGIN))
    }
  }
  if (flies(world.get(entity, Unit)!.type)) {
    for (const field of sources.airfields()) {
      if (field.player === player && sources.stocked(field.zone)) {
        consider(field.entity, field.x + field.width / 2, field.y + field.height / 2, Math.min(field.width, field.height) / 2)
      }
    }
  } else {
    for (const zone of zonesOf(sim, player)) {
      for (const source of sources.storesIn(zone)) {
        if (sources.availableAt(source) <= EPSILON) continue
        const center = centerOf(sim, source)
        consider(source, center.x, center.y, center.size / 2 + SEEK_NEAR)
      }
    }
  }
  return nearest
}

function seekAmmo(sim: Sim, sources: AmmoSources, entity: Entity) {
  const destination = nearestSupplyPoint(sim, sources, entity)
  if (!destination) {
    const tactics = sim.world.get(entity, Tactics)
    if (tactics) {
      tactics.supplyTried.length = 0
      if (!isEmpty(sim, entity)) tactics.resupply = false
    }
    return
  }
  leaveHome(sim, entity)
  const trip = sim.world.get(entity, Tactics)!
  // Если путь оборвётся, следующий поиск попробует другой источник.
  trip.supplyTried.push(destination.id)
  trip.resupply = true
  orderMove(sim, entity, Math.floor(destination.x), Math.floor(destination.y), undefined, 0, destination.near)
}

export function supply(sim: Sim) {
  if (!sim.rules.unitAmmo) return
  const suppliers = suppliersOf(sim)
  if (suppliers.length) loadAtDepots(sim, suppliers)
  if (sim.time.tick % SUPPLY_TICKS) return

  const seconds = SUPPLY_TICKS * sim.time.step
  const sources = ammoSources(sim, suppliers)
  loadFromNetworks(sources, seconds)
  const seekers = refillMagazines(sim, sources, seconds)
  // Выбор маршрута учитывает остатки после пополнения всех магазинов.
  for (const entity of seekers) seekAmmo(sim, sources, entity)
}
