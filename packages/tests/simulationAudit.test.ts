import { expect, test } from 'bun:test'
import { decodeSave, encodeSave } from '@kharos/protocol/save'
import { createWorld } from '@kharos/host/local'
import { DEFAULT_SETTINGS } from '@kharos/shared/settings'
import { World, component, type Entity } from '@kharos/ecs'
import { DEFAULT_CONFIG, Terrain, setTile } from '@kharos/shared/terrain'
import { Armed, Building, Drop, Inventory, Off, Orders, Path, Position, Producer, Tactics, Trade, Transfer, Unit, createSim } from '@kharos/sim-ts'
import { offerAlliance } from '@kharos/sim-ts/allies'
import { applyLevel, placeBuilding } from '@kharos/sim-ts/buildings'
import { apply } from '@kharos/sim-ts/commands'
import { addCredits, creditsOf } from '@kharos/sim-ts/economy'
import { ferry, sendFerry } from '@kharos/sim-ts/ferry'
import { buildTicks, cancelUnit } from '@kharos/sim-ts/production'
import { protect, protectionLeft } from '@kharos/sim-ts/shelter'
import { amountOf, put } from '@kharos/sim-ts/inventory'
import { buy, trade } from '@kharos/sim-ts/trade'
import { spawnUnit } from '@kharos/sim-ts/units'

const blank = () => createSim({ generator: { ...DEFAULT_CONFIG, blank: true }, size: 96, rules: { techTree: false } })

test('готовый наземный юнит ждёт у закрытого выхода, авиация взлетает, после открытия очередь продолжается', () => {
  const sim = blank()
  const core = placeBuilding(sim.world, 'command', 0, 0, 1)
  const producer = sim.world.get(core, Producer)!
  const walls: Entity[] = []
  for (let i = 0; i < 3; i++) {
    for (const [x, y] of [[i, -1], [i, 3], [-1, i], [3, i]]) walls.push(placeBuilding(sim.world, 'wall', x, y, 1))
  }
  producer.queue = ['builder']
  const airfield = placeBuilding(sim.world, 'airfield', 10, 0, 1)
  for (let x = 10; x < 14; x++) for (const y of [-1, 3]) placeBuilding(sim.world, 'wall', x, y, 1)
  for (let y = 0; y < 3; y++) for (const x of [9, 14]) placeBuilding(sim.world, 'wall', x, y, 1)
  const flight = sim.world.get(airfield, Producer)!
  flight.queue = ['drone']
  flight.progress = buildTicks('drone', sim.time.step)
  sim.advance(sim.time.step)
  expect(producer.queue).toEqual(['builder'])
  expect(Array.from(sim.world.query(Unit), ([, unit]) => unit.type)).toEqual(['drone'])
  producer.progress = buildTicks('builder', sim.time.step)
  sim.advance(sim.time.step)
  expect(producer.queue).toEqual(['builder'])
  expect([...sim.world.query(Unit)]).toHaveLength(1)
  sim.world.destroy(walls[0])
  sim.advance(sim.time.step)
  expect(producer.queue).toEqual([])
  expect([...sim.world.query(Unit)]).toHaveLength(2)
  for (const [entity, unit] of sim.world.query(Unit)) if (unit.type === 'builder') expect(sim.world.get(entity, Position)).toMatchObject({ x: 0.5, y: -0.5 })
})

test('после закупки весь оплаченный груз помещается на склад или ложится у космопорта', () => {
  const sim = blank()
  const port = placeBuilding(sim.world, 'spaceport', 0, 0, 1)
  addCredits(sim, 1, 2000)
  expect(buy(sim, 1, port, 'metal', 10)).toBe(true)
  const hold = sim.world.get(port, Inventory)!
  hold.items.silicon = hold.capacity - 4
  sim.world.get(port, Trade)!.left = 1
  trade(sim)
  trade(sim)
  expect(hold.items.metal).toBe(4)
  expect(Array.from(sim.world.query(Drop, Inventory), ([, , inventory]) => inventory.items.metal)).toEqual([6])
  expect(sim.world.has(port, Trade)).toBe(false)
})

test('две орбитальные покупки переживают KHRS в полёте и разгружают оплаченный металл по одному разу', async () => {
  const sim = blank()
  const ports = [placeBuilding(sim.world, 'spaceport', 0, 0, 1), placeBuilding(sim.world, 'spaceport', 8, 0, 1)]
  addCredits(sim, 1, 2000)
  for (const port of ports) sim.send(1, { type: 'buy', port, resource: 'metal', amount: 10 })
  sim.advance(sim.time.step)
  for (const [i, port] of ports.entries()) {
    expect(sim.world.get(port, Trade)?.wanted).toBe(10)
    const hold = sim.world.get(port, Inventory)!
    put(hold, 'silicon', hold.capacity - i * 2.5)
  }
  for (let i = 0; i < 30; i++) sim.advance(sim.time.step)
  const copy = createSim((await decodeSave(await encodeSave(sim.save()))).save)
  const remaining = copy.world.get(ports[0], Trade)!.left
  expect(remaining).toBeGreaterThan(0)
  for (const session of [sim, copy]) {
    for (let i = 0; i < remaining + 3; i++) session.advance(session.time.step)
    expect(ports.every(port => !session.world.has(port, Trade))).toBe(true)
    const delivered = ports.map(port => amountOf(session.world.get(port, Inventory)!, 'metal'))
    const spilled = Array.from(session.world.query(Drop, Inventory), ([, , stock]) => amountOf(stock, 'metal')).sort((a, b) => a - b)
    expect(delivered).toEqual([0, 2.5])
    expect(spilled).toEqual([7.5, 10])
    expect([...delivered, ...spilled].reduce((sum, amount) => sum + amount)).toBe(20)
    session.destroy()
  }
})

test('рейс с подарком сохраняет дробный остаток и выключенный порт отклоняет отправку', () => {
  const sim = blank()
  const port = placeBuilding(sim.world, 'spaceport', 0, 0, 1)
  const yard = placeBuilding(sim.world, 'metalYard', 5, 0, 1)
  placeBuilding(sim.world, 'command', 30, 0, 2)
  addCredits(sim, 1, 100)
  addCredits(sim, 2, 0)
  offerAlliance(sim, 1, 2)
  offerAlliance(sim, 2, 1)
  sim.world.add(port, Off)
  expect(sendFerry(sim, 1, port, 2, 1, {})).toBe(false)
  expect(creditsOf(sim, 1)).toBe(100)
  sim.world.remove(port, Off)
  const stock = sim.world.get(yard, Inventory)!
  stock.items.metal = 0.6
  expect(sendFerry(sim, 1, port, 2, 0, { metal: 1 })).toBe(true)
  expect(stock.items.metal).toBe(0)
  const outbound = sim.world.get(port, Transfer)!
  expect(outbound.goods.metal).toBeCloseTo(0.6)
  outbound.left = 1
  ferry(sim)
  ferry(sim)
  const deposits = Array.from(sim.world.query(Drop, Inventory), ([, , stock]) => stock)
  expect(deposits).toHaveLength(1)
  expect(deposits[0].items.metal).toBeCloseTo(0.6)
})

test('точка вне карты сохраняет активное движение и прежнюю очередь', () => {
  const sim = blank()
  const unit = spawnUnit(sim, 'buggy', 1, 0, 0)
  expect(apply(sim, 1, { type: 'move', units: [unit], x: 10, y: 1 })).toBe(true)
  expect(apply(sim, 1, { type: 'move', units: [unit], x: 20, y: 1, queue: true })).toBe(true)
  for (const type of ['order', 'move'] as const) for (const queue of [true, false]) {
    expect(apply(sim, 1, { type, units: [unit], x: sim.bounds.right, y: 1, queue })).toBe(false)
  }
  expect(sim.world.get(unit, Path)?.goalX).toBe(10)
  expect(sim.world.get(unit, Orders)?.list).toHaveLength(1)
})

test('две симуляции на разных тиках сохраняют независимость отложенных групп и целей', () => {
  const sim = blank()
  const other = blank()
  const a = spawnUnit(sim, 'buggy', 1, -8, 0)
  const b = spawnUnit(sim, 'buggy', 1, 8, 0)
  const c = spawnUnit(other, 'buggy', 1, 0, 0)
  other.advance(other.time.step)
  apply(other, 1, { type: 'move', units: [c], x: 15, y: 0, queue: true })
  apply(sim, 1, { type: 'move', units: [a], x: -20, y: 0, queue: true })
  apply(other, 1, { type: 'move', units: [c], x: 20, y: 0, queue: true })
  apply(sim, 1, { type: 'move', units: [b], x: 20, y: 0, queue: true })
  sim.advance(sim.time.step)
  expect(sim.world.get(a, Path)?.goalX).toBe(-20)
  expect(sim.world.get(b, Path)?.goalX).toBe(20)
})

test('боевой приказ пехоте использует доступное подножие обрыва', () => {
  const sim = blank()
  setTile(sim.land, 2, 0, { terrain: Terrain.Rock, biome: 0, tier: 2, cliff: true })
  setTile(sim.land, 1, 0, { terrain: Terrain.Rock, biome: 0, tier: 1, cliff: false })
  const unit = spawnUnit(sim, 'infantry', 1, -3, 0)
  sim.send(1, { type: 'order', units: [unit], x: 1.5, y: 0.5 })
  sim.advance(sim.time.step)
  expect(sim.world.get(unit, Path)).toMatchObject({ goalX: 1, goalY: 0 })
})

test('загрузка возвращает вместимость улучшенного склада и космопорта вместе с содержимым', () => {
  const sim = blank()
  const ids = (['metalYard', 'spaceport'] as const).map((type, i) => {
    const entity = placeBuilding(sim.world, type, i * 6, 0, 1)
    sim.world.get(entity, Building)!.level = 2
    applyLevel(sim.world, entity)
    const inventory = sim.world.get(entity, Inventory)!
    inventory.items.metal = inventory.capacity - 10
    return entity
  })
  const resumed = createSim(sim.save())
  for (const entity of ids) {
    const original = sim.world.get(entity, Inventory)!
    expect(resumed.world.get(entity, Inventory)).toMatchObject({ capacity: original.capacity, items: original.items })
  }
})

test('отмена начатой машины возвращает переполнение на землю только один раз', () => {
  const sim = blank()
  const factory = placeBuilding(sim.world, 'factory', 0, 0, 1)
  const inventory = sim.world.get(factory, Inventory)!
  inventory.items.metal = 6
  addCredits(sim, 1, 2000)
  sim.send(1, { type: 'produce', producer: factory, unit: 'buggy' })
  sim.advance(sim.time.step)
  expect(inventory.items.metal).toBe(0)
  inventory.items.metal = inventory.capacity - 2
  expect(cancelUnit(sim, 1, factory)).toBe(true)
  expect(cancelUnit(sim, 1, factory)).toBe(false)
  expect(inventory.items.metal).toBe(inventory.capacity)
  expect(Array.from(sim.world.query(Drop, Inventory), ([, , stock]) => stock.items.metal)).toEqual([4])
})

test('локальный старт даёт MCV площадку для немедленного разворота на разных картах', () => {
  for (const seed of [0, 3, 10, 52, 177]) {
    const sim = createWorld({ generator: { ...DEFAULT_CONFIG, seed }, size: 256 }, 'play', DEFAULT_SETTINGS.battle)
    let mcv: Entity | undefined
    for (const [id, unit] of sim.world.query(Unit)) if (unit.type === 'mcv') mcv = id
    expect(mcv).toBeDefined()
    sim.send(1, { type: 'deploy', unit: mcv! })
    for (let tick = 0; tick < 140; tick++) sim.advance(sim.time.step)
    expect(sim.world.alive(mcv!)).toBe(false)
    expect(sim.world.count(Building)).toBe(1)
    sim.destroy()
  }
})

test('бойцы не преследуют по скрытым координатам цель точечного приказа, в том числе из очереди', () => {
  for (const queue of [false, true]) {
    const sim = blank()
    const fighter = spawnUnit(sim, 'infantry', 1, 0, 0)
    const enemy = spawnUnit(sim, 'truck', 2, 4, 0)
    if (queue) sim.send(1, { type: 'move', units: [fighter], x: -3, y: 0 })
    sim.send(1, { type: 'order', units: [fighter], x: 4.5, y: 0.5, queue })
    sim.advance(sim.time.step)
    if (queue) expect(sim.world.get(fighter, Orders)?.list).toHaveLength(1)
    else expect(sim.world.get(fighter, Armed)?.target).toBe(enemy)
    // Вне разведки враг сменил позицию. Погоня не должна получить эту новую точку.
    sim.world.set(enemy, Position, { x: 43.5, y: 43.5 })
    for (let i = 0; i < 80; i++) sim.advance(sim.time.step)
    expect(sim.vision.seesEntity(1, enemy)).toBe(false)
    expect(sim.world.get(fighter, Armed)?.target).toBe(-1)
    expect(sim.world.get(fighter, Position)!.x).toBeLessThan(5)
  }
})

test('отклонённая атака зенитки на землю сохраняет патруль и защиту новичка', () => {
  const sim = blank()
  sim.rules.protection = 1
  addCredits(sim, 1, 100)
  protect(sim, 1)
  const flak = spawnUnit(sim, 'flak', 1, 0, 0)
  const target = spawnUnit(sim, 'truck', 2, 2, 2)
  expect(apply(sim, 1, { type: 'patrol', units: [flak], points: [5, 0] })).toBe(true)
  expect(apply(sim, 1, { type: 'attack', units: [flak], target })).toBe(false)
  expect(protectionLeft(sim, 1)).toBeGreaterThan(0)
  expect(sim.world.get(flak, Tactics)?.patrol).toEqual([0, 0, 5, 0])
})

test('повтор серии приказов двух игроков даёт то же состояние при 30 и 120 кадрах в секунду', () => {
  const play = (fps: number) => {
    const sim = blank()
    let seed = 17
    const random = (limit: number) => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
      return Math.floor((seed / 2 ** 32) * limit)
    }
    const armies = [1, 2].map((player) => {
      const units: Entity[] = []
      for (let i = 0; i < 12; i++) units.push(spawnUnit(sim, i % 2 ? 'buggy' : 'infantry', player, (player === 1 ? -12 : 12) + (i % 3), Math.floor(i / 3)))
      return units
    })
    for (let second = 0; second < 60; second++) {
      for (const [index, army] of armies.entries()) {
        const units = army.filter(() => random(3) > 0)
        const x = random(30) - 15
        const y = random(20) - 10
        const action = random(4)
        if (action === 0) sim.send(index + 1, { type: 'stop', units })
        else sim.send(index + 1, { type: 'order', units, x, y, queue: action === 1 })
      }
      for (let frame = 0; frame < fps; frame++) sim.advance(1 / fps)
    }
    expect(sim.time.tick).toBe(1200)
    for (const [, pos] of sim.world.query(Position)) expect(Number.isFinite(pos.x) && Number.isFinite(pos.y)).toBe(true)
    return sim.save().world
  }
  expect(play(120)).toEqual(play(30))
})

test('сохранение во время марша сохраняет траектории и очерёдность столкновений смешанной группы', () => {
  const a = blank()
  const units: Entity[] = []
  for (let i = 0; i < 12; i++) units.push(spawnUnit(a, i % 2 ? 'buggy' : 'drone', 1, -12, -16 + i * 2))
  apply(a, 1, { type: 'move', units, x: 14, y: 4 })
  apply(a, 1, { type: 'move', units, x: 0, y: -4, queue: true })
  for (let tick = 0; tick < 50; tick++) a.advance(a.time.step)
  const b = createSim(a.save())
  for (let tick = 0; tick < 400; tick++) {
    a.advance(a.time.step)
    b.advance(b.time.step)
    if (tick % 20 === 19) {
      for (const entity of units) expect(b.world.get(entity, Position)).toEqual(a.world.get(entity, Position))
    }
  }
  expect(b.save().world).toEqual(a.save().world)
})

test('снимок сохраняет порядок после удаления, исключает скрытые id и восстанавливает журнал', () => {
  const mark = component('auditMark', { n: 1 })
  const original = new World()
  const ids = Array.from({ length: 5 }, () => original.spawn(mark))
  original.destroy(ids[0])
  const hidden = ids[2]
  const visible = original.snapshot([mark], (id) => id !== hidden)
  expect(visible.order?.[mark.key]).toEqual([ids[4], ids[1], ids[3]])
  const components = new Map([[mark.key, mark]])
  const mirror = new World()
  const loaded = new World()
  loaded.journal = (op) => mirror.replay(op, components)
  for (let i = 0; i < 10; i++) loaded.spawn(mark)
  loaded.restore(visible, [mark])
  loaded.journal = undefined
  for (const world of [loaded, mirror]) {
    expect(world.snapshot([mark])).toEqual(visible)
    expect(world.alive(hidden)).toBe(false)
    expect(Number(world.spawn(mark))).toBe(visible.next)
  }
})
