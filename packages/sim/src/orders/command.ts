import type { BuildingType } from '../base/buildingTypes'
import type { DigKind } from '../terrain/earthworks'
import type { PaveKind } from '../terrain/paving'
import type { Amounts, Good, Resource } from '../economy/resources'
import type { Stance } from '../units/tactics'
import type { Topic } from '../economy/topics'
import type { UnitType } from '../units/unitTypes'

/**
 * Команда — единственный способ игрока повлиять на мир. Клиент не правит сущности сам, а посылает команду;
 * симуляция проверяет её и выполняет в начале следующего тика. Поэтому одна и та же симуляция работает
 * и внутри клиента, и на сервере, которому команды приходят по сети.
 *
 * Команды — простые данные, пригодные для JSON. Чтобы добавить команду, добавь её поля в session/src/host/command.ts и обработчик в orders/apply.ts.
 */
export type PlayerCommand = (
  /** Собрать доступный груз в районе указанного тайла. */
  | { type: 'salvage'; units: number[]; x: number; y: number }
  /** Досрочное обслуживание с продолжением текущего задания. */
  | { type: 'recall'; units: number[] }
  /** Автоматический подвоз к выбранному отсеку мобильной мастерской. */
  | { type: 'autoSupply'; units: number[]; resource: Good; on: boolean }
  /** Посадка на ближайшем свободном месте или взлёт. */
  | { type: 'land'; units: number[]; landed: boolean }
  /** Разовый рейс или переправа. Груз со склада берётся только в первый рейс. */
  | { type: 'airlift'; plane: number; units: number[]; x: number; y: number; repeat?: boolean; from?: number; resource?: Good; amount?: number }
  | { type: 'embark'; plane: number; units: number[] }
  | { type: 'stopAirlift'; plane: number }
  /**
   * Приказ точкой (x, y) в тайлах, можно дробной: что своим юнитам с ней делать — атаковать, копать, возить, строить,
   * чинить или просто идти, — решает симуляция, см. resolveOrder. Точка в тумане — всегда движение.
   */
  | { type: 'order'; units: number[]; x: number; y: number }
  /** Отправить своих юнитов к тайлу (x, y). */
  | { type: 'move'; units: number[]; x: number; y: number }
  /** Остановить своих юнитов и забыть текущую работу и очередь приказов. */
  | { type: 'stop'; units: number[] }
  /** Точка сбора своего производящего здания: готовые юниты едут к тайлу (x, y). */
  | { type: 'rally'; building: number; x: number; y: number }
  /**
   * Развернуть свой MCV в главное здание: с x, y — доехать до места с этим левым верхним тайлом основания
   * и развернуться там, без них — на месте.
   */
  | { type: 'deploy'; unit: number; x?: number; y?: number }
  | { type: 'cancelDeploy'; unit: number }
  /** Свернуть своё главное здание обратно в MCV. */
  | { type: 'pack'; building: number }
  /** Заказать юнит у своего MCV или главного здания. */
  | { type: 'produce'; producer: number; unit: UnitType }
  /** Отменить последний заказ в очереди производителя. */
  | { type: 'cancelProduction'; producer: number }
  /** Заложить здание левым верхним углом основания в тайл (x, y) и послать строить своих строителей. */
  | { type: 'build'; building: BuildingType; x: number; y: number; builders: number[] }
  /** Привязать свои грузовики к своей шахте: они будут возить добытое из неё в хранилища, а не работать на заявки зон. */
  | { type: 'haul'; units: number[]; mine: number }
  /** Обеспечить своё здание, стройку или машину до выполнения текущих заявок. */
  | { type: 'supply'; units: number[]; target: number }
  /** Заявка на продажу до amount единиц ресурса: грузовики свезут его в космопорт из хранилищ его зоны, потом придут кредиты. */
  | { type: 'sell'; port: number; resource: Resource; amount: number }
  /** Автопродажа избытка по всем хранилищам. Отключение не отменяет текущий рейс. */
  | { type: 'autoSale'; port: number; resource: Resource; keep: number }
  | { type: 'stopAutoSale'; port: number }
  /** Закупить amount единиц ресурса с орбиты через свой космопорт: кредиты сразу, груз — через полёт корабля. */
  | { type: 'buy'; port: number; resource: Resource; amount: number }
  /** Закрыть заявку раньше срока: корабль улетает с тем, что привезли; если ничего — заявка снимается. */
  | { type: 'closeSale'; port: number }
  /**
   * Подарок союзнику через свой космопорт: деньги и груз из хранилищ летят к его главному зданию, см. ferry.ts.
   * Всё отдаётся сразу, а выгрузится через полёт корабля. Юнитов так не передают — их отдают сразу, см. gift.
   */
  | { type: 'ferry'; port: number; to: number; credits: number; goods: Amounts }
  /**
   * Отдать своих юнитов союзнику: они переходят под его управление там же, где стоят, и бросают прежнюю работу,
   * см. gift.ts. Груз в кузове остаётся с ними.
   */
  | { type: 'gift'; units: number[]; to: number }
  /**
   * Уничтожить своих юнитов: они взрываются на месте обычной гибелью — с остовом и грузом, упавшим на землю, —
   * никому не вредя; цена не возвращается, место в лимите освобождается. См. scuttle в defeat.ts.
   */
  | { type: 'scuttle'; units: number[] }
  /** Включить или выключить своё здание — потребителя энергии: выключенное не берёт энергию и не работает. */
  | { type: 'work'; building: number; on: boolean }
  /** Сигнал союзникам: метка в точке карты, в тайлах. См. pings.ts. */
  | { type: 'ping'; x: number; y: number }
  /** Отменить свою стройку и вернуть кредиты; для здания под разбор — отменить разбор. */
  | { type: 'cancelBuild'; site: number }
  /** Назначить своё готовое здание под разбор и послать к нему своих строителей. Отменяется через cancelBuild. */
  | { type: 'demolish'; building: number; builders: number[] }
  /** Заказать следующий уровень своего готового здания и послать к нему своих строителей: цена списывается сразу. */
  | { type: 'upgrade'; building: number; builders: number[] }
  /** Отменить улучшение своего здания: цена возвращается. */
  | { type: 'cancelUpgrade'; building: number }
  /**
   * Поставить тему в план исследований вместе с неоткрытыми предшественниками: в конец плана, front — в начало.
   * Платят лаборатории по ходу работы.
   */
  | { type: 'research'; topic: Topic; front?: boolean }
  /** Убрать тему из плана исследований вместе с темами плана, которым она нужна. */
  | { type: 'dequeue'; topic: Topic }
  /** Очистить план исследований: начатые темы помнят прогресс. */
  | { type: 'cancelResearch' }
  /** Начать сборку боеголовки в своей пустой ракетной шахте: цена списывается сразу. */
  | { type: 'warhead'; silo: number }
  /** Бросить сборку боеголовки: цена возвращается. */
  | { type: 'cancelWarhead'; silo: number }
  /** Пустить готовую боеголовку своей шахты в тайл (x, y): ракета стартует через срок пуска. См. silos.ts. */
  | { type: 'launch'; silo: number; x: number; y: number }
  /** Отменить пуск, пока ракета не стартовала. */
  | { type: 'abortLaunch'; silo: number }
  /** Дать своим грузовикам маршрут: свои здания-остановки по кругу. Меньше двух остановок — снять маршрут. */
  | { type: 'route'; units: number[]; stops: number[] }
  /** Закрепить грузовики за зданиями и машинами. Пустой список снимает назначение. */
  | { type: 'serve'; units: number[]; buildings: number[] }
  /** Какие грузы возить своим грузовикам; пусто — любые. */
  | { type: 'filter'; units: number[]; goods: Good[] }
  /** Перевезти amount груза resource из from в to; from = -1 — то, что уже в кузове. См. carrying.ts. */
  | { type: 'carry'; units: number[]; from: number; to: number; resource: Good; amount: number }
  /** Резерв своих хранилищ: столько груза они не выдают никому, кроме продажи; ноль — снять. */
  | { type: 'reserve'; buildings: number[]; amount: number }
  /** Адрес сбора группы шахт. Значение NONE снимает назначение. */
  | { type: 'collect'; mines: number[]; station: number }
  /** Поставка между станциями. Без фильтра отправляется вся руда. */
  | { type: 'linkSupply'; from: number; to: number; resource?: Good; keep?: number; target?: number; trucks?: number[] }
  /** Заказ своих станций запроса: сколько груза resource держать; ноль — не заказывать. */
  | { type: 'want'; buildings: number[]; resource: Good; amount: number }
  /** Сдаться: проиграть сразу — все свои юниты и здания исчезают. */
  | { type: 'surrender' }
  /** Стойка своих вооружённых юнитов: как они воюют без приказа. */
  | { type: 'stance'; units: number[]; stance: Stance }
  /** Послать своих вооружённых юнитов в патруль: по кругу от их места через точки (x и y подряд) и обратно. */
  | { type: 'patrol'; units: number[]; points: number[]; append?: boolean }
  /** Заложить покрытие в тайлы (x и y подряд) и послать к нему своих строителей. Дорога по болоту — мост. */
  | { type: 'pave'; kind: PaveKind; tiles: number[]; builders: number[] }
  /** Протянуть наземную трубу по тайлам (x и y подряд, по порядку) и послать к ней своих строителей. */
  | { type: 'pipes'; tiles: number[]; builders: number[] }
  /** Протянуть стену или ворота по тайлам и отправить к ним выбранных строителей. */
  | { type: 'walls'; tiles: number[]; builders: number[]; gate?: boolean }
  /** Заложить колодец (x, y) или пару — концы подземной трубы (x, y первого и второго) — и послать к ним своих строителей. */
  | { type: 'wells'; tiles: number[]; builders: number[] }
  /** Снять своё покрытие с тайлов (x и y подряд) своими строителями: недостроенное — сразу с возвратом, готовое разберут. */
  | { type: 'unpave'; tiles: number[]; builders: number[] }
  /** Срыть горы (peak) или сгладить обрывы (cliff) в рамке тайлов (x и y подряд) своими строителями, см. earthworks.ts. */
  | { type: 'dig'; kind: DigKind; tiles: number[]; builders: number[] }
) & {
  /** С Shift: приказ встаёт юнитам в конец очереди, а не заменяет нынешнее дело. См. orders/follow.ts. */
  queue?: boolean
}

/**
 * Цель по номеру выбирает симуляция из приказа точкой. Эти приказы также сохраняются
 * в очередях юнитов и доступны администратору в редакторе.
 */
type TargetCommand = (
  /** Послать своих строителей на свою стройку. */
  | { type: 'assist'; units: number[]; site: number }
  /** Грузовики вывозят дроп, где бы он ни лежал, пока он не опустеет. */
  | { type: 'pickup'; units: number[]; drop: number }
  /** Послать своих вооружённых юнитов атаковать чужой юнит или здание: они гонятся за целью, пока она жива. */
  | { type: 'attack'; units: number[]; target: number; visibleOnly?: boolean }
) & { queue?: boolean }

export type Command = PlayerCommand | TargetCommand

const queueableTypes = ['move', 'attack', 'assist', 'build', 'haul', 'pickup', 'supply'] as const satisfies readonly Command['type'][]
type QueueableCommand = Extract<Command, { type: (typeof queueableTypes)[number] }>
const queueable = new Set<Command['type']>(queueableTypes)

export const canQueue = (command: Command): command is QueueableCommand => queueable.has(command.type)

/** Стройка оплачивается сразу. В очереди строителя сохраняется помощь на уже созданной площадке. */
export type QueuedOrder = Exclude<QueueableCommand, { type: 'build' }>
