import { DEFAULT_CONFIG, type GeneratorConfig } from '@kharos/engine/terrain'
import { DEFAULT_RULES, type Rules } from '@kharos/sim/rules'
import { DEFAULT_BATTLE_CONFIG, DEFAULT_WORLD_SIZE, type BattleConfig } from '@kharos/sim/settings'

/** Параметры отрисовки: меняют только картинку, мир при этом не перегенерируется. */
const DEFAULT_RENDER_CONFIG = {
  /** Насколько часто встречаются поля барханов в эрге и в красных пустошах: 0 — нет совсем, 1 — сплошь. */
  ergDunes: 0.6,
  redDunes: 0.37,
  /** Отступ барханов от скал и болот: 0 — вплотную, больше — только в глубине песков. */
  duneMargin: 0.3,
}

export interface MapSettings {
  generator: GeneratorConfig
  size: number
  render: typeof DEFAULT_RENDER_CONFIG
  battle: BattleConfig
  rules: Rules
}

/** Параметры симуляции из настроек карты при создании мира. */
export const simOptions = ({ generator, size, rules }: MapSettings) => ({ generator, size, rules })

export const DEFAULT_SETTINGS: MapSettings = {
  generator: DEFAULT_CONFIG,
  size: DEFAULT_WORLD_SIZE,
  render: DEFAULT_RENDER_CONFIG,
  battle: DEFAULT_BATTLE_CONFIG,
  rules: DEFAULT_RULES,
}
