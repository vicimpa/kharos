import type { Resource } from './resources'

interface OreSpec { resource: Resource; about?: string }

const definitions = {
  metalOre: { resource: 'metal' },
  siliconOre: { resource: 'silicon' },
  fuelOre: { resource: 'fuel' },
  khariteOre: { resource: 'kharite' },
  lithiumOre: { resource: 'lithium' },
  uraniumOre: { resource: 'uranium' },
} as const satisfies Record<string, OreSpec>

export type Ore = keyof typeof definitions

export const ORE_SPECS: Record<Ore, OreSpec> = definitions
