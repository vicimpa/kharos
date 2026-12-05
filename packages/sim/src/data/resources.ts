import type { Topic } from './research'

/**
 * Что симуляция знает о грузе. Как он называется и выглядит, знает клиент: см. render/art/icons.ts.
 * Груз лежит на складах (Inventory) и возится грузовиками; см. inventory.ts и logistics/dispatch.ts.
 *
 * Груз бывает трёх родов. Руда — то, что даёт шахта: её не продают и в рецепты она не идёт, только в переработку.
 * Ресурс — то, что выходит с переработки: его продают, из него строят и делают юнитов. Изделие — то, что собирает
 * из ресурсов сборочный цех: его не продают, оно идёт на стройку, в турели и на верхний тир (см. assembly.ts).
 * Ресурсы и изделия вместе — готовое: оно лежит в хранилищах.
 */
export interface ResourceSpec<Research extends string = Topic> {
  /** Цена единицы при продаже через космопорт, в кредитах. */
  price: number
  /** С орбиты не закупается: только своя добыча, чужая — набегом или подарком союзника. */
  mined?: boolean
  /** Для закупки с орбиты требуется эта тема исследования. */
  research?: Research
  /** Пояснение к записи для того, кто правит данные; игре не нужно. */
  about?: string
}

const definitions = {
  metal: { price: 10 },
  silicon: { price: 10 },
  fuel: { price: 12 },
  kharite: { about: 'Харит редок и дорог: месторождения его малы, а добыча медленная.', price: 60 },
  lithium: {
    about: 'Литий и уран — второй слой, а не обязательный набор: база без них работает. Литий идёт на накопители энергии. Литий с орбиты продают только тому, кто изучил его выпарку.',
    price: 30,
    research: 'lithiumOre',
  },
  uranium: {
    about: 'Уран закупить нельзя: иначе реактор и ядерный заряд покупались бы за кредиты (§9 п. 4 design.md).',
    price: 40,
    mined: true,
  },
} as const satisfies Record<string, ResourceSpec<string>>

export type Resource = keyof typeof definitions

export const RESOURCE_SPECS: Record<Resource, ResourceSpec> = definitions
