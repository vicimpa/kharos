import type { Entity } from '@kharos/engine/ecs'
import { BUILDINGS, buildingSpec, isReady, isStore, levelFactor, levelOf } from '../base/buildings'
import { AutoSale, Batch, Building, Hauler, Inventory, Off, Owner, Trade, Transfer } from '../components'
import { addCredits, pay, reward } from './credits'
import { powerSupply } from './income'
import { SALE_EPSILON, amountOf, deliveredTo, roomFor, take } from './inventory'
import { unloadCargo } from '../logistics/drops'
import { availableIn, flowsOf, type Flows } from '../logistics/flows'
import { RESOURCE_SPECS, WARES, type Amounts, type Good, type Resource, type Ware } from './resources'
import { TICKS_PER_SECOND, type GameView, type Sim } from '../state'
import { hasResearch, type Topic } from './topics'
import { gridOf, networkOf, zonesOf, type Zone } from './zones'

export { deliveredTo } from './inventory'

/** Сколько секунд проходит от погрузки последнего груза до денег: столько летит корабль. */
export const SELL_SECONDS = 20
/**
 * Во сколько раз закупка с орбиты дороже продажи. Это клапан на случай, когда рядом нет нужного месторождения:
 * лишнее продаётся по цене, недостающее покупается втридорога — тупика нет, но своя добыча всегда выгоднее.
 */
export const BUY_MARKUP = 3
/** Сколько секунд летит корабль с закупкой: столько же, сколько с продажей. */
export const BUY_SECONDS = SELL_SECONDS

/** Сколько тиков летит корабль этого космопорта: с уровнем рейс короче во столько же раз, во сколько больше трюм. */
export const flightTicks = (sim: GameView, port: Entity, seconds: number) => Math.round(seconds / levelFactor(levelOf(sim.world, port)) / sim.time.step)

/** Продаётся ли ресурс с орбиты: уран — нет, его только добывают (ResourceSpec.mined). */
export const isOrbital = (resource: Resource) => !RESOURCE_SPECS[resource].mined

/** Какую тему игроку надо изучить, чтобы купить ресурс с орбиты; undefined — ничего не надо. */
export function buyResearch(sim: GameView, player: number, resource: Resource): Topic | undefined {
  const topic = RESOURCE_SPECS[resource].research
  return hasResearch(sim, player, topic) ? undefined : topic
}

/** Сколько стоит купить единицу ресурса с орбиты. */
export const buyPrice = (resource: Resource) => RESOURCE_SPECS[resource].price * BUY_MARKUP

/** Что лежит в хранилищах зоны и сколько в них помещается всего. */
export function stockOfZone(sim: GameView, zone: Zone) {
  const items: Amounts = {}
  let capacity = 0
  for (const entity of zone.buildings) {
    const inventory = sim.world.get(entity, Inventory)
    if (!inventory || !isStore(sim, entity)) continue
    for (const resource of WARES) {
      const amount = amountOf(inventory, resource)
      if (amount > 0) items[resource] = (items[resource] ?? 0) + amount
    }
    capacity += inventory.capacity
  }
  return { items, capacity }
}

/** Запас игрока по всем его зонам. */
export function stockOf(sim: GameView, player: number) {
  const items: Amounts = {}
  let capacity = 0
  for (const zone of zonesOf(sim, player)) {
    const stock = stockOfZone(sim, zone)
    for (const [resource, amount] of Object.entries(stock.items) as [Ware, number][]) items[resource] = (items[resource] ?? 0) + amount
    capacity += stock.capacity
  }
  return { items, capacity }
}

/** Запас для новой заявки: вычитается только та часть старых заявок, которую ещё нужно забрать со склада. */
export function saleStockOf(sim: GameView, player: number, stock = stockOf(sim, player).items): Amounts {
  const { world } = sim
  const available = { ...stock }
  const claims = new Map<number, { resource: Resource; amount: number }>()
  for (const [port, order, owner] of world.query(Trade, Owner)) {
    if (owner.player !== player || order.buy || order.total) continue
    claims.set(port, { resource: order.resource, amount: order.wanted - deliveredTo(sim, port) })
  }
  if (!claims.size) return available

  function onTheWay(port: number, resource: Good, amount: number) {
    const claim = claims.get(port)
    if (claim?.resource === resource) claim.amount -= amount
  }
  // Партии и груз в кузове уже списаны со склада. Обещанный, но ещё не погруженный груз остаётся в заявке.
  for (const [, batch] of world.query(Batch)) {
    // Команды идут в начале тика, до разгрузки партии с этим же номером тика.
    if (batch.arrive >= sim.time.tick) onTheWay(batch.to, batch.resource, batch.amount)
  }
  for (const [, hauler, cargo] of world.query(Hauler, Inventory)) {
    const order = hauler.order
    if (order) onTheWay(order.to, order.resource, Math.min(order.left, amountOf(cargo, order.resource)))
    else onTheWay(hauler.to, hauler.resource, amountOf(cargo, hauler.resource))
  }
  for (const { resource, amount } of claims.values()) {
    available[resource] = Math.max(0, (available[resource] ?? 0) - Math.max(0, amount))
  }
  return available
}

/** Свой готовый космопорт игрока. */
function isPort(sim: GameView, player: number, port: Entity) {
  const type = sim.world.get(port, Building)?.type
  return type !== undefined && !!buildingSpec(type).trades && isReady(sim, player, port)
}

/**
 * Может ли игрок продавать и покупать через это здание: это его готовый космопорт, и он не занят — ни прошлым
 * рейсом, ни кораблём с подарком союзнику (см. ferry.ts): корабль у космопорта один.
 */
export const canSell = (sim: GameView, player: number, port: Entity) => isPort(sim, player, port) && !sim.world.has(port, Off) && !sim.world.has(port, Trade) && !sim.world.has(port, Transfer)

/**
 * Закупка с орбиты: amount единиц ресурса за buyPrice каждая, кредиты списываются сразу. Корабль прилетает через
 * BUY_SECONDS и выгружает груз в склад космопорта; оттуда свободные грузовики развозят его по хранилищам.
 * Покупается целое число единиц и не больше, чем помещается в склад и хватает кредитов. Пока корабль в пути,
 * космопорт занят.
 */
export function buy(sim: Sim, player: number, port: Entity, resource: Resource, amount: number) {
  if (!Object.hasOwn(RESOURCE_SPECS, resource) || !isOrbital(resource) || buyResearch(sim, player, resource)) return false
  if (!Number.isFinite(amount) || amount < 1 || !canSell(sim, player, port)) return false
  const hold = sim.world.get(port, Inventory)
  const wanted = Math.min(Math.floor(amount), Math.floor(hold ? roomFor(hold, resource) : 0))
  if (wanted < 1 || !pay(sim, player, wanted * buyPrice(resource))) return false
  const ticks = flightTicks(sim, port, BUY_SECONDS)
  sim.world.add(port, Trade({ resource, wanted, left: ticks, total: ticks, buy: true }))
  return true
}

/**
 * Разобранный космопорт: оплаченная закупка, чей корабль не прилетел, возвращает уплаченное. Груз продажи лежит
 * на складе космопорта до прилёта и падает на землю вместе со складом, так что его возвращать не нужно.
 */
export function refundPurchase(sim: Sim, player: number, port: Entity) {
  const order = sim.world.get(port, Trade)
  if (!order?.buy) return
  addCredits(sim, player, order.wanted * buyPrice(order.resource))
  sim.world.remove(port, Trade)
}

/** Трюм должен вместить всю заявку. Уже погруженный товар занимает место, но остаётся в продаже. */
export function saleLimit(sim: GameView, port: Entity, resource: Resource, stock: Amounts) {
  const hold = sim.world.get(port, Inventory)
  if (!hold || !networkOf(sim, port)) return 0
  const room = amountOf(hold, resource) + roomFor(hold, resource)
  return Math.floor(Math.min(stock[resource] ?? 0, room))
}

/**
 * Заявка на продажу до amount единиц ресурса. Товар остаётся в хранилищах, пока его не привезут: космопорт
 * заказывает его, и из своей сети он идёт по трубам (см. pipes.ts), а из других сетей его везут свободные
 * грузовики (см. logistics/dispatch.ts). Для заявки доступен свободный запас всех зон игрока. Когда привезено всё,
 * порт вызывает челнок. После окончания рейса игрок получает кредиты по цене ресурса. Продаётся целое число единиц и не больше,
 * чем помещается в трюм космопорта. Пока заявка не закрыта, новую космопорт не берёт.
 */
export function sell(sim: Sim, player: number, port: Entity, resource: Resource, amount: number) {
  if (!Object.hasOwn(RESOURCE_SPECS, resource)) return false
  if (!Number.isFinite(amount) || amount < 1 || !canSell(sim, player, port)) return false
  const free = saleStockOf(sim, player)[resource] ?? 0
  return openSale(sim, port, resource, Math.min(amount, free))
}

function openSale(sim: Sim, port: Entity, resource: Resource, amount: number) {
  const wanted = saleLimit(sim, port, resource, { [resource]: amount })
  if (wanted < 1) return false
  sim.world.add(port, Trade({ resource, wanted }))
  return true
}

/**
 * Закрывает заявку раньше срока. Челнок заберёт то, что уже привезли. Если груза нет, заявка
 * просто снимается. Улетевший корабль не вернуть.
 */
export function closeSale(sim: Sim, player: number, port: Entity) {
  const { world } = sim
  const order = world.get(port, Trade)
  if (!order || order.total > 0 || order.buy || !isPort(sim, player, port)) return false
  const delivered = deliveredTo(sim, port)
  if (delivered < SALE_EPSILON) world.remove(port, Trade)
  else order.wanted = delivered
  return true
}

export type ExchangeLack = 'exchangeResearch' | 'missingExchange' | 'exchangeOff' | 'exchangePower'

/** В энергосеть входят только свои готовые здания. Одной работающей биржи хватает на все её порты. */
export function exchangeLack(sim: GameView, port: Entity): ExchangeLack | null {
  const owner = sim.world.get(port, Owner)
  if (owner && !hasResearch(sim, owner.player, BUILDINGS.exchange.research)) return 'exchangeResearch'
  let lack: ExchangeLack = 'missingExchange'
  for (const entity of gridOf(sim, port)?.buildings ?? []) {
    if (!buildingSpec(sim.world.get(entity, Building)!.type).exchange) continue
    if (!sim.world.has(entity, Off)) return (powerSupply(sim).get(entity) ?? 0) > 0 ? null : 'exchangePower'
    lack = 'exchangeOff'
  }
  return lack
}

export function setAutoSale(sim: Sim, player: number, port: Entity, rule: ReturnType<typeof AutoSale.create> | null) {
  if (!isPort(sim, player, port)) return false
  if (!rule) {
    sim.world.remove(port, AutoSale)
    return true
  }
  if (!Object.hasOwn(RESOURCE_SPECS, rule.resource) || !Number.isSafeInteger(rule.keep) || rule.keep < 0) return false
  if (exchangeLack(sim, port)) return false
  sim.world.set(port, AutoSale, rule)
  return true
}

/** После распределения рейсов вычитаем обещанный груз и незакрытую часть других продаж ровно один раз. */
function freeForSale(sim: Sim, player: number, resource: Resource, flows: Flows) {
  let free = 0
  for (const zone of zonesOf(sim, player)) {
    for (const store of zone.buildings) {
      if (isStore(sim, store)) free += availableIn(sim, flows, store, resource, true)
    }
  }
  for (const [port, order, owner] of sim.world.query(Trade, Owner)) {
    if (owner.player !== player || order.resource !== resource || order.buy || order.total) continue
    const assigned = flows.incoming.get(port)?.[resource] ?? 0
    free -= Math.max(0, order.wanted - deliveredTo(sim, port) - assigned)
  }
  return free
}

/** Проверяем порты одного игрока раз в секунду. Его отсутствие не прерывает начатый рейс. */
function sellSurplus(sim: Sim) {
  if (!sim.world.count(AutoSale)) return
  const due: { port: Entity; player: number; resource: Resource; keep: number }[] = []
  for (const [port, rule, owner] of sim.world.query(AutoSale, Owner)) {
    if (sim.time.tick % TICKS_PER_SECOND !== owner.player % TICKS_PER_SECOND) continue
    if (sim.online && !sim.online.has(owner.player)) continue
    if (!canSell(sim, owner.player, port) || exchangeLack(sim, port)) continue
    due.push({ port, player: owner.player, resource: rule.resource, keep: rule.keep })
  }
  if (!due.length) return
  // Внутри query новый Trade появился бы только после обхода. Следующий порт должен видеть его сразу.
  const flows = flowsOf(sim)
  for (const { port, player, resource, keep } of due) {
    const excess = freeForSale(sim, player, resource, flows) - keep
    if (excess >= 1) openSale(sim, port, resource, excess)
  }
}

/** Раз в тик порт вызывает челнок к готовому грузу и завершает рейсы с истёкшим сроком. */
export function trade(sim: Sim) {
  const { world } = sim
  const done: { port: Entity; player: number }[] = []
  for (const [entity, order, owner] of world.query(Trade, Owner)) {
    if (order.total > 0) {
      if (--order.left <= 0) done.push({ port: entity, player: owner.player })
    } else if (!world.has(entity, Off) && deliveredTo(sim, entity) >= order.wanted - SALE_EPSILON) {
      order.left = order.total = flightTicks(sim, entity, SELL_SECONDS)
    }
  }
  // Корабль улетает с товаром заявки; остальное в складе космопорта остаётся. Закупка — наоборот, выгружается.
  for (const { port, player } of done) {
    const order = world.get(port, Trade)!
    const hold = world.get(port, Inventory)
    if (order.buy) {
      unloadCargo(sim, port, { [order.resource]: order.wanted })
      world.remove(port, Trade)
      continue
    }
    const sold = hold ? take(hold, order.resource, order.wanted) : 0
    world.remove(port, Trade)
    addCredits(sim, player, Math.round(sold * RESOURCE_SPECS[order.resource].price))
    if (sold > 0) reward(sim, player, 'sale')
  }
  sellSurplus(sim)
}
