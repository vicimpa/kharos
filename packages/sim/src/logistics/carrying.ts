import { fieldGoods, servicing, unitSpec } from '../units/unitTypes'
import type { Entity } from '@kharos/engine/ecs'
import { NONE, isOwn, ownerOf } from '../common'
import { Landing, Converting, Drop, Hauler, Inventory, Path, Site, Unit } from '../components'
import { amountOf, beamFor, reaches, roomFor, transfer } from '../economy/inventory'
import { ownTrucks, releaseHauler, seekBeam, seekDue, type HaulPhase } from './haulers'
import { manualTripAmount, spareOf } from './flows'
import { GOODS, type Good } from '../economy/resources'
import type { GameView, Sim } from '../state'

/**
 * Ручной приказ грузовикам: перевезти amount груза resource со склада from на склад to — «взять здесь, отвезти туда».
 * Грузовики возят рейсами, пока не перевезут заданное (на всех поровну), потом снова работают сами. Возят по воле
 * игрока: берут всё, кроме товара открытой продажи, и кладут в любой его склад, где груз помещается, а не только туда,
 * где его заказали. from = -1 — груз уже в кузове: отвезти его в to.
 *
 * Приказ кончается сам, когда перевезено всё, источник опустел, а кузов пуст, получателю некуда класть или здание
 * пропало. Груз в кузове тогда, как после любой отмены, грузовик отвезёт в хранилище сам. Чужой груз в кузове приказ
 * не возит: с ним приказ сразу кончается.
 */

const EPSILON = 1e-9

/** Приказ грузовика: что, откуда, куда, сколько ещё перевезти; full — набрал и едет к получателю. */
export interface CarryOrder {
  from: number
  to: number
  resource: Good
  left: number
  full: boolean
}

/** Годится ли склад отдать по приказу: своё здание или стройка со складом, или дроп. */
export const isCarrySource = (sim: GameView, player: number, entity: Entity) =>
  sim.world.has(entity, Inventory) && (sim.world.has(entity, Drop) && sim.vision.seesEntity(player, entity) || (isOwn(sim, player, entity) && !sim.world.has(entity, Unit)))

/** Годится ли склад принять груз по приказу: своё здание, стройка или юнит со складом, где этот груз поместится. */
export function isCarryTarget(sim: GameView, player: number, entity: Entity, resource: Good) {
  const inventory = sim.world.get(entity, Inventory)
  if (!inventory || !isOwn(sim, player, entity) || sim.world.has(entity, Hauler)) return false
  const unit = sim.world.get(entity, Unit)
  if (unit && unitSpec(unit.type).fieldService && !fieldGoods(sim, player, unit.type).some(good => good === resource)) return false
  // Стройке — только её материалы: прочее ей некуда деть.
  if (sim.world.has(entity, Site) && !inventory.accepts.includes(resource)) return false
  return roomFor(inventory, resource) > EPSILON
}

/**
 * Даёт грузовикам игрока приказ перевезти amount груза resource из from в to (from = -1 — из кузова). Прежние приказы
 * снимаются. Не грузовики и чужие из списка выбрасываются. false — приказ не годится.
 */
export function setCarry(sim: Sim, player: number, units: Entity[], from: Entity, to: Entity, resource: Good, amount: number) {
  const { world } = sim
  if (!GOODS.includes(resource) || !Number.isFinite(amount) || amount <= 0 || from === to) return false
  if (from !== NONE && !isCarrySource(sim, player, from)) return false
  if (!isCarryTarget(sim, player, to, resource)) return false
  const trucks = ownTrucks(sim, player, units)
  if (!trucks.length) return false
  const share = amount / trucks.length
  for (const truck of trucks) {
    releaseHauler(sim, truck)
    const carried = amountOf(world.get(truck, Inventory)!, resource)
    const order: CarryOrder = { from, to, resource, left: from === NONE ? Math.min(share, carried) : share, full: from === NONE }
    world.get(truck, Hauler)!.order = order
    world.remove(truck, Path)
  }
  return true
}

/** Чужой груз в кузове: первый, которого там хоть сколько-то и который не приказной. */
const foreignCargo = (sim: Sim, truck: Entity, resource: Good) => {
  const cargo = sim.world.get(truck, Inventory)
  return cargo && GOODS.find((good) => good !== resource && amountOf(cargo, good) > EPSILON)
}

/** Раз в тик, после маршрутов: грузовики с ручным приказом возят по нему. */
export function runCarry(sim: Sim, measured?: (phase: HaulPhase) => void) {
  const { world } = sim
  const seeking: { truck: Entity; building: Entity; beam: Entity | undefined }[] = []
  world.batch([Hauler, Inventory], (truck, hauler, cargo) => {
    if (servicing(sim, truck) || world.has(truck, Landing)) return
    const order = hauler.order
    if (!order || world.has(truck, Path) || world.has(truck, Converting)) return
    const end = () => {
      hauler.order = null
      hauler.waiting = false
      hauler.loading = false
    }
    const to = order.to as Entity
    const from = order.from as Entity
    const player = ownerOf(sim, truck)
    if (!isCarryTarget(sim, player, to, order.resource) || foreignCargo(sim, truck, order.resource) !== undefined) {
      end()
      return
    }
    const carried = amountOf(cargo, order.resource)
    const planned = manualTripAmount(order, cargo, carried)
    if (!order.full) {
      const want = planned - carried
      const spare = from !== NONE && isCarrySource(sim, player, from) ? spareOf(sim, from, order.resource) : 0
      if (want > EPSILON && spare > EPSILON) {
        if (!reaches(sim, from, truck)) {
          if (seekDue(sim, truck, hauler)) seeking.push({ truck, building: from, beam: beamFor(sim, from, truck) })
          hauler.waiting = true
          return
        }
        hauler.waiting = false
        const moved = transfer(sim, from, truck, order.resource, Math.min(want, spare))
        hauler.loading = moved > EPSILON
        if (moved > EPSILON) return
      }
      // Набрал, сколько нужно и влезает, или брать больше нечего: везёт, что есть, а пустой — приказ кончен.
      if (carried <= EPSILON) {
        end()
        return
      }
      order.full = true
    }
    if (carried <= EPSILON) {
      if (order.left <= EPSILON || order.from === NONE) end()
      else order.full = false
      return
    }
    if (!reaches(sim, truck, to)) {
      if (seekDue(sim, truck, hauler)) seeking.push({ truck, building: to, beam: beamFor(sim, truck, to) })
      hauler.waiting = true
      return
    }
    hauler.waiting = false
    const moved = transfer(sim, truck, to, order.resource, planned)
    hauler.loading = moved > EPSILON
    order.left -= moved
    // Получателю некуда класть — приказ кончен: остаток грузовик отвезёт в хранилище сам.
    if (moved <= EPSILON) end()
  })
  measured?.('carry')
  for (const { truck, building, beam } of seeking) seekBeam(sim, truck, building, beam)
  measured?.('paths')
}
