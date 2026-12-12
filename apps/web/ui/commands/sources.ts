import { t } from '@kharos/i18n'
import { BUILDING_TYPES, type BuildingType, buildingSpec } from '@kharos/sim/base'
import {
  type Good, ORE_OF, type Ore, PRODUCT_SPECS, type Product, RESOURCE_SPECS, type Resource, type Topic,
  entriesOf, isOrbital, isOre, isProduct,
} from '@kharos/sim/economy'
import type { TechState } from '../../game/hud/read'

/** Какое здание перерабатывает руду и какое собирает изделие: первое такое по порядку видов. */
const REFINERIES = new Map<Ore, BuildingType>()
const PLANTS = new Map<Product, BuildingType>()
for (const type of BUILDING_TYPES) {
  const { refines, assembles } = buildingSpec(type)
  if (refines && !REFINERIES.has(refines)) REFINERIES.set(refines, type)
  if (assembles && !PLANTS.has(assembles)) PLANTS.set(assembles, type)
}

const known = (tech: TechState, topic: Topic | undefined) =>
  !topic || tech.topics.some(view => view.topic === topic && view.status === 'done')

function named(tech: TechState, type: BuildingType | undefined) {
  return type && known(tech, buildingSpec(type).research) ? t(`buildings.${type}`) : ''
}

/** Что выйдет из месторождения и через что: «Металлическая руда → Плавильня → Металл». */
export function chainOf(resource: Resource, tech: TechState) {
  const ore = ORE_OF[resource]
  const refinery = named(tech, REFINERIES.get(ore))
  return refinery && `${t(`goods.${ore}`)} → ${refinery} → ${t(`goods.${resource}`)}`
}

/**
 * Откуда берётся груз — тому, кому его не хватает: ресурс — «Металлическая руда → Плавильня», и, если его продают
 * с орбиты, «или купить: Космопорт»; изделие — «Металл ×2, Кремний ×1 → Завод стройблоков». Руду даёт шахта: о ней
 * подсказки нет. Выводится из описаний зданий и рецептов, а не пишется текстом.
 */
export function sourceOf(good: Good, tech: TechState) {
  if (isOre(good)) return ''
  if (isProduct(good)) {
    const plant = named(tech, PLANTS.get(good))
    if (!plant) return ''
    const recipe = entriesOf(PRODUCT_SPECS[good].recipe).map(([resource, amount]) => `${t(`goods.${resource}`)} ×${amount}`)
    return `${recipe.join(', ')} → ${plant}`
  }
  const ore = ORE_OF[good]
  const refinery = named(tech, REFINERIES.get(ore))
  const port = isOrbital(good) && known(tech, RESOURCE_SPECS[good].research) ? named(tech, 'spaceport') : ''
  if (!refinery) return port
  const made = `${t(`goods.${ore}`)} → ${refinery}`
  return port ? `${made} ${t('hud.orBuy', { building: port })}` : made
}
