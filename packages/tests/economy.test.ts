import { expect, test } from 'bun:test'
import type { Entity } from '@kharos/ecs'
import { DEFAULT_SETTINGS } from '@kharos/shared/settings'
import {
  BUILDINGS, Building, DEPOSIT_TYPES, Inventory, Trade, Producer, RESOURCE_SPECS, SELL_SECONDS, Site, UNITS, Unit, amountOf, awaitsMaterials, canPlace, createSim, creditsOf,
  canSupply, depositIn, materialShare, siteAt, siteTicks, type BuildingType, type Sim,
} from '@kharos/sim-ts'
import { STORES, placeBuilding, storeFor } from '@kharos/sim-ts/buildings'
import type { Amounts, Ware } from '@kharos/sim-ts/resources'
import { REWARDS, addCredits, rewardsOf } from '@kharos/sim-ts/economy'
import { Hauler } from '@kharos/sim-ts/components'
import { NONE } from '@kharos/sim-ts/common'
import { spawnUnit } from '@kharos/sim-ts/units'
import { dropItems } from '@kharos/sim-ts/drops'
import { refineryFor, spaceFor } from '@kharos/sim-ts/logistics'
import { flightTicks } from '@kharos/sim-ts/trade'

const options = { generator: DEFAULT_SETTINGS.generator, size: 1024, rules: { techTree: false } }
const TICK = 1 / 20
const seconds = (sim: Sim, time: number) => {
  for (let i = 0; i < Math.round(time / TICK); i++) sim.advance(TICK)
}
function until(sim: Sim, done: () => boolean, limit = 200) {
  for (let i = 0; i < limit / TICK; i++) {
    if (done()) return
    sim.advance(TICK)
  }
  throw new Error('Не дождались')
}

/** База игрока 1 в ряд на скале: главное здание, две электростанции и здания из списка, над ними труба; под ними — место для юнитов. */
function base(extra: BuildingType[]) {
  const sim = createSim(options)
  addCredits(sim, 1, 10000)
  const layout: [BuildingType, number][] = [['command', 0], ['generator', 4], ['generator', 7]]
  let at = 10
  // Ряд хранилищ — по одному на каждое готовое — после зданий из списка.
  for (const type of [...extra, ...STORES]) {
    layout.push([type, at])
    at += BUILDINGS[type].width + 1
  }
  for (let y = -100; y < 100; y++) {
    for (let x = -100; x < 100; x++) {
      if (!layout.every(([type, dx]) => canPlace(sim, type, x + dx, y))) continue
      if (!canPlace(sim, 'command', x, y + 4) || !canPlace(sim, 'command', x + 4, y + 4)) continue
      // Над рядом — труба вдоль всей базы: все здания в одной сети.
      let piped = true
      for (let dx = 0; dx < at && piped; dx++) piped = canPlace(sim, 'pipe', x + dx, y - 1)
      if (!piped) continue
      const buildings = layout.map(([type, dx]) => placeBuilding(sim.world, type, x + dx, y, 1))
      for (let dx = 0; dx < at; dx++) placeBuilding(sim.world, 'pipe', x + dx, y - 1, 1)
      const placed = buildings.slice(3, 3 + extra.length)
      const shelves = buildings.slice(3 + extra.length)
      const store = (item: Ware) => shelves[STORES.indexOf(storeFor(item)!)]
      /** Кладёт груз в хранилища его вида. */
      const stash = (items: Amounts) => {
        for (const [item, amount] of Object.entries(items) as [Ware, number][]) sim.world.get(store(item), Inventory)!.items[item] = amount
      }
      return { sim, x, y, core: buildings[0], buildings: placed, store, stash }
    }
  }
  throw new Error('Не нашлось места под базу')
}

const oreIn = (sim: Sim, entity: Entity, resource: Parameters<typeof amountOf>[1]) => amountOf(sim.world.get(entity, Inventory)!, resource)

test('место под груз учитывает другие виды груза в пути и отдельный лимит ресурса', () => {
  const sim = createSim(options)
  const station = placeBuilding(sim.world, 'requestStation', 0, 0, 1)
  const stock = sim.world.get(station, Inventory)!
  stock.capacity = 20
  stock.limits.metal = 12
  const first = spawnUnit(sim, 'truck', 1, 2, 4)
  const second = spawnUnit(sim, 'truck', 1, 4, 4)
  for (const [truck, good, amount] of [[first, 'ammo', 14], [second, 'metal', 2]] as const) {
    const hauler = sim.world.get(truck, Hauler)!
    hauler.to = station
    hauler.resource = good
    hauler.amount = amount
  }
  expect(spaceFor(sim, NONE as Entity, station, 'metal')).toBe(4)
  expect(spaceFor(sim, first, station, 'metal')).toBe(10)
  expect(spaceFor(sim, second, station, 'metal')).toBe(6)
})

test('месторождения бывают разных видов: что где лежит, решает биом', () => {
  const sim = createSim(options)
  const kinds = new Set<string>()
  for (let cellY = -12; cellY < 12; cellY++) {
    for (let cellX = -12; cellX < 12; cellX++) {
      const spot = depositIn(sim, cellX, cellY)
      if (spot) kinds.add(spot.kind)
    }
  }
  expect([...kinds].sort()).toEqual([...DEPOSIT_TYPES].sort())
})

test('стройка ждёт материалов: без стройблоков она не идёт дальше привезённого, по трубам их привозят из хранилища', () => {
  const { sim, x, y, store, stash } = base([])
  const builder = spawnUnit(sim, 'builder', 1, x + 5, y + 4)
  sim.send(1, { type: 'build', building: 'factory', x, y: y + 4, builders: [builder] })
  // Труба от главного здания к площадке: стройка в сети базы.
  placeBuilding(sim.world, 'pipe', x, y + 3, 1)
  sim.advance(TICK)
  let site: Entity | undefined
  site = siteAt(sim, x, y + 4)
  seconds(sim, 10)
  // Материалов нет — стройка стоит в самом начале.
  expect(awaitsMaterials(sim, site!)).toBe(true)
  expect(sim.world.get(site!, Site)!.progress).toBe(0)

  // Стройблоки в хранилище — стройка идёт до конца: к ней подведена труба.
  stash({ blocks: 50 })
  until(sim, () => materialShare(sim, site!) > 0)
  expect(sim.world.get(site!, Site)!.progress).toBeLessThanOrEqual(siteTicks('factory', TICK) * materialShare(sim, site!) + 1e-6)
  until(sim, () => !sim.world.has(site!, Site))
  expect(oreIn(sim, store('blocks'), 'blocks')).toBeCloseTo(50 - BUILDINGS.factory.materials!.blocks!)
})

test('грузовик довозит материалы и на площадку, к которой строитель ещё не приступил', () => {
  const { sim, x, y, store, stash } = base([])
  stash({ blocks: 50 })
  // Строителя нет: площадка только размечена, здания на ней ещё нет.
  sim.send(1, { type: 'build', building: 'factory', x, y: y + 4, builders: [] })
  sim.advance(TICK)
  let site: Entity | undefined
  site = siteAt(sim, x, y + 4)
  spawnUnit(sim, 'truck', 1, x + 6, y + 8)
  until(sim, () => oreIn(sim, site!, 'blocks') >= BUILDINGS.factory.materials!.blocks! - 1e-6)
  expect(oreIn(sim, store('blocks'), 'blocks')).toBeCloseTo(50 - BUILDINGS.factory.materials!.blocks!)
})

test('производство ждёт материалов первого заказа и тратит их в начале работы', () => {
  const { sim, store, stash, buildings } = base(['factory'])
  const [factory] = buildings
  sim.send(1, { type: 'produce', producer: factory, unit: 'tank' })
  seconds(sim, UNITS.tank.buildTime + 2)
  expect(sim.world.get(factory, Producer)).toMatchObject({ queue: ['tank'], progress: 0 })

  stash({ metal: 40, parts: 10 })
  // Массив строки обхода один на весь обход — считаем сразу.
  const tanks = () => {
    let n = 0
    for (const [, unit] of sim.world.query(Unit)) if (unit.type === 'tank') n++
    return n
  }
  until(sim, () => tanks() > 0)
  // Привезли ровно на танк, и танк их забрал.
  expect(oreIn(sim, store('metal'), 'metal') + oreIn(sim, factory, 'metal')).toBeCloseTo(40 - UNITS.tank.materials!.metal!)
  expect(oreIn(sim, store('parts'), 'parts') + oreIn(sim, factory, 'parts')).toBeCloseTo(10 - UNITS.tank.materials!.parts!)
})

test('космопорт продаёт любой ресурс по его цене; первая продажа — награда', () => {
  const { sim, store, stash, buildings } = base(['spaceport'])
  const [port] = buildings
  stash({ metal: 30 })
  sim.send(1, { type: 'sell', port, resource: 'metal', amount: 20 })
  seconds(sim, 1)
  const before = creditsOf(sim, 1)
  until(sim, () => creditsOf(sim, 1) - before >= 20 * RESOURCE_SPECS.metal.price)
  expect(oreIn(sim, store('metal'), 'metal')).toBeCloseTo(10)
  expect(oreIn(sim, port, 'metal')).toBeCloseTo(0)
  expect(rewardsOf(sim, 1)).toContain('sale')
  // Пока везли и летели, прошло не меньше полёта.
  expect(sim.time.tick * TICK).toBeGreaterThan(SELL_SECONDS)
})

test('корабль улетает, когда товар привезён; рейс улучшенного космопорта короче; выручка — целыми кредитами', () => {
  const sim = createSim(options)
  addCredits(sim, 1, 0)
  const port = placeBuilding(sim.world, 'spaceport', 0, 0, 1)
  sim.world.set(port, Building, { level: 2 })
  // Привезено без крошки меньше погрешности: продаётся, и выручка округляется.
  sim.world.get(port, Inventory)!.items = { metal: 20 - 1e-10 }
  sim.world.add(port, Trade({ resource: 'metal', wanted: 20 }))
  sim.advance(TICK)
  const ticks = flightTicks(sim, port, SELL_SECONDS)
  expect(ticks).toBeLessThan(Math.round(SELL_SECONDS / TICK))
  expect(sim.world.get(port, Trade)).toMatchObject({ left: ticks, total: ticks })
  for (let i = 1; i < ticks; i++) sim.advance(TICK)
  expect(sim.world.has(port, Trade)).toBe(true)
  sim.advance(TICK)
  expect(sim.world.has(port, Trade)).toBe(false)
  expect(creditsOf(sim, 1)).toBe(20 * RESOURCE_SPECS.metal.price + REWARDS.sale)
})

test('переработка отправляет готовое в хранилище по трубам пачками, а вставшая — до крошки', () => {
  const { sim, store, buildings } = base(['smelter'])
  const [smelter] = buildings
  const inventory = sim.world.get(smelter, Inventory)!
  // Руда ещё есть: переработка сделает больше, и 3 единицы ждут полной пачки.
  inventory.items.metal = 3
  inventory.items.metalOre = 20
  seconds(sim, 0.5)
  expect(oreIn(sim, store('metal'), 'metal')).toBe(0)

  // Руды нет и не везут: остаток меньше порога увозят весь.
  inventory.items.metal = 7
  inventory.items.metalOre = 0
  until(sim, () => oreIn(sim, smelter, 'metal') < 1e-9)
  until(sim, () => oreIn(sim, store('metal'), 'metal') >= 7 - 1e-6)
})

test('дробный остаток материалов довозят: завод не встаёт на 19,7 из 20', () => {
  const { sim, store, stash, buildings } = base(['factory'])
  const [factory] = buildings
  const inventory = sim.world.get(factory, Inventory)!
  inventory.items.metal = UNITS.tank.materials!.metal! - 0.3
  inventory.items.parts = UNITS.tank.materials!.parts!
  stash({ metal: 10 })
  sim.send(1, { type: 'produce', producer: factory, unit: 'tank' })
  until(sim, () => sim.world.get(factory, Producer)!.progress > 0, 60)
  expect(oreIn(sim, store('metal'), 'metal')).toBeLessThan(10)
})

test('груз для заявки грузовик берёт и с дропа в зоне, если он ближе склада', () => {
  const { sim, x, y } = base([])
  const builder = spawnUnit(sim, 'builder', 1, x + 5, y + 8)
  const drop = dropItems(sim, x + 4, y + 8, { blocks: 30 })!
  sim.send(1, { type: 'build', building: 'factory', x, y: y + 4, builders: [builder] })
  sim.advance(TICK)
  let site: Entity | undefined
  site = siteAt(sim, x, y + 4)
  const truck = spawnUnit(sim, 'truck', 1, x + 6, y + 8)
  // Сразу по заявке стройки — с дропа на площадку, а не сначала в хранилище.
  until(sim, () => sim.world.get(truck, Hauler)!.from !== NONE)
  expect(sim.world.get(truck, Hauler)!.from).toBe(drop)
  expect(sim.world.get(truck, Hauler)!.to).toBe(site!)
  until(sim, () => !sim.world.has(site!, Site))
})

test('ПКМ грузовиком по стройке: нужное из кузова он везёт сразу', () => {
  const { sim, x, y } = base([])
  const builder = spawnUnit(sim, 'builder', 1, x + 5, y + 8)
  sim.send(1, { type: 'build', building: 'factory', x, y: y + 4, builders: [builder] })
  sim.advance(TICK)
  let site: Entity | undefined
  site = siteAt(sim, x, y + 4)
  const truck = spawnUnit(sim, 'truck', 1, x + 6, y + 8)
  sim.world.get(truck, Inventory)!.items.blocks = 25
  expect(canSupply(sim, 1, site!)).toBe(true)
  sim.send(1, { type: 'supply', units: [truck], target: site! })
  sim.advance(TICK)
  expect(sim.world.get(truck, Hauler)!.to).toBe(site!)
  until(sim, () => !sim.world.has(site!, Site))
  // Остаток грузовик увёз в хранилище, а приказ исполнен: он снова свободен.
  until(sim, () => oreIn(sim, truck, 'blocks') === 0)
  expect(sim.world.get(truck, Hauler)!.supply).toBe(NONE)
})

test('чего нет в сети стройки, свободный грузовик везёт из другой сети', () => {
  const { sim, x, y } = base([])
  sim.send(1, { type: 'build', building: 'factory', x, y: y + 4, builders: [] })
  // Труба от главного здания к площадке: стройка в сети базы.
  placeBuilding(sim.world, 'pipe', x, y + 3, 1)
  sim.advance(TICK)
  let site: Entity | undefined
  site = siteAt(sim, x, y + 4)
  // Стройблоки — только на складе далеко за базой, в отдельной сети: трубы до него не доходят.
  let far: Entity | undefined
  for (let dx = 40; dx < 120 && far === undefined; dx++) if (canPlace(sim, 'blockYard', x + dx, y)) far = placeBuilding(sim.world, 'blockYard', x + dx, y, 1)
  sim.world.get(far!, Inventory)!.items.blocks = 50
  const truck = spawnUnit(sim, 'truck', 1, x + 6, y + 8)
  until(sim, () => sim.world.get(truck, Hauler)!.from !== NONE)
  expect(sim.world.get(truck, Hauler)!.from).toBe(far!)
  expect(sim.world.get(truck, Hauler)!.amount).toBe(BUILDINGS.factory.materials!.blocks!)
  // Строитель приходит после назначения рейса, иначе он может доставить те же блоки сам.
  const builder = spawnUnit(sim, 'builder', 1, x + 5, y + 8)
  sim.send(1, { type: 'assist', units: [builder], site: site! })
  until(sim, () => !sim.world.has(site!, Site))
  expect(oreIn(sim, far!, 'blocks')).toBeCloseTo(50 - BUILDINGS.factory.materials!.blocks!)
})

test('грузу некуда деться — грузовик везёт его заказчику, а нет заказчика — обратно, и снова свободен', () => {
  const { sim, x, y, store, buildings } = base(['smelter', 'factory'])
  const [smelter, factory] = buildings
  const shelf = sim.world.get(store('metal'), Inventory)!
  shelf.items.metal = shelf.capacity
  const truck = spawnUnit(sim, 'truck', 1, x + 5, y + 4)
  const cargo = () => amountOf(sim.world.get(truck, Inventory)!, 'metal')
  const load = () => {
    sim.world.get(truck, Inventory)!.items.metal = 10
    Object.assign(sim.world.get(truck, Hauler)!, { from: smelter, to: NONE, resource: 'metal', amount: 10, full: true })
  }
  // Заказчик есть — металл едет на завод.
  sim.send(1, { type: 'produce', producer: factory, unit: 'buggy' })
  load()
  until(sim, () => cargo() < 1e-9, 60)
  expect(oreIn(sim, factory, 'metal') + (sim.world.get(factory, Producer)!.progress > 0 ? UNITS.buggy.materials!.metal! : 0)).toBeGreaterThan(0)
  // Заказчиков нет — обратно в переработку.
  sim.world.get(factory, Producer)!.queue.length = 0
  until(sim, () => sim.world.get(factory, Producer)!.queue.length === 0 && !sim.world.get(truck, Hauler)!.full, 60)
  load()
  until(sim, () => cargo() < 1e-9, 60)
  expect(oreIn(sim, smelter, 'metal')).toBeGreaterThan(0)
})

test('машинный завод строит MCV из стройблоков и металла, и тот разворачивается в новую базу', () => {
  const { sim, stash, buildings } = base(['factory'])
  const [factory] = buildings
  stash({ blocks: 40, metal: 40 })
  sim.send(1, { type: 'produce', producer: factory, unit: 'mcv' })
  const mcvs = () => {
    const out: Entity[] = []
    for (const [entity, unit] of sim.world.query(Unit)) if (unit.type === 'mcv') out.push(entity)
    return out
  }
  until(sim, () => mcvs().length > 0)
  expect(sim.world.has(mcvs()[0], Producer)).toBe(true)
})

test('груз, который уже везут на переработку, занимает её место: второй грузовик туда не едет и не набирает руду', () => {
  const { sim, x, y, buildings: [smelter] } = base(['smelter'])
  const inventory = sim.world.get(smelter, Inventory)!
  const room = 6
  inventory.items.metalOre = inventory.limits.metalOre! - room
  const [first, second] = [0, 2].map((dx) => spawnUnit(sim, 'truck', 1, x + dx, y + 5))
  expect(refineryFor(sim, first, 'metalOre')).toBe(smelter)
  const hauler = sim.world.get(first, Hauler)!
  hauler.to = smelter
  hauler.resource = 'metalOre'
  hauler.amount = room
  sim.world.get(first, Inventory)!.items.metalOre = room
  hauler.full = true
  expect(spaceFor(sim, second, smelter, 'metalOre')).toBeLessThanOrEqual(1e-9)
  expect(refineryFor(sim, second, 'metalOre')).toBe(NONE as Entity)
  // Свой груз грузовик у себя же места не отнимает.
  expect(spaceFor(sim, first, smelter, 'metalOre')).toBe(room)
})
