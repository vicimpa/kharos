import { DEFAULT_CONFIG, PEAK_RADIUS_LIMIT, type GeneratorConfig } from '@kharos/engine/terrain'
import { t, type Key } from '@kharos/i18n'
import { row, slider } from '../form'
import type { Ui } from '../frame'
import { COLORS } from '../widgets'

/** Ползунок местности для человека: доля от 0 до 1 переводится в параметр генератора и обратно. */
interface Knob {
  key: 'rockLevel' | 'swampLevel' | 'zoneScale' | 'zoneWarp' | 'biomeScale' | 'peakChance'
  from: number
  to: number
}

export const KNOBS: Knob[] = [
  // Чем ниже уровень скал, тем их больше: ползунок «больше» вправо.
  { key: 'rockLevel', from: 0.75, to: 0.45 },
  { key: 'swampLevel', from: 0.2, to: 0.5 },
  { key: 'zoneScale', from: 24, to: 120 },
  { key: 'zoneWarp', from: 0, to: 80 },
  { key: 'biomeScale', from: 80, to: 600 },
  { key: 'peakChance', from: 0, to: 1 },
]

/** Готовые местности: отличия от генератора по умолчанию. */
export const PRESETS: { label: Key; generator: Partial<GeneratorConfig> }[] = [
  { label: 'menu.presets.normal', generator: {} },
  { label: 'menu.presets.rocky', generator: { rockLevel: 0.5, swampLevel: 0.3, peakChance: 0.5 } },
  { label: 'menu.presets.desert', generator: { rockLevel: 0.68, swampLevel: 0.25, zoneScale: 80 } },
  { label: 'menu.presets.swamps', generator: { rockLevel: 0.62, swampLevel: 0.46, zoneWarp: 50 } },
  { label: 'menu.presets.islands', generator: { rockLevel: 0.6, swampLevel: 0.5, zoneScale: 40, zoneWarp: 10 } },
]

export const knobValue = (knob: Knob, config: GeneratorConfig) => Math.max(0, Math.min(1, (config[knob.key] - knob.from) / (knob.to - knob.from)))

/** Отличия местности от генератора по умолчанию, без зерна: их и хранит слот. */
export function generatorChanges(config: GeneratorConfig) {
  const changes: Partial<GeneratorConfig> = {}
  for (const key of Object.keys(DEFAULT_CONFIG) as (keyof typeof DEFAULT_CONFIG)[]) if (key !== 'seed' && config[key] !== DEFAULT_CONFIG[key]) changes[key] = config[key]
  return changes
}

/** Поле тонкой настройки генератора: ползунок одного числового параметра. */
interface Field {
  key: keyof GeneratorConfig
  label: Key
  min: number
  max: number
  step: number
}

const biomeFields = (prefix: 'salt' | 'red' | 'marsh'): Field[] => [
  { key: `${prefix}SwampShift`, label: 'generator.fields.swampShift', min: -0.2, max: 0.2, step: 0.005 },
  { key: `${prefix}RockShift`, label: 'generator.fields.rockShift', min: -0.2, max: 0.2, step: 0.005 },
  { key: `${prefix}PeakFactor`, label: 'generator.fields.peakFactor', min: 0, max: 4, step: 0.1 },
]

/** Группы тонкой настройки генератора. */
const GENERATOR_GROUPS: { title: Key; fields: Field[] }[] = [
  {
    title: 'generator.groups.zones',
    fields: [
      { key: 'biomeScale', label: 'generator.fields.biomeScale', min: 40, max: 600, step: 10 },
      { key: 'zoneScale', label: 'generator.fields.zoneScale', min: 16, max: 160, step: 1 },
      { key: 'zoneWarp', label: 'generator.fields.zoneWarp', min: 0, max: 80, step: 1 },
      { key: 'swampLevel', label: 'generator.fields.swampLevel', min: 0, max: 1, step: 0.005 },
      { key: 'rockLevel', label: 'generator.fields.rockLevel', min: 0, max: 1, step: 0.005 },
    ],
  },
  {
    title: 'generator.groups.peaks',
    fields: [
      { key: 'peakChance', label: 'generator.fields.chance', min: 0, max: 1, step: 0.01 },
      { key: 'peakMinRadius', label: 'generator.fields.peakMinRadius', min: 0.5, max: PEAK_RADIUS_LIMIT, step: 0.05 },
      { key: 'peakMaxRadius', label: 'generator.fields.peakMaxRadius', min: 0.5, max: PEAK_RADIUS_LIMIT, step: 0.05 },
      { key: 'doubleChance', label: 'generator.fields.doubleChance', min: 0, max: 1, step: 0.01 },
      { key: 'tripleChance', label: 'generator.fields.tripleChance', min: 0, max: 1, step: 0.01 },
    ],
  },
  {
    title: 'generator.groups.deposits',
    fields: [
      { key: 'depositChance', label: 'generator.fields.chance', min: 0, max: 1, step: 0.01 },
      { key: 'depositRichness', label: 'generator.fields.depositRichness', min: 0.1, max: 5, step: 0.1 },
    ],
  },
  { title: 'generator.groups.salt', fields: biomeFields('salt') },
  { title: 'generator.groups.red', fields: biomeFields('red') },
  { title: 'generator.groups.marsh', fields: biomeFields('marsh') },
]

/** Ползунки тонкой настройки по группам: каждая — в утопленной рамке. Возвращает новые значения или null. */
export function generatorGroups(ui: Ui, values: GeneratorConfig, width: number): GeneratorConfig | null {
  let next: GeneratorConfig | null = null
  for (const group of GENERATOR_GROUPS) {
    ui.box({ skin: 'well', padding: [8, 10], direction: 'column', gap: 6, width }, () => {
      ui.text(t(group.title), { color: COLORS.dim })
      for (const field of group.fields) {
        const value = (next ?? values)[field.key] as number
        row(ui, t(field.label), 96, () => {
          const moved = slider(ui, `gen:${String(field.key)}`, value, { min: field.min, max: field.max, step: field.step, width: width - 20 - 96 - 48 - 16 })
          if (moved !== value) next = { ...(next ?? values), [field.key]: moved }
          ui.box({ width: 48, direction: 'row', justify: 'end' }, () => ui.text(String(value)))
        })
      }
    })
  }
  return next
}
