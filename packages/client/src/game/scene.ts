import type { Alerts } from './alerts'
import type { Entity } from '@kharos/ecs'
import type { MapSettings } from '@kharos/shared/settings'
import type { BuildingType, DepositKind, DigKind, Good, PaveKind, Sim, Weather } from '@kharos/sim-ts'
import type { Camera } from './camera'

/** Прямоугольник в тайлах, заданный двумя противоположными углами. */
export interface Box {
  fromX: number
  fromY: number
  toX: number
  toY: number
}

/** Рамка выделения, которую тянут: углы и кого она выберет, если отпустить сейчас. */
export interface SelectionBox extends Box {
  hits: Entity[]
}

/** Ручной приказ грузовикам, который игрок набирает: 'source' — откуда взять; иначе — что и откуда везти; null — ничего. */
export type CarryPick = 'source' | { from: number; resource: Good; amount: number } | null

/**
 * Состояние клиента, общее для проходов отрисовки и управления.
 * Сама игра живёт в sim; клиент её только читает, а меняет — командами через sim.send().
 */
export interface Scene {
  /** Симуляция. Заменяется целиком, когда мир начинается заново, — не сохраняй ссылку, читай каждый кадр. */
  sim: Sim
  /** Номер игрока, за которого играет этот клиент. */
  player: number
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
  /** Здание, для которого игрок сейчас выбирает место; null — обычный режим. */
  placing: BuildingType | null
  /** Покрытие, которое игрок сейчас кладёт мышью, или снятие покрытия; null — обычный режим. */
  paving: PaveTool | null
  /** Остановки маршрута, который игрок сейчас набирает щелчками по зданиям для выбранных грузовиков; null — не набирает. */
  routing: Entity[] | null
  /** Здания, которые игрок сейчас отмечает щелчками, чтобы выбранные грузовики их обслуживали; null — не отмечает. */
  serving: Entity[] | null
  /**
   * Ручной приказ выбранным грузовикам: 'source' — игрок выбирает щелчком, откуда взять; иначе — куда отвезти amount
   * груза resource со склада from. null — не выбирает. См. carrying.ts.
   */
  carrying: CarryPick
  /** Здание, по которому открыто окно приказа выбранным грузовикам (правый щелчок); null — окна нет. */
  truckMenu: Entity | null
  /** Игрок выбирает точку патруля выбранным бойцам: щелчок — патруль до неё, Shift+щелчок — ещё точка к патрулю. */
  patrolling: boolean
  /** Шахта, чью готовую боеголовку игрок наводит: щелчок по карте — пуск туда; null — не наводит. */
  aiming: Entity | null
  /** MCV, которому игрок выбирает место: щелчок — он едет туда и разворачивается; null — не выбирает. */
  deploying: Entity | null
  /** Откуда игрок тянет укладку покрытия: тайл, где зажал кнопку; null — ещё не зажал. */
  paveFrom: { x: number; y: number } | null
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

/** Инструмент редактора на холсте: нажатие, протяжка и отпускание левой кнопки, указатель — каждый кадр. Точки — в тайлах. */
export interface SceneEdit {
  press(point: { x: number; y: number }, phase: 'down' | 'drag' | 'up', shift: boolean): void
  /** Протяжку бросили, ничего не отдав: окно потеряло фокус, вкладка скрылась, протяжку прервал браузер или нажат Esc. */
  cancel(): void
  /** Щелчок правой кнопкой без протяжки. */
  secondary(point: { x: number; y: number }): void
  hover(tile: { x: number; y: number } | null): void
}

/** Чем работает игрок на покрытии: кладёт фундамент или дорогу, или снимает своё. */
/** Инструмент протяжки: покрытие, его снятие, наземная труба, пара колодцев или стена. */
export type PaveTool = PaveKind | DigKind | 'remove' | 'pipe' | 'well' | 'wall' | 'gate'

