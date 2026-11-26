import { DEFAULT_CONFIG, type GeneratorConfig } from './generatorConfig'
import { DEFAULT_RULES, type Rules } from '@kharos/data/rules'

/** Параметры отрисовки: меняют только картинку, мир при этом не перегенерируется. */
export const DEFAULT_RENDER_CONFIG = {
  /** Насколько часто встречаются поля барханов в эрге и в красных пустошах: 0 — нет совсем, 1 — сплошь. */
  ergDunes: 0.6,
  redDunes: 0.37,
  /** Отступ барханов от скал и болот: 0 — вплотную, больше — только в глубине песков. */
  duneMargin: 0.3,
}
export type RenderConfig = typeof DEFAULT_RENDER_CONFIG

/** Параметры мира, не относящиеся к генератору местности. Их смена, как и смена генератора, начинает мир заново. */
export const DEFAULT_WORLD_CONFIG = {
  /** Сторона карты в тайлах. Временная мера: с окончательным размером мира определимся позже. */
  size: 1024,
}
export type WorldConfig = typeof DEFAULT_WORLD_CONFIG

/**
 * Параметры случайного боя. Действуют со следующего боя: идущий не прерывают.
 * Поля с именами юнитов — насколько часто тип попадает в армию: 0 — не попадает совсем.
 */
export const DEFAULT_BATTLE_CONFIG = {
  /** Сколько кредитов стоит армия каждой стороны. */
  budget: 3500,
  /** На сколько тайлов от точки встречи стоит передний ряд каждой стороны. */
  gap: 6,
  /** 1 — у сторон одинаковый состав, 0 — у каждой свой. */
  mirror: 0,
  infantry: 1,
  rocketeer: 1,
  buggy: 1,
  lancer: 1,
  tank: 1,
  tesla: 1,
  carrier: 1,
  drone: 1,
  gunship: 1,
}
export type BattleConfig = typeof DEFAULT_BATTLE_CONFIG

export interface MapSettings {
  generator: GeneratorConfig
  world: WorldConfig
  render: RenderConfig
  battle: BattleConfig
  rules: Rules
}

/** Параметры симуляции из настроек карты при создании мира. */
export const simOptions = (settings: MapSettings) => ({ generator: settings.generator, size: settings.world.size, rules: settings.rules })

export const DEFAULT_SETTINGS: MapSettings = {
  generator: DEFAULT_CONFIG,
  world: DEFAULT_WORLD_CONFIG,
  render: DEFAULT_RENDER_CONFIG,
  battle: DEFAULT_BATTLE_CONFIG,
  rules: DEFAULT_RULES,
}
