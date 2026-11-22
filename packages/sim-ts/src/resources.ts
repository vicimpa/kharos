import { RESOURCE_SPECS, type Resource } from '@kharos/base/resources'
import { ORE_SPECS, type Ore } from '@kharos/base/ores'
import { PRODUCT_SPECS, type Product, type ProductSpec } from '@kharos/base/products'
import type { Amounts, Good, Ware } from '@kharos/base/cargo'

export { RESOURCE_SPECS, type ResourceSpec, type Resource } from '@kharos/base/resources'
export { PRODUCT_SPECS, type ProductSpec, type Product } from '@kharos/base/products'
export type { Ore } from '@kharos/base/ores'
export type { Amounts, Good, Ware } from '@kharos/base/cargo'

export const RESOURCES = Object.keys(RESOURCE_SPECS) as Resource[]

export const ORES = Object.keys(ORE_SPECS) as Ore[]

/** Что выходит из этого вида руды: переработка делает из руды металла металл. */
export const resourceOf = (ore: Ore): Resource => ORE_SPECS[ore].resource

/** Чем добывают этот ресурс: месторождение металла даёт металлическую руду. */
export const ORE_OF = Object.fromEntries(ORES.map((ore) => [ORE_SPECS[ore].resource, ore])) as Record<Resource, Ore>

export const PRODUCTS = Object.keys(PRODUCT_SPECS) as Product[]
export const productSpec = (product: Product): ProductSpec => PRODUCT_SPECS[product]

/** На сколько сборок цех держит сырьё про запас: больше он у зоны не просит. */
const STOCKED_CYCLES = 4

/** Сколько какого сырья цех держит под рецепт: столько он и заказывает у зоны. */
export const stockedFor = (product: Product): Amounts =>
  Object.fromEntries(Object.entries(productSpec(product).recipe).map(([resource, amount]) => [resource, amount * STOCKED_CYCLES]))

/** Готовое: ресурсы и изделия. Его хранят хранилища и тратят стройки и производство. */
export const WARES: Ware[] = [...RESOURCES, ...PRODUCTS]

/** Всё, что лежит на складах, — и руда, и готовое. */
export const GOODS: Good[] = [...WARES, ...ORES]

/** Руда это или готовое: руду в рецепты не берут, готовое в переработку не кладут. */
export const isOre = (good: Good): good is Ore => ORES.includes(good as Ore)

/** Изделие ли это: его собирает цех и не продаёт космопорт. */
export const isProduct = (good: Good): good is Product => PRODUCTS.includes(good as Product)

/** Что лежит в amounts, парами груз — количество, без нулей. */
export const entriesOf = (amounts: Amounts) =>
  (Object.entries(amounts) as [Good, number][]).filter(([, amount]) => amount > 0)

/** Сколько всего в amounts, всего груза вместе. */
export const totalOf = (amounts: Amounts) => entriesOf(amounts).reduce((sum, [, amount]) => sum + amount, 0)
