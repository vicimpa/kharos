import type { Entity, Time, World, WorldView } from '@kharos/engine/ecs'
import type { GeneratorConfig, Land } from '@kharos/engine/terrain'
import type { BuildingType, Occupancy } from './base/buildings'
import type { Command } from './orders/command'
import type { Rules } from './rules'
import type { SimSave } from './snapshot'
import type { DepositLayer } from './terrain/deposits'
import type { Paving } from './terrain/paved'
import type { Traces } from './terrain/traces'
import type { WeatherOptions } from './terrain/weather'
import type { BuildMemory } from './vision/buildMemory'
import type { Vision } from './vision/field'
import type { LandMemory } from './vision/landMemory'
import type { PaveMemory } from './vision/paveMemory'

/** Частота мира определяет длительность тика в сохранениях KHRS. */
export const TICKS_PER_SECOND = 20

/** Границы карты в тайлах. Правая и нижняя — не включая. */
export interface Bounds {
  left: number
  top: number
  right: number
  bottom: number
}

export interface SimOptions {
  generator: GeneratorConfig
  /** Ширина карты в тайлах; height — высота, нет — карта квадратная. Середина карты — в начале координат. */
  size: number
  height?: number
  /** Правила; чего нет — по умолчанию. */
  rules?: Partial<Rules>
  /** Туман войны; false — каждый видит всю карту и всё на ней. По умолчанию включён. */
  fog?: boolean
  /** Смена дня и ночи и непогода; чего нет — по умолчанию. См. weather.ts. */
  weather?: Partial<WeatherOptions>
}

/** Результаты исполненных действий с начала последнего advance. */
export type SimEvent =
  | { type: 'built'; entity: Entity; player: number; building: BuildingType; x: number; y: number }
  | { type: 'gift'; player: number; to: number; units: number }
  | { type: 'ferryDeparted' | 'ferryArrived'; player: number; to: number }

/** Данные, на которых работают игровые запросы и отрисовка. У каждого клиента своя видимая часть мира. */
export interface GameView {
  readonly options: SimOptions
  readonly bounds: Bounds
  readonly world: WorldView
  readonly land: Land
  readonly deposits: DepositLayer
  readonly occupancy: Pick<Occupancy, 'at' | 'inCell'>
  readonly paving: Pick<Paving, 'at' | 'laid' | 'size' | 'tiles' | 'unfinished'>
  readonly vision: Pick<Vision, 'sees' | 'seer' | 'explored' | 'seesEntity' | 'cells' | 'field' | 'seenCells' | 'exploredIn' | 'map'>
  readonly traces: Pick<Traces, 'all' | 'fresh' | 'inCell' | 'since'>
  readonly rules: Readonly<Rules>
  readonly time: Readonly<Time>
}

/** Полный мир. Только здесь есть история разведки всех игроков, очередь команд и сохранение партии. */
export interface Sim extends GameView {
  readonly world: World
  readonly occupancy: Occupancy
  readonly paving: Paving
  readonly vision: Vision
  readonly traces: Traces
  readonly rules: Rules
  readonly time: Time
  readonly landMemory: LandMemory
  readonly paveMemory: PaveMemory
  readonly buildMemory: BuildMemory
  /** Игроки в сети. В локальной партии все считаются подключёнными. */
  online: ReadonlySet<number> | null
  /** Ставит команду игрока player в очередь. Она выполнится в начале следующего тика. */
  send(player: number, command: Command): void
  /** Удаляет ещё не выполненные приказы игрока при сбросе его базы. */
  discardCommands(player: number): void
  /** Продвигает симуляцию на seconds реального времени. Возвращает число сделанных тиков. */
  advance(seconds: number): number
  /** События последнего advance, по порядку. Следующий advance начинает список заново. */
  readonly events: SimEvent[]
  save(): SimSave
  /** Для записи в файл мир уже переведён в JSON. */
  saveForFile(): SimSave<string>
  destroy(): void
}

/** Границы карты шириной size и высотой height (нет — квадрат) с серединой в начале координат. */
export function boundsOf(size: number, height = size): Bounds {
  const halfX = Math.floor(size / 2)
  const halfY = Math.floor(height / 2)
  return { left: -halfX, top: -halfY, right: size - halfX, bottom: height - halfY }
}

/** Мир и снимок владеют отдельными копиями настроек. Правила мира можно менять по ходу партии. */
export function copyOptions(source: SimOptions, rules: Rules): SimOptions {
  const { generator, size, height, fog, weather } = source
  return {
    generator: { ...generator }, size, rules,
    ...(height && height !== size && { height }),
    ...(fog === false && { fog }),
    ...(weather && { weather: { ...weather } }),
  }
}
