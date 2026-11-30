export type BiomeName = 'erg' | 'saltFlats' | 'redWastes' | 'marsh'

export interface DepositSpec {
  /** Постоянный код в сохранении и сетевом слое. Следующий вид получает следующий свободный номер. */
  code: number
  min: number
  max: number
  rate: number
  /** Доля этого вида среди месторождений биома, по имени биома из Biome (с маленькой буквы). */
  biomes: Record<BiomeName, number>
  about?: string
}

const definitions = {
  metal: {
    code: 0,
    min: 1200,
    max: 2500,
    rate: 1,
    biomes: { erg: 0.3, saltFlats: 0.32, redWastes: 0.4, marsh: 0.32 },
  },
  silicon: {
    code: 1,
    min: 1200,
    max: 2500,
    rate: 1,
    biomes: { erg: 0.18, saltFlats: 0.3, redWastes: 0.18, marsh: 0.18 },
  },
  fuel: {
    code: 2,
    min: 800,
    max: 1600,
    rate: 0.8,
    biomes: { erg: 0.14, saltFlats: 0.14, redWastes: 0.14, marsh: 0.38 },
  },
  kharite: {
    code: 3,
    min: 200,
    max: 400,
    rate: 0.3,
    biomes: { erg: 0.34, saltFlats: 0.08, redWastes: 0.08, marsh: 0.08 },
  },
  lithium: {
    code: 4,
    min: 400,
    max: 800,
    rate: 0.5,
    biomes: { erg: 0.02, saltFlats: 0.14, redWastes: 0.02, marsh: 0.02 },
  },
  uranium: {
    code: 5,
    min: 300,
    max: 600,
    rate: 0.3,
    biomes: { erg: 0.02, saltFlats: 0.02, redWastes: 0.18, marsh: 0.02 },
  },
} as const satisfies Record<string, DepositSpec>

export type DepositKind = keyof typeof definitions

export const DEPOSIT_KINDS: Record<DepositKind, DepositSpec> = definitions
