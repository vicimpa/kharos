import { saveLand } from '@kharos/engine/terrain'
import type { Entity, WorldSnapshot } from '@kharos/engine/ecs'
import { materializeAlliances } from './players/allies'
import { applyLevel, buildingSpec } from './base/buildings'
import { Building, Carrier, Flight, Inventory, Pave, Player, Position, Producer, SAVED, Site, Unit } from './components'
import { adoptLegacyDeposits, saveDeposits, type DepositsSave } from './terrain/deposits'
import { isTopic, pathTo, topicsBefore } from './economy/topics'
import { equipStorage } from './economy/inventory'
import { loadPaving, savePaving, settlePave } from './terrain/paved'
import { copyOptions, type Sim, type SimOptions } from './state'
import { saveLandMemory, type LandMemorySave } from './vision/landMemory'
import { savePaveMemory, type PaveMemorySave } from './vision/paveMemory'
import { saveBuildMemory, type BuildMemorySave } from './vision/buildMemory'
import { mountTurrets } from './combat/turrets'
import { unitSpec } from './units/unitTypes'

/** Текущая версия KHRS. Поддерживаемые старые версии и миграции определяет session/save. */
export const SAVE_VERSION = 23

export interface SimSave<W extends WorldSnapshot | string = WorldSnapshot> extends SimOptions {
  version: typeof SAVE_VERSION
  tick: number
  world: W
  /** Разведанное каждым игроком, см. Vision.map. В старых сохранениях его нет: там карта начинается закрытой. */
  explored?: Record<string, number[]>
  /** Карта мира, см. saveLand: с ней мир не зависит от того, каким стал генератор. */
  land: Uint8Array
  /** Что игроки знают о правках карты, см. landMemory.ts. */
  landMemory?: LandMemorySave
  /** Месторождения, см. DepositLayer. В прежних сохранениях их нет: клетки досчитает генератор. */
  deposits?: DepositsSave
  /** Готовое покрытие, см. savePaving. В прежних сохранениях его нет: там оно — сущности, и при загрузке уходит в слой. */
  paving?: number[]
  /** Что игроки знают о покрытии, см. paveMemory.ts. */
  paveMemory?: PaveMemorySave
  /** Какими игроки помнят чужие здания, см. buildMemory.ts. В прежних сохранениях этого нет: там их не помнят. */
  buildMemory?: BuildMemorySave
}

/** Большую карту копируем только при смене ревизии. Кэш принадлежит одному миру. */
export function snapshotter() {
  let land: { revision: number; bytes: Uint8Array } | undefined
  function capture<W extends WorldSnapshot | string>(sim: Sim, world: W): SimSave<W> {
    if (land?.revision !== sim.land.revision) land = { revision: sim.land.revision, bytes: saveLand(sim.land) }
    return {
      version: SAVE_VERSION,
      ...copyOptions(sim.options, { ...sim.rules }),
      tick: sim.time.tick,
      world,
      explored: Object.fromEntries(sim.vision.players().map((player) => [player, sim.vision.map(player)])),
      land: land.bytes,
      ...(sim.landMemory.original.size && { landMemory: saveLandMemory(sim.landMemory) }),
      deposits: saveDeposits(sim.deposits),
      paving: savePaving(sim.paving),
      paveMemory: savePaveMemory(sim.paveMemory),
      buildMemory: saveBuildMemory(sim.buildMemory),
    }
  }
  return {
    save: (sim: Sim) => capture(sim, sim.world.snapshot(SAVED)),
    saveForFile: (sim: Sim) => capture(sim, sim.world.snapshotJson(SAVED)),
  }
}

/** Сначала восстанавливаем слои и сущности, затем дополняем старые записи по действующим каталогам. */
export function restoreWorld(sim: Sim, save: SimSave) {
  if (save.paving) loadPaving(sim.paving, save.paving)
  sim.world.restore(save.world, SAVED)
  settlePaving(sim)
  materializeAlliances(sim)
  // Старые борта начинают с полным запасом. Сохраняем доступ к производству уже изученных видов.
  for (const [entity, unit] of sim.world.query(Unit)) {
    const flight = unitSpec(unit.type).flight
    if (flight && !sim.world.has(entity, Flight)) sim.world.add(entity, Flight({ seconds: flight.seconds }))
  }
  // Старая сборка уже списала обычное топливо. При отмене возвращаем ровно то, что было на входе.
  for (const [, producer] of sim.world.query(Producer)) {
    if (producer.progress <= 0 || !producer.queue.length || producer.paid) continue
    switch (producer.queue[0]) {
      case 'airTruck': producer.paid = { fuel: 4 }; break
      case 'drone': producer.paid = { silicon: 3, fuel: 4 }; break
      case 'gunship': producer.paid = { metal: 12, silicon: 4, fuel: 8 }; break
      case 'bomber': producer.paid = { metal: 10, fuel: 12, parts: 2 }; break
      case 'airTransport': producer.paid = { metal: 15, parts: 4, fuel: 8 }; break
    }
  }
  for (const [entity, player] of sim.world.query(Player)) {
    const research = [...player.research]
    const plan = [...player.plan]
    for (const topic of ['batteries', 'kerosene'] as const) {
      if (research.includes(topic)) continue
      const needs = (name: string) => isTopic(name) && topicsBefore(name).includes(topic)
      if (research.some(needs)) research.push(topic)
      else if (!plan.includes(topic)) {
        const index = plan.findIndex(needs)
        if (index >= 0) plan.splice(index, 0, ...pathTo(topic, [...research, ...plan.slice(0, index)]))
      }
    }
    if (research.length !== player.research.length || plan.length !== player.plan.length) {
      sim.world.set(entity, Player, { research, plan, lab: undefined })
    }
  }
  refreshStorage(sim)
  remount(sim)
  adoptLegacyDeposits(sim)
  for (const [player, map] of Object.entries(save.explored ?? {})) sim.vision.explore(Number(player), map)
}

/**
 * Готовое покрытие, сохранённое сущностями, — так его хранили до слоя, — уходит в слой, как достроенное, см. settlePave.
 */
function settlePaving(sim: Sim) {
  const done: Entity[] = []
  for (const [entity, pave] of sim.world.query(Pave)) if (pave.done && !pave.remove) done.push(entity)
  for (const entity of done) settlePave(sim, entity)
}

/**
 * Турели, положенные виду, но которых нет: их дали виду позже, чем записано сохранение (так MCV получил пушку
 * на крыше). Юниты и здания с турелями сохраняются вместе с ними, поэтому ставятся только недостающие.
 */
function remount(sim: Sim) {
  const { world } = sim
  const bare: Entity[] = []
  for (const [entity] of world.query(Position)) {
    if (world.has(entity, Carrier) || world.has(entity, Site)) continue
    const unit = world.get(entity, Unit)
    const building = unit ? undefined : world.get(entity, Building)
    const mounts = unit ? unitSpec(unit.type).mounts : building ? buildingSpec(building.type).mounts : undefined
    if (mounts?.length) bare.push(entity)
  }
  for (const entity of bare) mountTurrets(world, entity)
}

/**
 * Склад здания сохраняется целиком, вместе с объёмом и пределами, и старое сохранение принесло бы прежние числа.
 * Зданию, у которого склада в сохранении нет, а виду он положен, склад ставится пустым.
 * После загрузки они берутся из нынешнего описания здания; лишнее сверх нового предела не пропадает, а уходит
 * само, когда его развезут. Стройки не трогаются: их склад — под материалы.
 */
function refreshStorage(sim: Sim) {
  // Склад, который виду дали позже, чем записано сохранение (так он появился у лаборатории): ставится пустым.
  const bare: Entity[] = []
  for (const [entity, building] of sim.world.query(Building)) {
    if (buildingSpec(building.type).inventory && !sim.world.has(entity, Inventory) && !sim.world.has(entity, Site)) bare.push(entity)
  }
  for (const entity of bare) equipStorage(sim.world, entity, buildingSpec(sim.world.get(entity, Building)!.type))
  // Юниту, которому кузов дали позже, чем записано сохранение (так он появился у строителя), — пустой кузов и луч.
  const unequipped: Entity[] = []
  for (const [entity, unit] of sim.world.query(Unit)) if (unitSpec(unit.type).inventory && !sim.world.has(entity, Inventory)) unequipped.push(entity)
  for (const entity of unequipped) equipStorage(sim.world, entity, unitSpec(sim.world.get(entity, Unit)!.type))
  for (const [entity, building, inventory] of sim.world.query(Building, Inventory)) {
    if (sim.world.has(entity, Site)) continue
    const spec = buildingSpec(building.type)
    if (!spec.inventory) continue
    inventory.capacity = spec.inventory
    inventory.accepts = spec.accepts ?? []
    inventory.limits = { ...spec.limits }
    applyLevel(sim.world, entity)
  }
}
