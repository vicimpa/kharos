import type { Resource } from './resources'

/**
 * Рецепт изделия: что уходит на одну сборку и сколько штук она даёт. Нормы нет: цех собирает, пока готовому есть
 * куда лечь, — хранилища не бесконечны, а лишний цех игрок выключает сам.
 */
export interface ProductSpec {
  recipe: Partial<Record<Resource, number>>
  yield: number
  /** Пояснение к записи для того, кто правит данные; игре не нужно. */
  about?: string
}

const definitions = {
  blocks: { recipe: { metal: 2, silicon: 1 }, yield: 1 },
  ammo: { recipe: { metal: 1 }, yield: 10 },
  parts: { recipe: { silicon: 2, kharite: 1 }, yield: 1 },
  rods: {
    about: 'Топливные стержни — реактору и боеголовке (§9 п. 4 design.md): второй слой, как и сам уран.',
    recipe: { uranium: 2, metal: 1 },
    yield: 1,
  },
  batteries: { recipe: { metal: 2, silicon: 2 }, yield: 2 },
  kerosene: { recipe: { fuel: 3 }, yield: 2 },
} satisfies Record<string, ProductSpec>

export type Product = keyof typeof definitions

export const PRODUCT_SPECS: typeof definitions & Record<Product, ProductSpec> = definitions

/** Цех держит сырьё на четыре полные сборки. Те же количества он запрашивает у своей зоны. */
export const STOCK_CYCLES = 4

export function stockedFor(product: Product): Partial<Record<Resource, number>> {
  const recipe = PRODUCT_SPECS[product].recipe
  return Object.fromEntries(Object.entries(recipe).map(([resource, amount]) => [resource, STOCK_CYCLES * amount]))
}
