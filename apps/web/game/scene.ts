import type { Alerts } from './alerts'
import type { Replica } from '@kharos/session/replica'
import type { Entity } from '@kharos/engine/ecs'
import type { MapSettings } from '../settings'
import type { GameView, Sim } from '@kharos/sim'
import type { BuildingType } from '@kharos/sim/base'
import type { Good } from '@kharos/sim/economy'
import type { PlayerCommand } from '@kharos/sim/orders'
import { type DepositKind, type DigKind, type PaveKind, type Weather, weatherAt } from '@kharos/sim/terrain'
import { Camera, type Point } from './camera/view'

/** Прямоугольник в тайлах, заданный двумя противоположными углами. */
interface Box {
  fromX: number
  fromY: number
  toX: number
  toY: number
}

/** Рамка выделения, которую тянут: углы и кого она выберет, если отпустить сейчас. */
interface SelectionBox extends Box {
  hits: Entity[]
}

/** Ручной приказ грузовикам, который игрок набирает: 'source' — откуда взять; иначе — что и откуда везти; null — ничего. */
export type CarryPick = 'source' | { from: number; resource: Good; amount: number } | null

/** У линии и сбора можно отметить группу рамкой. Остальным приказам нужна одна точка. */
export type FreightPick =
  | { kind: 'salvage'; units: number[] }
  | { kind: 'deliverOre'; mines: number[] }
  | { kind: 'gather'; station: number; picked: number[] }
  | { kind: 'assignLine'; from: number; picked: number[] }
  | { kind: 'supplyTo'; from: number; resource?: Good }
  | { kind: 'airSource'; plane: number }
  | { kind: 'flyTo' | 'shuttle'; plane: number; units: number[]; cargo?: { from: number; resource: Good; amount: number } }
  | { kind: 'embark'; units: number[] }

/** Приказ, для которого ещё нужна точка на карте. У маршрута важен порядок остановок. */
export type Targeting =
  | { type: 'place'; building: BuildingType }
  | { type: 'pave'; tool: PaveTool; from: Point | null }
  | { type: 'route' | 'serve'; buildings: Entity[] }
  | { type: 'carry'; pick: NonNullable<CarryPick> }
  | { type: 'freight'; pick: FreightPick }
  | { type: 'patrol' }
  | { type: 'aim'; silo: Entity }
  | { type: 'deploy'; unit: Entity }

/** Сцена читает видимый мир и отправляет приказы через выбранный при создании канал. */
export interface Scene {
  readonly sim: GameView
  readonly session?: Pick<Replica, 'generation' | 'chat' | 'commands' | 'admin' | 'editor' | 'players' | 'views'>
  issue(command: PlayerCommand): void
  /** Номер игрока, за которого играет этот клиент. */
  player: number
  /** Отклик текущего матча на действия игрока. */
  feedback?: {
    command(player: number, command: PlayerCommand): void
    denied(): void
  }
  /** Уведомления игрока; у витрины их нет. */
  alerts?: Alerts
  camera: Camera
  /** Настройки мира: генератор, размер, отрисовка. */
  settings: MapSettings
  /** Выбранные юниты. Это состояние клиента: симуляция о выделении не знает. */
  selection: Set<Entity>
  /**
   * Группы по цифрам 1–9 и 0: Ctrl+цифра или кнопка «Группа» в сетке команд запоминает выделенных, цифра или кнопка
   * группы над нижней панелью выбирает их. Юнит может быть в нескольких группах. Тоже состояние клиента.
   */
  groups: Map<string, Entity[]>
  /** Рамка выделения, пока игрок тянет её мышью. */
  selectionBox: SelectionBox | null
  targeting: Targeting | null
  /** Здание, по которому открыто окно приказа выбранным грузовикам (правый щелчок); null — окна нет. */
  truckMenu: Entity | null
  /** Показывать ли сетку тайлов. */
  grid: boolean
  /** Границы зон строительства видны и без выбора места, пока зажат Alt. */
  zonesHeld: boolean
  touch: boolean
  touchQueue: boolean
  touchZones: boolean
  touchPing: boolean
  /** То же — пока курсор стоит на кнопке здания в меню стройки, в том числе недоступной. */
  zonesHover: boolean
  /** Пометки редактора рамками: выбранные месторождения, кисть карты. В отличие от рамки выделения, камеру у края не двигают. */
  marks?: Box[]
  /** Призрак месторождения под указателем в редакторе: какое встанет по щелчку; blocked — встать ему там нельзя. */
  depositGhost?: { x: number; y: number; kind: DepositKind; blocked: boolean } | null
  /** Редактор сохранений: левая кнопка — его инструмент, а не выделение и приказы. Нет — обычная игра. */
  edit?: SceneEdit
  /** Погода в этом кадре: её считает симуляция по времени мира, игра обновляет каждый кадр. */
  weather: Weather
}

/** Состояние клиента для мира sim: ничего не выбрано, никаких режимов. */
export function createScene(sim: Sim | Replica, player: number, settings: MapSettings, camera = new Camera()): Scene {
  return {
    sim,
    session: 'receive' in sim ? sim : undefined,
    issue(command) {
      if ('receive' in sim) sim.send(command)
      else sim.send(this.player, command)
    },
    player,
    camera,
    settings,
    selection: new Set(),
    groups: new Map(),
    selectionBox: null,
    targeting: null,
    truckMenu: null,
    grid: false,
    zonesHeld: false,
    touch: false,
    touchQueue: false,
    touchZones: false,
    touchPing: false,
    zonesHover: false,
    weather: weatherAt(sim.options, sim.time.elapsed),
  }
}

/** Один путь отправки для панели, клавиатуры и действий над картой, включая игрока, выбранного в редакторе. */
export function sendCommand(scene: Scene, command: PlayerCommand) {
  scene.feedback?.command(scene.player, command)
  scene.issue(command)
}

/** Новый приказ с выбором цели заменяет весь предыдущий незавершённый приказ. */
export function setTargeting(scene: Scene, targeting: Targeting | null) {
  scene.targeting = targeting
  scene.truckMenu = null
  scene.touchPing = false
}

/** Инструмент редактора на холсте: нажатие, протяжка и отпускание левой кнопки, указатель — каждый кадр. Точки — в тайлах. */
export interface SceneEdit {
  press(point: { x: number; y: number }, phase: 'down' | 'drag' | 'up', shift: boolean): void
  /** Протяжку бросили, ничего не отдав: окно потеряло фокус, вкладка скрылась, протяжку прервал браузер или нажат Esc. */
  cancel(): void
  /** Щелчок правой кнопкой без протяжки. */
  secondary(point: { x: number; y: number }): void
  hover(tile: { x: number; y: number } | null): void
}

/** Инструмент протяжки: покрытие, его снятие, наземная труба, пара колодцев или стена. */
export type PaveTool = PaveKind | DigKind | 'remove' | 'pipe' | 'well' | 'wall' | 'gate'

