import type { Resource } from './resources'
import type { Product } from './products'
import type { Ore } from './ores'

/** Готовый груз. */
export type Ware = Resource | Product
export type Good = Ware | Ore
export type Amounts = Partial<Record<Good, number>>
export type Materials = Partial<Record<Ware, number>>

/** Транспортный луч вида здания или юнита: см. компонент Beam. */
export interface BeamSpec {
  radius: number
  rate: number
  give?: boolean
  take?: boolean
}
