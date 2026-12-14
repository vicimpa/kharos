import { serviceFlights } from './units/flight'
import { updateLandings } from './units/landing'
import type { RowExecution, RowPlan, System } from '@kharos/engine/ecs'
import { updateLandMemory } from './vision/landMemory'
import { fight, recover, type CombatPhase } from './combat/fight'
import { assemble } from './economy/assembly'
import { research, triggers } from './economy/research'
import { scan } from './vision/radar'
import { gates } from './base/gates'
import { renewDeposits } from './terrain/renewal'
import type { TracePhase } from './terrain/traces'
import { construct } from './base/construction'
import { chargeShields } from './combat/shields'
import { convert, deployOrders } from './base/conversion'
import { airlifts } from './logistics/airlift'
import { haul } from './logistics/hauling'
import type { HaulPhase } from './logistics/haulers'
import { fetchMaterials } from './logistics/fetching'
import { pipeFlow, type PipePhase } from './logistics/pipes'
import { indexRequests, type RequestIndex } from './logistics/requests'
import { allZones } from './economy/zones'
import { markBusy } from './economy/busy'
import { closeBooks, earn, openBooks, storeEnergy } from './economy/income'
import { burnFuel } from './economy/reactors'
import { launchMissiles } from './combat/silos'
import { ferry } from './economy/ferry'
import { trade } from './economy/trade'
import { moveUnits, planPaths, type MeasureMovement } from './units/movement'
import { produceUnits } from './economy/production'
import { refine } from './economy/refining'
import { followCarriers, restTurrets } from './combat/turrets'
import { updateBuildMemory } from './vision/buildMemory'
import { updatePaveMemory } from './vision/paveMemory'
import { followOrders } from './orders/follow'
import { patrol } from './units/tactics'
import { supply } from './combat/supply'
import { withUnitSpace } from './units/space'
import type { Sim } from './state'

/** Система тика под своим именем: по имени её находят и подменяют, см. SimHooks. */
export type SimSystem = [name: string, system: System]

/** Как встроиться в симуляцию снаружи, не меняя её: можно подставить другой список систем тика. */
export interface SimHooks {
  /** Способ исполнения независимых строк. По умолчанию работаем прямо в обходе мира. */
  rows?: RowExecution
  /** Этапы движения. Для contacts отметка ставится после каждого прохода, итог тика приходит с routes. */
  movementPhase?: MeasureMovement
  /** Конец каждого этапа боя. */
  combatPhase?: (phase: CombatPhase) => void
  /** Заявки и отправка по трубам измеряются отдельно для каждого владельца сетей. */
  pipePhase?: (phase: PipePhase) => void
  /** Конец этапа перевозок. У поиска подъезда несколько проходов за тик. */
  haulPhase?: (phase: HaulPhase) => void
  /** Колея измеряется каждый тик, очистка следов только в тики проверки срока жизни. */
  tracePhase?: (phase: TracePhase) => void
  /** Получает системы тика по порядку и возвращает те, что пойдут в тик: часть можно заменить своими. */
  systems?: (systems: readonly SimSystem[]) => readonly SimSystem[]
}

/** Порядок выполнения систем общий для локальной игры, сервера и повторов. */
export function tickSystems(sim: Sim, commands: System, hooks: SimHooks, plan?: RowPlan): System[] {
  // Трубы и грузовики видят один и тот же состав заказчиков. Запасы и резервы они читают в свою очередь.
  let freightIndex: RequestIndex | undefined
  let indexedTick = -1
  const freightRequests = () => {
    if (!freightIndex || indexedTick !== sim.time.tick) {
      freightIndex = indexRequests(sim, allZones(sim).keys())
      indexedTick = sim.time.tick
    }
    return freightIndex
  }

  // Порядок систем — порядок событий внутри тика. Системы ниже читают результаты предыдущих в этом же тике.
  const systems: SimSystem[] = [
    ['commands', commands],
    // До превращений: доехавший MCV начинает разворачиваться в этот же тик.
    ['deployOrders', () => deployOrders(sim)],
    ['convert', () => convert(sim)],
    // До энергии зон: реакторы берут стержни, и горящий уже даёт энергию в этот тик.
    ['burnFuel', () => burnFuel(sim)],
    // До энергии зон: кто из потребителей занят делом, тот просит её всю, см. busy.ts.
    ['markBusy', () => markBusy(sim)],
    // До всех потребителей энергии: накопители решают, сколько отдают зоне в этот тик.
    ['storeEnergy', () => storeEnergy(sim)],
    // Хозяйства зон дальше в тике считаются раз, см. openBooks.
    ['openBooks', () => openBooks(sim)],
    ['produceUnits', (_, time) => produceUnits(sim, time)],
    // После производства и до движения: переработка превращает привезённую руду в готовое, грузовики развезут его.
    ['refine', (_, time) => refine(sim, time)],
    // Цеха собирают изделия из привезённого сырья.
    ['assemble', (_, time) => assemble(sim, time)],
    ['research', (_, time) => research(sim, time)],
    ['triggers', (_, time) => triggers(sim, time)],
    ['scan', (_, time) => scan(sim, time)],
    // До движения: закрывшиеся ворота уже не пропустят.
    ['gates', (_, time) => gates(sim, time)],
    // Аварийный возврат перехватывает путь до движения и остальных приказов юнита.
    ['serviceFlights', () => serviceFlights(sim)],
    // До движения: едущие к цели напрямую получают пути, сколько успеет поиск за тик.
    ['planPaths', () => withUnitSpace(sim, () => planPaths(sim))],
    ['moveUnits', (_, time) => moveUnits(sim, time, hooks.movementPhase)],
    ['landings', () => updateLandings(sim)],
    // Турели встают на носители, уже сдвинувшиеся за этот тик.
    ['followCarriers', () => followCarriers(sim, plan)],
    // После движения: работающий строитель поворачивается к стройке, и поворот сглаживается, как у идущих.
    ['construct', () => construct(sim)],
    // До грузовиков: что идёт по трубам, грузовики уже не везут.
    ['pipeFlow', () => pipeFlow(sim, freightRequests, hooks.pipePhase)],
    ['haul', () => withUnitSpace(sim, () => haul(sim, freightRequests, hooks.haulPhase))],
    // После грузовиков: лучи уже забыли прошлый тик, и что везут грузовики, строители не повезут.
    ['airlifts', () => airlifts(sim)],
    ['fetchMaterials', () => fetchMaterials(sim)],
    ['trade', () => trade(sim)],
    // Тут же: корабли с подарками союзникам летят по тем же правилам, что рейсы космопорта.
    ['ferry', () => ferry(sim)],
    // До боя: взрыв долетевшей ракеты бьёт в этот же бой.
    ['launchMissiles', () => launchMissiles(sim)],
    // После движения и работ: стреляющий юнит поворачивается к цели, и погибшие в этот тик уже ничего не делают.
    ['fight', () => fight(sim, hooks.combatPhase)],
    // После боя: вставшие без цели продолжают патруль или возвращаются на место.
    ['patrol', () => patrol(sim)],
    // После боя: потратившие магазин пополняют его в своей сети, пустые идут за боеприпасами.
    ['supply', () => supply(sim)],
    // После всех дел тика: освободившиеся берут следующий приказ из очереди.
    ['followOrders', () => followOrders(sim)],
    // После работ и боя: кому не досталось ни того, ни другого, — те турели разворачиваются по корпусу.
    ['restTurrets', () => restTurrets(sim)],
    ['recover', () => recover(sim)],
    ['chargeShields', () => chargeShields(sim)],
    ['earn', () => earn(sim)],
    ['traces', () => sim.traces.update()],
    ['vision', () => sim.vision.update()],
    // После обзора: игроки узнают правки карты, которые теперь видят.
    ['updateLandMemory', () => updateLandMemory(sim)],
    // Тоже после обзора: новые месторождения находят, ушедшие забывают те, кто видит их место.
    ['renewDeposits', () => renewDeposits(sim)],
    ['updatePaveMemory', () => updatePaveMemory(sim)],
    ['updateBuildMemory', () => updateBuildMemory(sim)],
    ['closeBooks', () => closeBooks(sim)],
  ]
  return (hooks.systems?.(systems) ?? systems).map(([, system]) => system)
}
