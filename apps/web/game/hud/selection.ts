import { round, stacksOf } from './format'
import type { Entity } from '@kharos/engine/ecs'
import { type GameView, isOwn } from '@kharos/sim'
import { awaitsMaterials } from '@kharos/sim/base'
import { ammoOf, canFight, isEmpty, magazineOf } from '@kharos/sim/combat'
import { Building, Fetch, Flight, Hauler, Health, Inventory, ManualSupply, Path, Repair, Site, Tactics, Unit } from '@kharos/sim/components'
import { type Amounts, GOODS, type Good, amountOf, entriesOf, isPacked, loadOf, producibleBy } from '@kharos/sim/economy'
import { airCargoAt, knownGood, flowsOf, canHaul, canSupply, isCarryTarget, materialsFor, spareOf, unreachable } from '@kharos/sim/logistics'
import { UNIT_TYPES, type UnitType, fieldGoods, recallable, landingMode, stanceOf, unitSpec } from '@kharos/sim/units'
import type { Scene } from '../scene'
import type { HudState, TruckJob } from './state'

export function selectionHud(scene: Scene) {
  const { sim, player, selection } = scene
  const { world } = sim
  const counts = new Map<UnitType, number>()
  let tender: HudState['tender'] = null
  let supplies: HudState['supplies'] = null
  let lastOrder: { entity: Entity; wanted: Amounts } | undefined
  let cargo: HudState['cargo'] = null
  let carry: HudState['carry'] = null
  const truckGoods: Amounts = {}
  const builderGoods: Amounts = {}
  let haul: HudState['haul'] = null
  const flights: HudState['flights'] = []
  let landing: HudState['landing'] = null
  let tactics: HudState['tactics'] = null
  let blocked = false
  let walled = 0
  const producers: Entity[] = []
  let armed = 0
  let unitHealth = 0
  let unitCount = 0
  let magazines = 0
  let filled = 0
  let empty = 0
  let groupable = false
  let allOwned = true
  for (const entity of selection) {
    const own = isOwn(sim, player, entity)
    groupable ||= own
    allOwned &&= own
    const wanted = own && materialsFor(sim, entity)
    if (wanted) lastOrder = { entity, wanted }
    if (own && unreachable(sim, entity)) blocked = true
    // MCV — тоже: заказывать в нём нельзя, но разворот и очередь главного здания, что едет в нём, — его.
    if (producibleBy(sim, entity).length || isPacked(sim, entity)) producers.push(entity)
    const unit = world.get(entity, Unit)
    if (!unit) continue
    counts.set(unit.type, (counts.get(unit.type) ?? 0) + 1)
    unitHealth += world.get(entity, Health)?.value ?? 1
    unitCount++
    const drive = unitSpec(unit.type).flight
    if (drive && own && sim.rules.flightConsumption) {
      const current = world.get(entity, Flight)
      const seconds = Math.ceil(current?.seconds ?? drive.seconds)
      const phase = current?.phase ?? 'flying'
      const group = flights.find(one => one.good === drive.good && one.phase === phase)
      if (!group) flights.push({ good: drive.good, seconds, capacity: drive.seconds, phase })
      else if (seconds < group.seconds) Object.assign(group, { seconds, capacity: drive.seconds })
    }
    const mode = landingMode(sim, player, entity)
    const parking = mode === 'approach' || mode === 'descending' || mode === 'landed'
    if (mode) {
      landing ??= { flying: [], grounded: [], approach: 0, descending: 0, landed: 0, rising: 0 }
      if (parking) landing.grounded.push(entity)
      else if (mode === 'air') landing.flying.push(entity)
      if (mode !== 'air') landing[mode]++
    }
    const capacity = magazineOf(unit.type)
    if (capacity && sim.rules.unitAmmo && own) {
      magazines++
      filled += Math.min(1, ammoOf(sim, entity) / capacity)
      if (isEmpty(sim, entity)) empty++
    }
    if (canFight(sim, entity)) {
      armed++
      const stance = stanceOf(sim, entity)
      tactics ??= { units: [], stance, patrolling: 0, picking: scene.targeting?.type === 'patrol' }
      tactics.units.push(entity)
      if (tactics.stance !== stance) tactics.stance = null
      if (world.get(entity, Tactics)?.patrol.length) tactics.patrolling++
    }
    const hauler = world.get(entity, Hauler)
    const inventory = world.get(entity, Inventory)
    const serves = unitSpec(unit.type).supplies
    if (serves && inventory && own) {
      supplies ??= { bays: inventory.accepts.map((resource) => ({ resource, have: 0, capacity: 0 })), radius: serves.radius }
      for (const bay of supplies.bays) {
        bay.have += amountOf(inventory, bay.resource)
        bay.capacity += inventory.capacity
      }
    }
    const field = unitSpec(unit.type).fieldService
    if (field && own && inventory && sim.rules.unitAmmo) {
      tender ??= {
        bays: fieldGoods(sim, player, unit.type).map(resource => ({ resource, have: 0, capacity: 0, automatic: 0 })),
        units: [], parked: 0, radius: field.radius,
      }
      tender.units.push(entity)
      const manual = world.get(entity, ManualSupply)
      if (!world.has(entity, Path)) tender.parked++
      for (const bay of tender.bays) {
        bay.have += amountOf(inventory, bay.resource)
        bay.capacity += inventory.limits[bay.resource]!
        if (!manual?.goods.includes(bay.resource)) bay.automatic++
      }
    }
    if (hauler && inventory) {
      cargo ??= { items: [], capacity: 0, bound: 0, busy: 0 }
      addGoods(truckGoods, inventory.items)
      cargo.capacity += inventory.capacity
      if (hauler.mine >= 0) cargo.bound++
      else if (hauler.from >= 0 || hauler.to >= 0 || hauler.route.length || hauler.serve.length || hauler.salvage) cargo.busy++
      const job = jobOf(sim, hauler)
      haul ??= { units: [], paused: false, routed: 0, served: 0, filter: [...hauler.filter], goods: GOODS.filter(good => knownGood(sim, player, good) || hauler.filter.includes(good)), carrying: scene.targeting?.type === 'carry', job }
      if (haul.job.kind !== job.kind) haul.job = { kind: 'mixed', targets: [], resource: null, left: 0 }
      else if (job.kind === 'carry' && haul.units.length) haul.job.left += job.left
      haul.units.push(entity)
      haul.paused ||= parking
      if (hauler.route.length) haul.routed++
      if (hauler.trapped && own) walled++
      if (hauler.serve.length) haul.served++
    }
    if (!hauler && inventory && own && world.has(entity, Repair)) {
      const fetch = world.get(entity, Fetch)
      if (!fetch && loadOf(inventory) <= 1e-6) continue
      carry ??= { items: [], capacity: 0, going: 0, toSite: 0, toStore: 0 }
      addGoods(builderGoods, inventory.items)
      carry.capacity += inventory.capacity
      if (fetch && !fetch.full) carry.going++
      else if (fetch && world.has(fetch.to as Entity, Site)) carry.toSite++
      else if (fetch) carry.toStore++
    }
  }

  if (cargo) cargo.items = stacksOf(truckGoods)
  if (carry) carry.items = stacksOf(builderGoods)
  if (supplies) for (const bay of supplies.bays) bay.have = Math.floor(bay.have)
  return {
    allOwned,
    producers,
    hasBuilder: counts.has('builder'),
    hud: {
      unreachable: blocked,
      trapped: walled,
      units: UNIT_TYPES.filter(type => counts.has(type)).map(type => ({ type, count: counts.get(type)! })),
      groupable,
      army: unitCount ? { armed, health: round(unitHealth / unitCount), ammo: magazines ? round(filled / magazines) : null, empty } : null,
      supplies, cargo, carry, haul, tactics, landing, flights, tender,
      recall: flights.length ? recallable(sim, player, selection) : [],
      materials: lastOrder ? orderMaterials(sim, lastOrder.entity, lastOrder.wanted) : null,
    },
  }
}

function orderMaterials(sim: GameView, entity: Entity, wanted: Amounts): NonNullable<HudState['materials']> {
  let short = false
  const items = entriesOf(wanted).map(([resource, need]) => {
    const amount = spareOf(sim, entity, resource)
    short ||= amount < need - 1e-9
    return { resource, need, have: Math.floor(Math.min(need, amount)) }
  })
  return { items, waiting: sim.world.has(entity, Site) ? awaitsMaterials(sim, entity) : short }
}

/** Доли груза складываются до перевода в целые единицы для панели. */
function addGoods(total: Amounts, items: Amounts) {
  for (const [good, amount] of entriesOf(items)) total[good] = (total[good] ?? 0) + amount
}

function jobOf(sim: GameView, hauler: ReturnType<typeof Hauler.create>): TruckJob {
  const job = (kind: TruckJob['kind'], ids: readonly number[] = [], resource: Good | null = null, left = 0): TruckJob => {
    const targets: TruckJob['targets'] = []
    for (const id of ids as readonly Entity[]) {
      const building = sim.world.get(id, Building)?.type ?? sim.world.get(id, Site)?.type
      const unit = sim.world.get(id, Unit)?.type
      if (building) targets.push({ building })
      else if (unit) targets.push({ unit })
    }
    return { kind, targets, resource, left }
  }
  if (hauler.order) return job('carry', hauler.order.from >= 0 ? [hauler.order.from, hauler.order.to] : [hauler.order.to], hauler.order.resource, Math.ceil(hauler.order.left - 1e-6))
  if (hauler.route.length) return job('route', hauler.route)
  if (hauler.serve.length) return job('serve', hauler.serve)
  if (hauler.mine >= 0) return job('mine', [hauler.mine])
  if (hauler.supply >= 0) return job('supply', [hauler.supply])
  if (hauler.salvage) return job('salvage')
  if (hauler.pickup >= 0) return job('pickup')
  return job('auto')
}

export function truckMenuOf(scene: Scene, plane: HudState['freight']['plane'] = null): HudState['truckMenu'] {
  const { sim, player } = scene
  const building = scene.truckMenu
  if (building === null || !sim.world.alive(building)) return null
  const { world } = sim
  const trucks = [...scene.selection].filter((entity) => world.has(entity, Hauler) && isOwn(sim, player, entity))
  const inventory = world.get(building, Inventory)
  if (!trucks.length || !inventory) return null
  const take: Amounts = {}
  for (const good of GOODS) {
    const amount = Math.floor(spareOf(sim, building, good) + 1e-9)
    if (amount >= 1) take[good] = amount
  }
  const loads = stacksOf(take)
  const flows = plane && !plane.flight ? flowsOf(sim, plane.plane) : null
  const unload: Amounts = {}
  let capacity = 0
  for (const truck of trucks) {
    const cargo = world.get(truck, Inventory)
    if (!cargo) continue
    capacity += cargo.capacity
    for (const good of GOODS) {
      const amount = amountOf(cargo, good)
      if (amount > 1e-9 && isCarryTarget(sim, player, building, good)) unload[good] = (unload[good] ?? 0) + amount
    }
  }
  return {
    building,
    type: world.get(building, Building)?.type ?? world.get(building, Site)?.type ?? null,
    take: plane && flows ? loads.map(item => ({
      ...item, air: Math.min(plane.cargo, airCargoAt(sim, plane.plane, building, item.resource, flows)),
    })) : loads,
    unload: stacksOf(unload),
    mine: canHaul(sim, player, building),
    supply: canSupply(sim, player, building),
    capacity,
  }
}
