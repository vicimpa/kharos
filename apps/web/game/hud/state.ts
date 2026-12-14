import type { ControlGroup } from '../input/groups'
import type { CommandInfo } from '@kharos/session/chatCommands'
import type { Alerts } from '../alerts'
import type { Stack } from './format'
import type { BuildingHud, GridState } from './buildings'
import type { TechState } from './research'
import type { BuildingType } from '@kharos/sim/base'
import type { Flight } from '@kharos/sim/components'
import type { Good } from '@kharos/sim/economy'
import type { PlayerCommand } from '@kharos/sim/orders'
import type { DepositKind } from '@kharos/sim/terrain'
import type { Stance, UnitType } from '@kharos/sim/units'
import type { StepTarget } from '../firstSteps'
import type { FreightPick, PaveTool } from '../scene'
import type { freightHud } from './freight'

export type ModeState =
  | { kind: 'placing'; building: BuildingType; allowed: boolean }
  | { kind: 'paving'; tool: PaveTool; cost: number; tiles: number; short: number }
  | { kind: 'routing'; stops: number }
  | { kind: 'serving'; count: number }
  | { kind: 'freight'; action: FreightPick['kind']; count?: number; cargo?: number; piles?: number; decay?: number }
  | { kind: 'carrySource' }
  | { kind: 'carryTarget'; resource: Good; amount: number }
  | { kind: 'deploying'; allowed: boolean }
  | { kind: 'patrolling' | 'aiming' }
  | null

export interface TruckJob {
  kind: 'auto' | 'carry' | 'route' | 'serve' | 'mine' | 'supply' | 'pickup' | 'salvage' | 'mixed'
  targets: ({ building: BuildingType } | { unit: UnitType })[]
  resource: Good | null
  left: number
}

export interface HudState extends BuildingHud {
  freight: ReturnType<typeof freightHud>
  credits: number
  /** Уведомления, от старых к новым: at — когда, по нему строка узнаётся между опросами. */
  alerts: ReturnType<Alerts['current']>
  /** x и y заданы в пикселях экрана, left учитывает туман войны. */
  hover: { kind: DepositKind; left: number | null; visible: boolean; x: number; y: number } | null
  zoneHover?: { type: BuildingType; grid: GridState; stock: Stack[]; capacity: number; x: number; y: number }
  powerAlert?: GridState
  /** Своя труба или колодец под указателем: сколько зданий в его сети и что у неё в запасе. */
  pipeHover: { buildings: number; stock: Stack[]; capacity: number; x: number; y: number } | null
  rewards: string[]
  /** Время суток в мире, «чч:мм», и идёт ли непогода. */
  clock: string
  storm: boolean
  players: {
    player: number
    name: string
    own: boolean
    online: boolean
    safe: boolean
    relation: 'ally' | 'allyAsked' | 'allyOffered' | null
    credits: number
    base: { x: number; y: number } | null
    /** Номер главы союза. У одиночки равен -1. */
    head: number
  }[]
  /** Сколько осталось своей защиты новичка, «м:сс» десятками секунд; пусто — её нет. */
  protection: string
  /** Чат сетевой игры: сообщения и когда пришли (мс, performance.now); null — игра локальная, чата нет. */
  chat: { name: string; own: boolean; text: string; at: number; system: boolean; whisper?: string }[] | null
  /** Команды чата для дополнения и администратор ли игрок; в локальной игре команд нет. */
  commands: readonly CommandInfo[]
  admin: boolean
  editor: boolean
  /** Игрок набирает маршрут или список обслуживания: Enter сейчас завершает его, а не открывает чат. */
  picking: boolean
  /** Доступные операции для выбранных грузовиков у одного здания. */
  truckMenu: {
    building: number
    type: BuildingType | null
    take: (Stack & { air?: number })[]
    unload: Stack[]
    mine: boolean
    supply: boolean
    capacity: number
  } | null
  mode: ModeState
  /** Первые шаги новичка: пройден ли каждый, см. firstSteps.ts. null — в редакторе, там их нет. */
  steps: boolean[] | null
  stepTarget: StepTarget | null
  generation: number
  /** Пришёл ли мир от хоста: до этого наград ноль не потому, что их нет, а потому, что мира ещё нет. */
  loaded: boolean
  /** Игрок проиграл: у него не осталось ни зданий, ни MCV. */
  defeated: boolean
  /** Доход в кредитах в секунду. */
  income: number
  /** К выбранному своему зданию не подъехать его грузовикам, см. Unreachable. */
  unreachable: boolean
  /** Сколько среди выбранных своих грузовиков запертых: им не выехать, см. Hauler.trapped. */
  trapped: number
  /** Выбрано своё главное здание, и идёт подмога: кредитов меньше порога, доход выше обычного, см. RELIEF_BELOW. */
  relief: boolean
  units: { type: UnitType; count: number }[]
  /**
   * Непустые группы игрока по цифрам, по порядку клавиш 1–9 и 0: сколько в группе живых своих, кого больше всех (вид
   * юнита, а без юнитов — здания) и выбрана ли она сейчас целиком. Панель групп рисует ячейки и для пустых цифр.
   */
  groups: ControlGroup[]
  /** Выбрано что-то своё: его можно положить в ячейку панели групп. */
  groupable: boolean
  /**
   * Свои юниты среди выбранных, которых можно отдать союзнику или уничтожить: их номера — для команд gift и scuttle,
   * см. gift.ts и defeat.ts. null — таких нет: выбран не свой юнит, турель на носителе или обречённый.
   */
  gift: number[] | null
  /**
   * Выбранные юниты: сколько вооружённых, средняя прочность. ammo — средняя доля магазина у своих с магазином (null —
   * таких нет), empty — сколько из них расстреляли его, см. supply.ts.
   */
  army: { armed: number; health: number; ammo: number | null; empty: number } | null
  /**
   * Тактика выбранных бойцов: кому слать стойку и патруль; stance — общая стойка или null, если у них разные;
   * patrolling — сколько из них в патруле; picking — игрок выбирает точку патруля.
   */
  recall: number[]
  tender: { units: number[]; bays: { resource: Good; have: number; capacity: number; automatic: number }[]; parked: number; radius: number } | null
  flights: { good: Good; seconds: number; capacity: number; phase: ReturnType<typeof Flight.create>['phase'] }[]
  landing: { flying: number[]; grounded: number[]; approach: number; descending: number; landed: number; rising: number } | null
  tactics: { units: number[]; stance: Stance | null; patrolling: number; picking: boolean } | null
  /** Запас игрока во всех хранилищах; null — хранить негде. */
  stock: { items: Stack[]; capacity: number } | null
  /**
   * Отсеки выбранных своих машин снабжения, вместе: что в каждом и сколько помещается. Отсек — груз, который склад
   * машины принимает; пока это только патроны. radius — на сколько тайлов машина раздаёт.
   */
  supplies: { bays: { resource: Good; have: number; capacity: number }[]; radius: number } | null
  /**
   * Материалы, которых ждёт выбранная стройка или первый заказ выбранного производителя: сколько нужно и сколько
   * уже на месте. waiting — работа стоит, пока их не привезут.
   */
  materials: { items: { resource: Good; have: number; need: number }[]; waiting: boolean } | null
  /** Груз выбранных грузовиков вместе; bound — сколько из них привязано к шахте, busy — сколько заняты работой. */
  cargo: { items: Stack[]; capacity: number; bound: number; busy: number } | null
  /**
   * Груз выбранных строителей вместе, если хоть один что-то везёт или едет за материалом (см. fetching.ts): going —
   * сколько едут за ним, toSite — везут на стройку, toStore — везут остаток в хранилище.
   */
  carry: { items: Stack[]; capacity: number; going: number; toSite: number; toStore: number } | null
  /** При смешанном выделении показывается фильтр первого грузовика. */
  haul: { units: number[]; paused: boolean; routed: number; served: number; filter: Good[]; goods: Good[]; carrying: boolean; job: TruckJob } | null
  tech: TechState
  construction: {
    placing: BuildingType | null
    /** Покрытие, которое сейчас кладут или снимают, и во что обойдётся протянутое мышью. */
    paving: { tool: PaveTool; cost: number; tiles: number; short: number } | null
    /** power — как здание изменит баланс энергии: больше нуля — даст, меньше — попросит; materials — что привезти на стройку. */
    options: { building: BuildingType; cost: number; affordable: boolean; power: number; idle: number; materials: Stack[] }[]
    /** Какие инструменты покрытия, землеройных работ и логистики открыты исследованиями; мост — дорога по болоту, отдельно. */
    tools: ('foundation' | 'road' | 'bridge' | 'peak' | 'cliff' | 'pipe' | 'well')[]
  } | null
  conversion: {
    kind: 'deploy' | 'pack'
    command: PlayerCommand
    possible: boolean
    /** Доля завершённого превращения от 0 до 1. */
    progress: number | null
    /** MCV готов развернуться, но под будущим зданием стоят юниты. */
    blocked: boolean
    /** Игрок выбирает место, где развернуть этот MCV. */
    choosing: boolean
    /** MCV едет к выбранному месту, чтобы там развернуться. */
    traveling: boolean
    cancel: PlayerCommand | null
  } | null
  /** producer получает новый заказ, busiest задаёт очередь для показа и отмены. */
  production: {
    producer: number
    busiest: number
    count: number
    queue: UnitType[]
    /** Готовность первого заказа, от 0 до 1. */
    progress: number
    /** Готовый заказ остаётся в очереди действующего здания, пока рядом нет места для выпуска. */
    exitBlocked: boolean
    full: boolean
    /** Здание, а не MCV: ему можно поставить точку сбора. rally — она, если поставлена. */
    building: boolean
    rally: boolean
    /** missing — каких зданий не хватает для заказа; capped — не влезает в лимит армии. */
    options: { index: number; unit: UnitType; cost: number; affordable: boolean; materials: Stack[]; missing: BuildingType[]; capped: boolean }[]
    /** Лимит армии: сколько занято юнитами и заказами и сколько всего; null — лимита нет. */
    army: { used: number; limit: number } | null
  } | null
}
