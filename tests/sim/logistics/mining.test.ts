import { DEFAULT_CONFIG } from '@kharos/engine/terrain'
import { expect, test } from 'bun:test'
import type { Entity } from '@kharos/engine/ecs'
import { type Sim, createSim } from '@kharos/sim'
import { BUILDINGS, type BuildingType, canBuild, canPlace, placeBuilding } from '@kharos/sim/base'
import { Beam, Deposit, Hauler, Inventory, Orders, Owner, Position, Site, Trade } from '@kharos/sim/components'
import {
  type Good, REFINE_RATE, REFINE_RATIO, RELIEF_BELOW, RESOURCE_SPECS, REWARDS, SELL_SECONDS, addCredits,
  amountOf, canSell, creditsOf, deliveredTo, gapBetween, rewardsOf, stockOf, zonesOf,
} from '@kharos/sim/economy'
import { TRUCK_CAPACITY, flowsOf, requestsOf } from '@kharos/sim/logistics'
import {
  DEPOSIT_CELL, DEPOSIT_KINDS, type DepositSpot, addDeposit, depositAt, depositIn, depositNear, reserveLeft,
} from '@kharos/sim/terrain'
import { isWalkable, spawnUnit } from '@kharos/sim/units'
import { throughJson } from '../../fixtures/throughJson'
import { testHost, join } from '../../fixtures/match'
import { TICK, seconds, until } from '../../fixtures/time'

const options = { generator: DEFAULT_CONFIG, size: 1024, rules: { techTree: false } }

test('диспетчер оставляет руду местному грузовику и в том же тике бронирует остаток для дальнего', () => {
  for (const mode of ['local', 'filtered', 'split', 'assigned']) {
    const sim = createSim({ ...options, generator: { ...DEFAULT_CONFIG, blank: true } })
    try {
      const { world } = sim
      addDeposit(sim, { kind: 'metal', x: 200, y: 0, reserve: DEPOSIT_KINDS.metal.max })
      const mine = placeBuilding(world, 'mine', 200, 0, 1)
      const smelter = placeBuilding(world, 'smelter', 208, 0, 1)
      world.get(mine, Inventory)!.items.metalOre = 5
      const far = spawnUnit(sim, 'truck', 1, -200, 0)
      const near = spawnUnit(sim, 'truck', 1, 200, 6)
      if (mode === 'filtered') world.get(near, Hauler)!.filter = ['metal']
      if (mode === 'split') world.get(near, Inventory)!.capacity = 2
      if (mode === 'assigned') world.get(far, Hauler)!.serve = [smelter]
      sim.advance(TICK)
      const local = world.get(near, Hauler)!
      const remote = world.get(far, Hauler)!
      const trip = { from: mine, to: smelter, resource: 'metalOre' }
      if (mode === 'split') {
        expect(local).toMatchObject({ ...trip, amount: 2 })
        expect(remote).toMatchObject(trip)
        expect(remote.amount).toBeGreaterThan(0)
      } else {
        expect(mode === 'local' ? local : remote).toMatchObject(trip)
        expect((mode === 'local' ? remote : local).from).toBe(-1)
      }
      const flows = flowsOf(sim)
      const ore = world.get(mine, Inventory)!.items.metalOre!
      expect(flows.outgoing.get(mine)?.metalOre).toBeCloseTo(ore, 9)
      expect(flows.incoming.get(smelter)?.metalOre).toBeCloseTo(ore, 9)
    } finally { sim.destroy() }
  }
})

/** Симуляция и месторождение, справа от которого есть скала под хранилище. */
function start() {
  const sim = createSim(options)
  for (let cellY = -5; cellY < 5; cellY++) {
    for (let cellX = -5; cellX < 5; cellX++) {
      const spot = depositIn(sim, cellX, cellY)
      if (spot && spot.kind === 'metal' && canPlace(sim, 'metalYard', spot.x + 3, spot.y)) return { sim, spot }
    }
  }
  throw new Error('В мире не нашлось месторождения')
}

test('месторождения считаются из сида: одни и те же в двух мирах, на скале и не чаще одного на клетку', () => {
  const first = createSim(options)
  const second = createSim(options)
  const spots: DepositSpot[] = []
  for (let cellY = -6; cellY < 6; cellY++) {
    for (let cellX = -6; cellX < 6; cellX++) {
      const spot = depositIn(first, cellX, cellY)
      expect(depositIn(second, cellX, cellY)).toEqual(spot)
      if (spot) spots.push(spot)
    }
  }
  // Месторождений заметно меньше, чем клеток, но они есть.
  expect(spots.length).toBeGreaterThan(20)
  expect(spots.length).toBeLessThan(144)
  for (const spot of spots) {
    expect(canPlace(first, 'mine', spot.x, spot.y)).toBe(true)
    expect(spot.reserve).toBeGreaterThanOrEqual(DEPOSIT_KINDS[spot.kind].min)
    expect(spot.reserve).toBeLessThanOrEqual(DEPOSIT_KINDS[spot.kind].max)
    expect(depositAt(first, spot.x, spot.y)).toBe(spot)
    expect(depositAt(first, spot.x + 1, spot.y)).toBeNull()
    expect(depositNear(first, spot.x + 2.5, spot.y + 1, 3)).toBe(spot)
  }
  // Нетронутые месторождения в мире не хранятся.
  expect(first.world.count(Deposit)).toBe(0)
})

test('у большинства точек карты все четыре вида месторождений в радиусе 150 тайлов', () => {
  // Спавн игроков случайный (как в Rust), поэтому проверяется статистика по сетке точек, а не одна точка:
  // шансы видов подобраны так, что у 8 из 10 точек карты в радиусе 150 тайлов есть все четыре вида,
  // и ни один вид не отсутствует более чем у каждой десятой точки (вопрос 14 §6 design.md). Литий и уран
  // необязательны и лежат в своих биомах: на них гарантии нет.
  const BASIC = ['metal', 'silicon', 'fuel', 'kharite'] as const
  const sim = createSim(options)
  const reach = 150
  let all = 0
  let points = 0
  const missing: Record<string, number> = {}
  for (const kind of BASIC) missing[kind] = 0
  for (let x = -448; x <= 448; x += 64) {
    for (let y = -448; y <= 448; y += 64) {
      points++
      const kinds = new Set<string>()
      const from = Math.floor((x - reach) / DEPOSIT_CELL)
      const to = Math.floor((x + reach) / DEPOSIT_CELL)
      const top = Math.floor((y - reach) / DEPOSIT_CELL)
      const bottom = Math.floor((y + reach) / DEPOSIT_CELL)
      for (let cellY = top; cellY <= bottom; cellY++) {
        for (let cellX = from; cellX <= to; cellX++) {
          const spot = depositIn(sim, cellX, cellY)
          if (spot && Math.hypot(spot.x + 1 - x, spot.y + 1 - y) <= reach) kinds.add(spot.kind)
        }
      }
      if (BASIC.every((kind) => kinds.has(kind))) all++
      for (const kind of BASIC) if (!kinds.has(kind)) missing[kind]++
    }
  }
  expect(all / points).toBeGreaterThanOrEqual(0.8)
  for (const kind of BASIC) expect(missing[kind] / points).toBeLessThanOrEqual(0.1)
})

test('шахта ставится только на месторождение и без своей зоны, строит её строитель', () => {
  const { sim, spot } = start()
  addCredits(sim, 1, 1000)
  expect(zonesOf(sim, 1).length).toBe(0)
  expect(canBuild(sim, 1, 'mine', spot.x, spot.y)).toBe(true)
  expect(canBuild(sim, 1, 'mine', spot.x + 1, spot.y)).toBe(false)
  // Чужая зона закрывает месторождение.
  const core = placeBuilding(sim.world, 'command', spot.x + 6, spot.y, 2)
  expect(canBuild(sim, 1, 'mine', spot.x, spot.y)).toBe(false)
  sim.world.destroy(core)

  spawnUnit(sim, 'builder', 1, spot.x - 1, spot.y)
  sim.send(1, { type: 'build', building: 'mine', x: spot.x, y: spot.y, builders: [] })
  seconds(sim, 30)
  // Готовая шахта начинает свою зону: рядом можно строить.
  expect(zonesOf(sim, 1).length).toBe(1)
  expect(rewardsOf(sim, 1)).toEqual(['mine'])
  expect(canBuild(sim, 1, 'metalYard', spot.x + 3, spot.y)).toBe(true)
})

/** База у месторождения: шахта, главное здание справа от неё и грузовик игрока 1. */
function base() {
  const sim = createSim(options)
  for (let cellY = -6; cellY < 6; cellY++) {
    for (let cellX = -6; cellX < 6; cellX++) {
      const spot = depositIn(sim, cellX, cellY)
      if (!spot || spot.kind !== 'metal' || !canPlace(sim, 'command', spot.x + 5, spot.y)) continue
      // Место под грузовики вокруг шахты и под главным зданием должно быть проходимо.
      const free = [[0, 2], [1, 2], [6, 3], [-1, 0], [-1, 1], [-1, 2], [2, 2], [3, 1]].every(([x, y]) => isWalkable(sim, spot.x + x, spot.y + y))
      // И место под космопорт, который тесты ставят рядом.
      if (!free || !canPlace(sim, 'spaceport', spot.x + 9, spot.y)) continue
      addCredits(sim, 1, 0)
      const mine = placeBuilding(sim.world, 'mine', spot.x, spot.y, 1)
      const core = placeBuilding(sim.world, 'command', spot.x + 5, spot.y, 1)
      const truck = spawnUnit(sim, 'truck', 1, spot.x - 1, spot.y)
      return { sim, spot, mine, core, truck }
    }
  }
  throw new Error('В мире не нашлось места под базу у месторождения')
}

/** Ставит здание игрока 1 рядом с базой; место не проверяется — тесты ставят здания нарочно. */
const place = (sim: Sim, type: BuildingType, x: number, y: number) => placeBuilding(sim.world, type, x, y, 1)

/** Сколько груза на складе сущности. */
const good = (sim: Sim, entity: Entity, resource: Good) => amountOf(sim.world.get(entity, Inventory)!, resource)
/** Сколько руды металла на складе сущности. */
const oreIn = (sim: Sim, entity: Entity) => good(sim, entity, 'metalOre')
/** Сколько готового металла на складе сущности. */
const metalIn = (sim: Sim, entity: Entity) => good(sim, entity, 'metal')

/** Переработка с электростанцией, соединённые трубой: завод работает, только когда есть энергия. */
function refineryAt(sim: Sim, spot: DepositSpot) {
  const refinery = place(sim, 'smelter', spot.x + 12, spot.y + 2)
  place(sim, 'generator', spot.x + 14, spot.y)
  place(sim, 'pipe', spot.x + 15, spot.y + 2)
  return refinery
}

test('назначение из меню грузовика доходит через хост только до своей шахты', () => {
  const { sim, truck, mine, spot } = base()
  const other = placeBuilding(sim.world, 'mine', spot.x + 14, spot.y, 2)
  const host = testHost(sim, 1)
  const client = join(host)
  const units = [truck]
  client.sim.send({ type: 'haul', units, mine })
  host.advance(TICK)
  client.sim.advance(TICK)
  expect(client.sim.world.get(truck, Hauler)?.mine).toBe(mine)
  client.sim.send({ type: 'haul', units, mine: other })
  client.sim.send({ type: 'haul', units, mine: other, queue: true })
  client.sim.send({ type: 'supply', units, target: other, queue: true })
  host.advance(TICK)
  expect(sim.world.get(truck, Hauler)?.mine).toBe(mine)
  expect(sim.world.get(truck, Orders)?.list ?? []).toEqual([])
})

test('шахта снимает с месторождения только вместившуюся руду и добирает остаток после разгрузки', () => {
  const sim = createSim({ ...options, size: 64, generator: { ...DEFAULT_CONFIG, blank: true } })
  try {
    const reserve = DEPOSIT_KINDS.metal.rate * TICK
    addDeposit(sim, { kind: 'metal', x: 0, y: 0, reserve })
    const mine = placeBuilding(sim.world, 'mine', 0, 0, 1)
    const stock = sim.world.get(mine, Inventory)!
    stock.limits = { metalOre: reserve / 4 }
    sim.advance(TICK)
    sim.advance(TICK)
    expect(oreIn(sim, mine)).toBeCloseTo(reserve / 4, 9)
    expect(reserveLeft(sim, 0, 0)).toBeCloseTo(reserve * 0.75, 9)
    stock.items.metalOre = 0
    stock.limits = {}
    sim.advance(TICK)
    expect(oreIn(sim, mine)).toBeCloseTo(reserve * 0.75, 9)
    expect(reserveLeft(sim, 0, 0)).toBe(0)
  } finally { sim.destroy() }
})

test('шахта копит руду; привязанный грузовик возит её на переработку, а без неё руду не берёт', () => {
  const { sim, spot, mine, core, truck } = base()
  const hauler = () => sim.world.get(truck, Hauler)!
  const cargo = () => oreIn(sim, truck)
  // Без грузовика шахта добывает руду в свой склад.
  seconds(sim, 5)
  expect(oreIn(sim, mine)).toBeCloseTo(DEPOSIT_KINDS.metal.rate * 5)
  expect(reserveLeft(sim, spot.x, spot.y)).toBeCloseTo(spot.reserve - oreIn(sim, mine))
  expect(hauler().mine).toBe(-1)
  // Чужой грузовик к шахте не привязать.
  const stranger = spawnUnit(sim, 'truck', 2, spot.x - 1, spot.y + 1)
  sim.send(2, { type: 'haul', units: [stranger], mine })
  sim.send(1, { type: 'haul', units: [truck, stranger], mine })
  sim.advance(TICK)
  expect(sim.world.get(stranger, Hauler)!.mine).toBe(-1)
  sim.world.destroy(stranger)

  // Переработки нет — руду некуда везти, и грузовик её не берёт.
  seconds(sim, 5)
  expect(cargo()).toBe(0)
  expect(hauler().from).toBe(-1)
  const refinery = refineryAt(sim, spot)
  // Появилась переработка: грузовик подъезжает на длину своего луча — вплотную и задом вставать не нужно — и
  // выкачивает добытое.
  until(sim, () => hauler().loading)
  const beam = sim.world.get(truck, Beam)!
  expect(gapBetween(sim, mine, truck)).toBeLessThanOrEqual(beam.radius)
  expect(beam.links).toEqual([{ target: mine, pulling: true, resource: 'metalOre' }])
  until(sim, () => oreIn(sim, mine) < 0.1)
  // Дальше грузится по мере добычи.
  const loaded = cargo()
  seconds(sim, 10)
  expect(cargo()).toBeCloseTo(loaded + DEPOSIT_KINDS.metal.rate * 10, 0)

  // Полный кузов уезжает на переработку и становится металлом; руду в хранилища не кладут.
  until(sim, () => hauler().full)
  expect(cargo()).toBe(TRUCK_CAPACITY)
  until(sim, () => !hauler().full)
  expect(oreIn(sim, core)).toBe(0)
  expect(metalIn(sim, refinery) + oreIn(sim, refinery)).toBeCloseTo(TRUCK_CAPACITY)
  until(sim, () => metalIn(sim, refinery) > 15)
  // Готовое копится у завода: заявок на него нет, а сам грузовик возит только руду.
  seconds(sim, 10)
  expect(stockOf(sim, 1).items).toEqual({})

  // Приказ идти снимает грузовик с шахты. Дальше он свободен: накопленное в шахте диспетчер велит ему увезти.
  sim.send(1, { type: 'move', units: [truck], x: spot.x - 3, y: spot.y })
  seconds(sim, 1)
  expect(hauler().mine).toBe(-1)
  sim.world.get(mine, Inventory)!.items.metalOre = BUILDINGS.mine.inventory
  until(sim, () => hauler().from === mine)

  // Сохранение помнит и руду, и груз, и запас.
  const copy = createSim(throughJson(sim.save()))
  expect(reserveLeft(copy, spot.x, spot.y)).toBe(reserveLeft(sim, spot.x, spot.y))
  expect(oreIn(copy, truck)).toBe(cargo())
  expect(metalIn(copy, refinery)).toBe(metalIn(sim, refinery))
  expect(oreIn(copy, mine)).toBe(oreIn(sim, mine))
  expect(copy.world.get(truck, Hauler)).toEqual(hauler())

  // Полная шахта, которую некому вывезти, не добывает.
  sim.world.destroy(truck)
  sim.world.get(mine, Inventory)!.items.metalOre = BUILDINGS.mine.inventory
  const left = reserveLeft(sim, spot.x, spot.y)
  seconds(sim, 5)
  expect(reserveLeft(sim, spot.x, spot.y)).toBe(left)
})

test('без переработки руда копится в шахте, а грузовик её не берёт: металла не появляется нигде', () => {
  const { sim, spot, mine, truck } = base()
  sim.send(1, { type: 'haul', units: [truck], mine })
  seconds(sim, 30)
  expect(stockOf(sim, 1).items).toEqual({})
  expect(oreIn(sim, truck)).toBe(0)
  expect(oreIn(sim, mine)).toBeGreaterThan(Math.min(DEPOSIT_KINDS.metal.rate * 25, BUILDINGS.mine.inventory! - 1))
  expect(reserveLeft(sim, spot.x, spot.y)).toBeGreaterThan(0)
})

test('очередей нет: несколько грузовиков выкачивают шахту одновременно', () => {
  const { sim, mine, truck, spot } = base()
  const refinery = refineryAt(sim, spot)
  const second = spawnUnit(sim, 'truck', 1, spot.x - 1, spot.y + 1)
  sim.world.get(mine, Inventory)!.items.metalOre = BUILDINGS.mine.inventory
  sim.send(1, { type: 'haul', units: [truck, second], mine })
  // Руду грузовикам даёт только шахта: прибавилось у обоих в один тик — качали одновременно.
  let both = 0
  for (let i = 0; i < 20 / TICK; i++) {
    const before = [oreIn(sim, truck), oreIn(sim, second)]
    sim.advance(TICK)
    if (oreIn(sim, truck) > before[0] && oreIn(sim, second) > before[1]) both++
  }
  expect(both).toBeGreaterThan(0)
  // В шахте было на два кузова: оба доехали до переработки и стали металлом.
  until(sim, () => metalIn(sim, refinery) + oreIn(sim, refinery) >= 2 * TRUCK_CAPACITY - 1e-6)
})

test('переработка берёт 1,5 руды в секунду и отдаёт металл один к одному', () => {
  const { sim, spot, mine, truck } = base()
  sim.world.destroy(mine)
  sim.world.destroy(truck)
  const refinery = refineryAt(sim, spot)
  const inventory = sim.world.get(refinery, Inventory)!
  inventory.items.metalOre = 30
  seconds(sim, 10)
  const made = metalIn(sim, refinery)
  expect(made).toBeCloseTo((REFINE_RATE * 10) / REFINE_RATIO, 1)
  expect(oreIn(sim, refinery)).toBeCloseTo(30 - made * REFINE_RATIO)
  // Руда не теряется: сколько переработано, столько и стало металла.
  seconds(sim, 20)
  expect(metalIn(sim, refinery)).toBeCloseTo(30 / REFINE_RATIO)
  expect(oreIn(sim, refinery)).toBeCloseTo(0)
})

test('заводу некуда девать готовое — он стоит и руду не тратит', () => {
  const { sim, spot, mine, truck } = base()
  sim.world.destroy(mine)
  sim.world.destroy(truck)
  const refinery = refineryAt(sim, spot)
  const inventory = sim.world.get(refinery, Inventory)!
  inventory.items.metalOre = 25
  inventory.items.metal = inventory.capacity - 25
  seconds(sim, 10)
  expect(oreIn(sim, refinery)).toBe(25)
  expect(metalIn(sim, refinery)).toBe(inventory.capacity - 25)
})

test('хранилище конечно: грузовик берёт столько, сколько влезет, остальное — когда появится место; запас — по всем хранилищам', () => {
  const { sim, spot, mine, truck } = base()
  const refinery = refineryAt(sim, spot)
  // Руда шахты тут не при чём: у завода уже лежит готовый металл, а в кузове шахты — нет.
  sim.world.destroy(mine)
  const first = place(sim, 'metalYard', spot.x + 5, spot.y + 5)
  const capacity = BUILDINGS.metalYard.inventory!
  sim.world.get(first, Inventory)!.items.metal = capacity - 5
  sim.world.get(refinery, Inventory)!.items.metal = TRUCK_CAPACITY
  const hauler = () => sim.world.get(truck, Hauler)!
  const stock = () => amountOf(sim.world.get(first, Inventory)!, 'metal')

  // В склад влезает только пять единиц: столько грузовик и увозит, остальное остаётся у завода.
  until(sim, () => stock() >= capacity - 1e-6)
  seconds(sim, 10)
  expect(stock()).toBeCloseTo(capacity)
  expect(metalIn(sim, truck)).toBe(0)
  expect(metalIn(sim, refinery)).toBeCloseTo(TRUCK_CAPACITY - 5)

  // Новое хранилище — грузовик увозит туда остаток.
  const second = place(sim, 'metalYard', spot.x + 9, spot.y + 5)
  until(sim, () => amountOf(sim.world.get(second, Inventory)!, 'metal') >= TRUCK_CAPACITY - 5 - 1e-6)
  expect(hauler().full).toBe(false)
  expect(stockOf(sim, 1).capacity).toBe(capacity * 2)
})

test('космопорт продаёт по заявке: диспетчер шлёт свободные грузовики свезти товар из хранилищ, потом приходят кредиты', () => {
  const { sim, spot, mine, truck } = base()
  const first = placeBuilding(sim.world, 'metalYard', spot.x + 5, spot.y + 5, 1)
  sim.world.get(first, Inventory)!.items.metal = 80
  const second = placeBuilding(sim.world, 'metalYard', spot.x + 9, spot.y + 5, 1)
  sim.world.get(second, Inventory)!.items.metal = 15
  // С деньгами главное здание даёт обычный доход, без подмоги: иначе её не отличить от выручки.
  addCredits(sim, 1, RELIEF_BELOW)
  const credits = creditsOf(sim, 1)
  const hauler = () => sim.world.get(truck, Hauler)!
  const stored = () => metalIn(sim, first) + metalIn(sim, second)
  // Без космопорта металл лежит и денег не приносит.
  seconds(sim, 5)
  expect(creditsOf(sim, 1) - credits).toBeLessThanOrEqual(1)
  expect(canBuild(sim, 1, 'spaceport', spot.x + 9, spot.y)).toBe(true)
  const port = placeBuilding(sim.world, 'spaceport', spot.x + 9, spot.y, 1)
  expect(canSell(sim, 1, port)).toBe(true)
  expect(canSell(sim, 2, port)).toBe(false)

  // Заявка сама по себе товар не приносит: его должны привезти.
  sim.send(2, { type: 'sell', port, resource: 'metal', amount: 50 })
  sim.send(1, { type: 'sell', port, resource: 'metal', amount: 50 })
  sim.advance(TICK)
  const order = () => sim.world.get(port, Trade)!
  const delivered = () => deliveredTo(sim, port)
  expect(order().wanted).toBe(50)
  expect(stored()).toBe(95)
  // Пока заявка открыта, вторую космопорт не берёт.
  sim.send(1, { type: 'sell', port, resource: 'metal', amount: 10 })
  sim.advance(TICK)
  expect(order().wanted).toBe(50)

  // Космопорт заказал металл, и диспетчер отдал заявку свободному грузовику: тот выкачивает его из хранилища
  // и сгружает в космопорт.
  until(sim, () => hauler().to === port)
  until(sim, () => hauler().loading && metalIn(sim, truck) > 0)
  until(sim, () => delivered() > 0)
  expect(gapBetween(sim, port, truck)).toBeLessThanOrEqual(sim.world.get(truck, Beam)!.radius)
  // Металл нигде не теряется: он в хранилищах, в кузове или в космопорте.
  expect(stored() + metalIn(sim, truck) + delivered()).toBeCloseTo(95)

  // Привезли всё — грузовик свободен, корабль улетел, кредиты приходят после полёта.
  until(sim, () => order().total > 0)
  expect(delivered()).toBeCloseTo(50)
  expect(stored()).toBeCloseTo(45)
  until(sim, () => hauler().to !== port, 5)
  expect(metalIn(sim, truck)).toBe(0)
  const before = creditsOf(sim, 1)
  seconds(sim, SELL_SECONDS - 2)
  expect(creditsOf(sim, 1) - before).toBeLessThan(10)
  expect(sim.world.has(port, Trade)).toBe(true)
  seconds(sim, 2)
  expect(sim.world.has(port, Trade)).toBe(false)
  expect(delivered()).toBe(0)
  const income = BUILDINGS.command.income! * SELL_SECONDS
  expect(Math.abs(creditsOf(sim, 1) - before - 50 * RESOURCE_SPECS.metal.price - income - REWARDS.sale)).toBeLessThanOrEqual(1)

  // Грузовик, привязанный к шахте, на зов космопорта не идёт; заявку можно закрыть с тем, что привезли.
  sim.send(1, { type: 'haul', units: [truck], mine })
  seconds(sim, 1)
  const stock = Math.floor(stored())
  sim.send(1, { type: 'sell', port, resource: 'metal', amount: 1000 })
  seconds(sim, 5)
  expect(order().wanted).toBe(stock)
  expect(hauler().to).not.toBe(port)
  expect(delivered()).toBe(0)
  sim.send(1, { type: 'closeSale', port })
  sim.advance(TICK)
  expect(sim.world.has(port, Trade)).toBe(false)
  expect(stored()).toBeGreaterThanOrEqual(45)
})

test('выключенный космопорт не принимает сделки и ждёт включения перед взлётом', () => {
  const { sim, spot, truck } = base()
  sim.world.destroy(truck)
  addCredits(sim, 1, 1000)
  const store = placeBuilding(sim.world, 'metalYard', spot.x + 5, spot.y + 5, 1)
  sim.world.get(store, Inventory)!.items.metal = 80
  const port = placeBuilding(sim.world, 'spaceport', spot.x + 9, spot.y, 1)
  const trade = () => sim.world.get(port, Trade)
  const work = (on: boolean) => sim.send(1, { type: 'work', building: port, on })
  const sell = () => sim.send(1, { type: 'sell', port, resource: 'metal', amount: 25 })
  work(false)
  sell()
  sim.send(1, { type: 'buy', port, resource: 'metal', amount: 5 })
  sim.advance(TICK)
  expect(canSell(sim, 1, port)).toBe(false)
  expect(trade()).toBeUndefined()

  work(true)
  sell()
  sim.advance(TICK)
  expect(requestsOf(sim, 1).some(({ to }) => to === port)).toBe(true)
  work(false)
  sim.advance(TICK)
  expect(requestsOf(sim, 1).some(({ to }) => to === port)).toBe(false)
  sim.world.get(port, Inventory)!.items.metal = 25
  seconds(sim, 1)
  expect(trade()?.total).toBe(0)
  work(true)
  sim.advance(TICK)
  expect(trade()!.total).toBeGreaterThan(0)
  work(false)
  seconds(sim, SELL_SECONDS + 1)
  expect(trade()).toBeUndefined()
})

test('здания можно ставить вплотную к шахте, а выработанное месторождение освобождает грузовик', () => {
  const { sim, spot, mine, truck } = base()
  addCredits(sim, 1, 1000)
  refineryAt(sim, spot)
  // Вплотную к шахте строить можно: место для грузовика под ней не нужно.
  expect(canBuild(sim, 1, 'metalYard', spot.x, spot.y + 2)).toBe(true)
  place(sim, 'metalYard', spot.x + 5, spot.y + 5)

  sim.send(1, { type: 'haul', units: [truck], mine })
  const hauler = () => sim.world.get(truck, Hauler)!
  until(sim, () => hauler().loading)
  // Даём грузовику набрать груз, потом вырабатываем месторождение.
  seconds(sim, 15)
  for (const [, deposit] of sim.world.query(Deposit)) deposit.mined = spot.reserve - 1
  until(sim, () => reserveLeft(sim, spot.x, spot.y) === 0)
  // Довёз остаток до переработки и освободился.
  until(sim, () => hauler().mine === -1 && oreIn(sim, truck) === 0)
  // Переработанный металл свободный грузовик свозит в хранилище.
  until(sim, () => (stockOf(sim, 1).items.metal ?? 0) > 1)
  expect(canBuild(sim, 1, 'mine', spot.x, spot.y)).toBe(false)
})

test('стройке в зоне без нужного груза его везут из другой своей зоны: металл из плавильни за пределами базы', () => {
  const { sim, spot, core } = base()
  // Плавильня с готовым металлом — далеко, в своей зоне: труб к базе нет.
  const smelter = place(sim, 'smelter', spot.x + 30, spot.y)
  sim.world.get(smelter, Inventory)!.items = { metal: 30 }
  // Стройка космопорта у главного здания ждёт металл.
  const site = sim.world.spawn(Position({ x: spot.x + 9, y: spot.y }), Site({ type: 'spaceport' }), Owner({ player: 1 }))
  sim.world.add(site, Inventory({ capacity: 20, accepts: ['metal'], limits: { metal: 20 } }))
  expect(zonesOf(sim, 1).some((zone) => zone.buildings.includes(core) && zone.buildings.includes(smelter))).toBe(false)
  until(sim, () => amountOf(sim.world.get(site, Inventory)!, 'metal') >= 20 - 1e-6)
  expect(good(sim, smelter, 'metal')).toBeLessThan(30)
})
