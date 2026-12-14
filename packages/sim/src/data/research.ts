import type { Amounts } from './cargo'
import type { DepositKind } from './deposits'

/**
 * Что открывает тему-открытие: у игрока достроена лаборатория (lab), он видит месторождение (любое — deposit, или своего
 * вида) или поставил на него шахту, в его хранилище или переработке появился готовый ресурс (refined).
 */
export type Trigger = 'lab' | 'deposit' | DepositKind | 'refined'
export interface TopicSpec<Prerequisite extends string = Topic> {
  /** Темы, без которых эту не начать. */
  after?: readonly Prerequisite[]
  /** Что тема тратит за всё исследование на первом ярусе: ярусом выше — больше. Без поля — только кредиты. */
  uses?: Amounts
  /** Тема-открытие: открывается сама, когда это случилось с игроком, и ничего не стоит. */
  trigger?: Trigger
  /** Пояснение к записи для того, кто правит данные; игре не нужно. */
  about?: string
}

const definitions = {
  science: {
    about: 'Открытия: научный метод — когда достроена первая лаборатория (без него не начать ни одну тему), шахта — когда найдено любое месторождение, руда — когда найдено её месторождение, космопорт — когда есть что продать.',
    trigger: 'lab',
  },
  prospecting: { trigger: 'deposit' },
  metalFound: { trigger: 'metal' },
  siliconFound: { trigger: 'silicon' },
  fuelFound: { trigger: 'fuel' },
  khariteFound: { trigger: 'kharite' },
  lithiumFound: { trigger: 'lithium' },
  uraniumFound: { trigger: 'uranium' },
  trade: { trigger: 'refined' },
  walls: {
    about: 'Ярус 1: стены, радар и дороги — за одни кредиты: с них начинается база. Одинаковые здания вплотную и так одна сеть, а трубы из металла — после плавки.',
    after: ['science'],
  },
  radar: { after: ['science'] },
  roads: { after: ['science'] },
  metalOre: {
    about: 'Ярус 1: переработка трёх обычных руд — каждая открывается, когда найдено её месторождение, и изучается на руде из шахты.',
    after: ['science', 'metalFound'],
    uses: { metalOre: 10 },
  },
  siliconOre: { after: ['science', 'siliconFound'], uses: { siliconOre: 10 } },
  fuelOre: { after: ['science', 'fuelFound'], uses: { fuelOre: 10 } },
  pipes: {
    about: 'Ярус 2: трубы, редкие руды, первые цеха, оборона.',
    after: ['metalOre'],
    uses: { metal: 4 },
  },
  khariteOre: { after: ['siliconOre', 'khariteFound'], uses: { khariteOre: 6 } },
  lithiumOre: { after: ['metalOre', 'lithiumFound'], uses: { lithiumOre: 6 } },
  blocks: { after: ['metalOre', 'siliconOre'], uses: { metal: 6, silicon: 3 } },
  ammo: { after: ['metalOre'], uses: { metal: 8 } },
  gates: { after: ['walls', 'metalOre'], uses: { metal: 6 } },
  bridges: { after: ['roads', 'metalOre'], uses: { metal: 8 } },
  infantry: {
    about: 'Ярус 3: пехота — когда есть патроны: без них её магазины не пополнить; колодцы — после труб, накопитель — на литии.',
    after: ['ammo'],
  },
  wells: { after: ['pipes'], uses: { metal: 6 } },
  batteries: { after: ['metalOre', 'siliconOre'], uses: { metal: 3, silicon: 3 } },
  kerosene: { after: ['fuelOre'], uses: { fuel: 4 } },
  accumulators: { after: ['lithiumOre', 'batteries'], uses: { lithium: 6 } },
  rockets: { about: 'Ярус 4: ракеты и огонь пехоте.', after: ['infantry', 'fuelOre'], uses: { fuel: 6 } },
  flamer: { after: ['infantry', 'fuelOre'], uses: { fuel: 8 } },
  uraniumOre: {
    about: 'Ярус 3: уран, компоненты, машинный завод, аэродром и ремонт, второй уровень зданий.',
    after: ['khariteOre', 'uraniumFound'],
    uses: { uraniumOre: 6 },
  },
  parts: { after: ['khariteOre', 'blocks'], uses: { silicon: 4, kharite: 2 } },
  vehicles: { after: ['blocks'], uses: { metal: 6, blocks: 3 } },
  aviation: { after: ['blocks', 'batteries'], uses: { metal: 4, blocks: 2, batteries: 2 } },
  levels2: { after: ['blocks'], uses: { blocks: 6 } },
  repair: { after: ['blocks'], uses: { blocks: 4 } },
  foundation: { after: ['blocks'], uses: { blocks: 4 } },
  earthworks: {
    about: 'Ярус 4: тяжёлая техника, лазеры, стержни, третий уровень зданий, землеройные работы.',
    after: ['foundation'],
    uses: { metal: 6, blocks: 2 },
  },
  exchange: { after: ['trade', 'parts'], uses: { parts: 1 } },
  lasers: { after: ['vehicles'], uses: { silicon: 4, metal: 2 } },
  armor: { after: ['vehicles', 'parts'], uses: { metal: 6, parts: 1 } },
  airTransport: { after: ['aviation', 'parts', 'kerosene'], uses: { fuel: 2, parts: 1 } },
  gunship: { after: ['aviation', 'kerosene'], uses: { metal: 4, silicon: 2, fuel: 3 } },
  bombing: { after: ['aviation', 'parts', 'kerosene'], uses: { metal: 3, fuel: 4, parts: 1 } },
  levels3: { after: ['levels2', 'parts'], uses: { blocks: 4, parts: 1 } },
  rods: { after: ['uraniumOre', 'blocks'], uses: { uranium: 4, metal: 2 } },
  arcs: {
    about: 'Ярус 5: разряд, щит, осада, реактор.',
    after: ['lasers', 'parts'],
    uses: { silicon: 2, parts: 2 },
  },
  shields: { after: ['lasers', 'parts'], uses: { parts: 2 } },
  siege: { after: ['armor'], uses: { metal: 4, blocks: 1, parts: 1 } },
  atom: { after: ['rods', 'parts'], uses: { rods: 2, parts: 1 } },
  warheads: { about: 'Ярус 6: ракетная шахта.', after: ['atom'], uses: { rods: 3, parts: 2 } },
} as const satisfies Record<string, TopicSpec<string>>

export type Topic = keyof typeof definitions

export const RESEARCH: Record<Topic, TopicSpec> = definitions
