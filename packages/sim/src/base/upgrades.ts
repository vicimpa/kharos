import type { Entity } from '@kharos/engine/ecs'
import { MAX_LEVEL, isReady, levelGain, upgradeCost } from './buildings'
import { Building, Converting, Upgrade } from '../components'
import { assignBuilders } from './worksites'
import { addCredits, creditsOf, pay } from '../economy/credits'
import { missingNetworkGood, returnToNetwork, takeFromNetwork } from '../economy/networkStock'
import { entriesOf, type Amounts } from '../economy/resources'
import { gridOf, type Zone } from '../economy/zones'
import type { GameView, Sim } from '../state'
import { hasResearch, type Topic } from '../economy/topics'

/**
 * Уровни зданий. Шахту, переработку, хранилище, космопорт и электростанцию поднимают до MAX_LEVEL: каждый уровень
 * прибавляет LEVEL_BONUS к тому, что здание делает (см. levelGain и levelFactor в buildings.ts). Цена — кредиты
 * и готовое: стройблоки, выше — ещё и компоненты. Списывается она сразу при заказе, и готовое берётся со складов
 * энергосети здания — сначала его сети труб, потом сетей, задевших её зоной. Как энергия: электростанции трубы ни
 * к чему, и без этого её было не улучшить, пока к ней не протянут трубу. Отрезанное от базы и далёкое от неё здание
 * не улучшить, пока к нему не завезут груз. Работу делают строители, как стройку; здание всё это время работает.
 * Второй и третий уровни открывают исследования, см. research.ts.
 */

/** Почему здание нельзя улучшить сейчас: уровень не исследован, не хватает кредитов или готового в его сети. */
export type UpgradeLack = 'research' | 'credits' | 'materials'

/** Какое исследование открывает подъём здания с уровня level. */
export const levelTopic = (level: number): Topic => (level >= 2 ? 'levels3' : 'levels2')

/** Поднимают ли это здание игрока сейчас: своё, готовое, из тех, что улучшают, не на верхнем уровне и не в работе. */
export function isUpgradable(sim: GameView, player: number, building: Entity) {
  const { world } = sim
  const built = world.get(building, Building)
  if (!built || !isReady(sim, player, building) || world.has(building, Converting) || world.has(building, Upgrade)) return false
  return levelGain(built.type) !== undefined && built.level < MAX_LEVEL
}

/** Цена группы в кредитах общая. Материалы складываем отдельно для каждой энергосети. */
export function upgradePlan(sim: GameView, player: number, buildings: readonly Entity[]) {
  const materials: Amounts = {}
  const grids = new Map<Zone | Entity, { source: Entity; needs: Amounts }>()
  let cost = 0
  let lack: UpgradeLack | undefined
  for (const entity of buildings) {
    const built = sim.world.get(entity, Building)
    if (!built) continue
    if (!hasResearch(sim, player, levelTopic(built.level))) lack = 'research'
    const price = upgradeCost(built.type, built.level, sim.rules.upgradeScale)
    cost += price.credits
    const grid = gridOf(sim, entity) ?? entity
    let group = grids.get(grid)
    if (!group) grids.set(grid, group = { source: entity, needs: {} })
    for (const [resource, amount] of entriesOf(price.materials)) {
      materials[resource] = (materials[resource] ?? 0) + amount
      group.needs[resource] = (group.needs[resource] ?? 0) + amount
    }
  }
  if (!lack && cost > creditsOf(sim, player)) lack = 'credits'
  if (!lack) for (const { source, needs } of grids.values()) {
    if (missingNetworkGood(sim, source, needs, true)) {
      lack = 'materials'
      break
    }
  }
  return { cost, materials, lack }
}

export function upgradeLack(sim: Sim, player: number, building: Entity) {
  return upgradePlan(sim, player, [building]).lack
}

/**
 * Заказывает следующий уровень своего готового здания и посылает к нему строителей. Кредиты и готовое списываются
 * сразу: готовое — со складов энергосети здания, сначала из хранилищ. Возвращает, принят ли заказ.
 */
export function orderUpgrade(sim: Sim, player: number, building: Entity, builders: Entity[]) {
  const { world } = sim
  if (!isUpgradable(sim, player, building)) return false
  const { cost, materials, lack } = upgradePlan(sim, player, [building])
  if (lack || !pay(sim, player, cost)) return false
  const scale = sim.rules.upgradeScale
  takeFromNetwork(sim, building, materials, true)
  world.add(building, Upgrade({ scale }))
  assignBuilders(sim, player, building, builders)
  return true
}

/**
 * Отменяет улучшение: кредиты возвращаются целиком, готовое — в хранилища энергосети здания, а чему там нет места —
 * на землю у здания. Вложенная работа пропадает.
 */
export function cancelUpgrade(sim: Sim, player: number, building: Entity) {
  const { world } = sim
  const built = world.get(building, Building)
  const upgrade = world.get(building, Upgrade)
  if (!built || !upgrade || !isReady(sim, player, building)) return false
  const { credits, materials } = upgradeCost(built.type, built.level, upgrade.scale)
  world.remove(building, Upgrade)
  addCredits(sim, player, credits)
  returnToNetwork(sim, building, materials, true)
  return true
}
