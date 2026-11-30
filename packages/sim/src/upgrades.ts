import type { Entity } from '@kharos/engine/ecs'
import { MAX_LEVEL, isReady, levelGain, upgradeCost } from './buildings'
import { Building, Converting, Upgrade } from './components'
import { assignBuilders } from './worksites'
import { addCredits, creditsOf, pay } from './economy'
import { missingNetworkGood, returnToNetwork, takeFromNetwork } from './networkStock'
import type { Sim } from './sim'
import { hasResearch, type Topic } from './topics'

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
export function isUpgradable(sim: Sim, player: number, building: Entity) {
  const { world } = sim
  const built = world.get(building, Building)
  if (!built || !isReady(sim, player, building) || world.has(building, Converting) || world.has(building, Upgrade)) return false
  return levelGain(built.type) !== undefined && built.level < MAX_LEVEL
}

/** Чего не хватает на следующий уровень здания; undefined — всего хватает. */
export function upgradeLack(sim: Sim, player: number, building: Entity): UpgradeLack | undefined {
  const built = sim.world.get(building, Building)
  if (!built) return undefined
  if (!hasResearch(sim, player, levelTopic(built.level))) return 'research'
  const { credits, materials } = upgradeCost(built.type, built.level, sim.rules.upgradeScale)
  if (creditsOf(sim, player) < credits) return 'credits'
  return missingNetworkGood(sim, building, materials, true) && 'materials'
}

/**
 * Заказывает следующий уровень своего готового здания и посылает к нему строителей. Кредиты и готовое списываются
 * сразу: готовое — со складов энергосети здания, сначала из хранилищ. Возвращает, принят ли заказ.
 */
export function orderUpgrade(sim: Sim, player: number, building: Entity, builders: Entity[]) {
  const { world } = sim
  if (!isUpgradable(sim, player, building) || upgradeLack(sim, player, building)) return false
  const { type, level } = world.get(building, Building)!
  const scale = sim.rules.upgradeScale
  const { credits, materials } = upgradeCost(type, level, scale)
  if (!pay(sim, player, credits)) return false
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
