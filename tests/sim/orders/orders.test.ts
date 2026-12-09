import { expect, test } from 'bun:test'
import type { Entity } from '@kharos/engine/ecs'
import { DEFAULT_CONFIG, Terrain, isCliffFoot, terrainAt } from '@kharos/engine/terrain'
import { type Sim, createSim } from '@kharos/sim'
import { CORE, placeBuilding, siteAt } from '@kharos/sim/base'
import { turretsOf } from '@kharos/sim/combat'
import { Armed, Building, Builds, Converting, Deploys, Fetch, Hauler, Orders, Owner, Path, Position, Producer, Site, Tactics, Unit } from '@kharos/sim/components'
import { ORDERS_LIMIT, apply } from '@kharos/sim/orders'
import { saveDeposits } from '@kharos/sim/terrain'
import { spawnStartingUnits, spawnUnit } from '@kharos/sim/units'
import { addBuilders } from '../../fixtures/world'
import { TICK, seconds } from '../../fixtures/time'

const options = { generator: DEFAULT_CONFIG, size: 1024, rules: { techTree: false } }

function unitsOf(sim: Sim, type: string) {
  const found: Entity[] = []
  for (const [entity, unit] of sim.world.query(Unit)) if (unit.type === type) found.push(entity)
  return found
}

test('приказы одного тика делят места по слоям и учитывают, кто уже получил путь', () => {
  const sim = createSim({ generator: { ...DEFAULT_CONFIG, blank: true }, size: 64 }, {
    systems: list => list.filter(([name]) => name === 'commands'),
  })
  try {
    const { world } = sim
    const foot = spawnUnit(sim, 'infantry', 1, -14, 0)
    const air = spawnUnit(sim, 'drone', 1, -14, 0)
    const carrier = spawnUnit(sim, 'carrier', 1, -16, 0)
    const next = spawnUnit(sim, 'tank', 1, -18, 0)
    const blocker = spawnUnit(sim, 'tank', 1, -1.25, 0)
    const enemy = spawnUnit(sim, 'infantry', 2, 20, 0)
    world.add(foot, Path({ points: [5, 5], tries: 3, stuck: true, slot: true, near: 4, interaction: true }))
    const gunners = [foot, ...turretsOf(sim, carrier)].filter(entity => world.has(entity, Armed))
    expect(gunners).toContain(foot)
    expect(gunners.length).toBeGreaterThan(1)
    for (const entity of gunners) world.set(entity, Armed, { target: enemy, chase: true, ordered: true })
    sim.send(2, { type: 'move', units: [enemy], x: 8, y: 8, queue: true })
    sim.send(1, { type: 'move', units: [foot], x: 4, y: 4, queue: true })
    // У центра хватило бы места пехоте, но радиус всей наземной группы задаёт носитель.
    sim.send(1, { type: 'move', units: [foot, air, enemy, foot, carrier], x: 0, y: 0 })
    sim.send(1, { type: 'move', units: [blocker], x: 10, y: 0 })
    sim.send(1, { type: 'move', units: [next], x: 0, y: 0 })
    sim.send(1, { type: 'move', units: [next], x: 12, y: 0, queue: true })
    sim.advance(TICK)
    expect(world.get(foot, Path)).toEqual(Path.create({ points: [-1.5, -1.5], goalX: -2, goalY: -2, direct: true }))
    expect(world.get(carrier, Path)).toMatchObject({ goalX: 0, goalY: -2, direct: true })
    expect(world.get(air, Path)).toMatchObject({ goalX: 0, goalY: 0, direct: false })
    expect(world.get(next, Path)).toMatchObject({ goalX: 0, goalY: 0, direct: true })
    expect(world.has(enemy, Path)).toBe(false)
    expect(world.get(enemy, Orders)!.list).toHaveLength(1)
    expect(world.get(foot, Orders)!.list).toBeEmpty()
    expect(world.get(next, Orders)!.list.map(order => order.command)).toMatchObject([{ type: 'move', x: 12 }])
    for (const entity of gunners) expect(world.get(entity, Armed)).toMatchObject({ target: -1, chase: false, ordered: false })
  } finally { sim.destroy() }
})

test('приказ идти из очереди отменяет только своё ожидающее развёртывание и сохраняет следующий приказ', () => {
  const sim = createSim({ generator: { ...DEFAULT_CONFIG, blank: true }, size: 64 })
  try {
    const { world } = sim
    const own = spawnUnit(sim, 'mcv', 1, -8, 0)
    const busy = spawnUnit(sim, 'mcv', 1, -12, 0)
    const foreign = spawnUnit(sim, 'mcv', 2, -16, 0)
    for (const id of [own, busy, foreign]) world.add(id, Deploys({ x: 8, y: 8 }))
    world.add(busy, Converting({ left: 3, total: 4 }))
    expect(apply(sim, 1, { type: 'move', units: [own], x: 6, y: 6, queue: true })).toBe(true)
    expect(apply(sim, 1, { type: 'move', units: [own, busy, foreign], x: 4, y: 4 }, 'queue')).toBe(true)
    expect(world.has(own, Deploys)).toBe(false)
    expect(world.has(busy, Deploys)).toBe(true)
    expect(world.has(foreign, Deploys)).toBe(true)
    expect(world.get(own, Orders)!.list).toMatchObject([{ command: { x: 6, y: 6 } }])
  } finally { sim.destroy() }
})

test('приказ в обходе мира отменяет развёртывание, ещё ожидающее добавления', () => {
  const sim = createSim({ generator: { ...DEFAULT_CONFIG, blank: true }, size: 64 })
  try {
    const { world } = sim
    const mcv = spawnUnit(sim, 'mcv', 1, -8, 0)
    world.batch([Unit], id => {
      if (id !== mcv) return
      world.add(mcv, Deploys({ x: 8, y: 8 }))
      expect(world.count(Deploys)).toBe(0)
      expect(apply(sim, 1, { type: 'move', units: [mcv], x: 4, y: 4 })).toBe(true)
    })
    expect(world.has(mcv, Deploys)).toBe(false)
    expect(world.get(mcv, Path)).toMatchObject({ goalX: 4, goalY: 4 })
  } finally { sim.destroy() }
})

test('при смене работы в смешанной группе поход запоминает место каждого бойца, включая носителя', () => {
  const sim = createSim({ generator: { ...DEFAULT_CONFIG, blank: true }, size: 64 })
  try {
    const { world } = sim
    const foot = spawnUnit(sim, 'infantry', 1, -8, 0)
    const carrier = spawnUnit(sim, 'carrier', 1, -12, 0)
    const builder = spawnUnit(sim, 'builder', 1, -14, 0)
    const truck = spawnUnit(sim, 'truck', 1, -16, 0)
    const guard = spawnUnit(sim, 'infantry', 1, -18, 0)
    world.add(builder, Builds({ site: 120 }))
    world.add(builder, Fetch({ from: 118, to: 120 }))
    world.set(truck, Hauler, { mine: 117, from: 117, to: 118, amount: 5 })
    for (const id of [foot, carrier, builder]) world.add(id, Tactics({ stance: 'aggressive', patrol: [1, 2, 3, 4], leg: 1 }))
    world.add(guard, Tactics({ stance: 'hold', away: true }))
    const units = [foot, carrier, builder, truck, guard]
    expect(apply(sim, 1, { type: 'move', units, x: 4, y: 4 })).toBe(true)
    expect(world.has(builder, Builds)).toBe(false)
    expect(world.has(builder, Fetch)).toBe(false)
    expect(world.get(truck, Hauler)).toMatchObject({ mine: -1, from: -1, to: -1, amount: 0 })
    expect(world.has(truck, Tactics)).toBe(false)
    expect(world.get(guard, Tactics)).toMatchObject({ stance: 'hold', away: false, march: false })
    expect(world.get(builder, Tactics)).toMatchObject({ stance: 'aggressive', march: false, patrol: [] })
    for (const id of [foot, carrier]) {
      const path = world.get(id, Path)!
      expect(world.get(id, Tactics)).toMatchObject({
        stance: 'aggressive', patrol: [], leg: 0, away: true, march: true, homeX: path.goalX, homeY: path.goalY,
      })
    }
  } finally { sim.destroy() }
})

test('остановка снимает путь и очередь только у своих юнитов', () => {
  const sim = createSim(options)
  const own = spawnUnit(sim, 'infantry', 1, 0, 0)
  const foe = spawnUnit(sim, 'infantry', 2, 5, 5)
  for (const [player, unit] of [[1, own], [2, foe]] as const) {
    expect(apply(sim, player, { type: 'move', units: [unit], x: 30, y: 30 })).toBe(true)
    expect(apply(sim, player, { type: 'move', units: [unit], x: 40, y: 40, queue: true })).toBe(true)
  }
  expect(apply(sim, 1, { type: 'stop', units: [foe] })).toBe(false)
  expect(apply(sim, 1, { type: 'stop', units: [own, foe, own] })).toBe(true)
  expect(sim.world.has(own, Path)).toBe(false)
  expect(sim.world.get(own, Orders)?.list).toEqual([])
  expect(sim.world.has(foe, Path)).toBe(true)
  expect(sim.world.get(foe, Orders)?.list).toHaveLength(1)
})

function coreOf(sim: Sim) {
  for (const [entity, building, owner] of sim.world.query(Building, Owner)) {
    if (building.type === CORE && owner.player === 1) return entity
  }
  throw new Error('Главного здания нет')
}

/** Сторона квадрата сплошной скалы, на котором ставится тестовая база. */
const PLATEAU = 12

/** Симуляция, где игрок 1 уже развернул главное здание на просторной скале; рядом два строителя и место под генератор. */
function start() {
  const sim = createSim(options)
  const rock = (x: number, y: number) => {
    for (let tileY = y; tileY < y + PLATEAU; tileY++) {
      for (let tileX = x; tileX < x + PLATEAU; tileX++) {
        if (terrainAt(sim.land, tileX, tileY) !== Terrain.Rock || isCliffFoot(sim.land, tileX, tileY)) return false
      }
    }
    return true
  }
  for (let y = 0; y < 400; y++) {
    for (let x = 0; x < 400; x++) {
      if (!rock(x, y)) continue
      spawnStartingUnits(sim, 1, x + 2, y + 2)
      addBuilders(sim, 1, x + 2, y + 2)
      sim.send(1, { type: 'deploy', unit: unitsOf(sim, 'mcv')[0] })
      seconds(sim, 6)
      return { sim, core: coreOf(sim), builders: unitsOf(sim, 'builder'), site: { x: x + 7, y: y + 4 } }
    }
  }
  throw new Error('В мире не нашлось места под базу')
}

/** Первые count юнитов игрока, кроме MCV. */
function squad(sim: Sim, count: number) {
  const units: Entity[] = []
  for (const [entity, unit] of sim.world.query(Unit)) if (unit.type !== 'mcv' && units.length < count) units.push(entity)
  return units
}

test('Shift+ПКМ: точки по очереди, приказ без Shift забывает очередь', () => {
  const { sim, site } = start()
  const units = squad(sim, 2)
  const position = (entity: Entity) => sim.world.get(entity, Position)!
  sim.send(1, { type: 'move', units, x: site.x, y: site.y })
  sim.send(1, { type: 'move', units, x: site.x + 4, y: site.y + 5, queue: true })
  seconds(sim, 0.2)
  expect(sim.world.get(units[0], Orders)!.list.length).toBe(1)
  seconds(sim, 20)
  expect(sim.world.get(units[0], Orders)!.list.length).toBe(0)
  for (const entity of units) expect(Math.hypot(position(entity).x - site.x - 4, position(entity).y - site.y - 5)).toBeLessThan(3)

  sim.send(1, { type: 'move', units, x: site.x, y: site.y })
  sim.send(1, { type: 'move', units, x: site.x + 4, y: site.y, queue: true })
  seconds(sim, 0.2)
  sim.send(1, { type: 'move', units, x: site.x + 1, y: site.y + 1 })
  seconds(sim, 0.2)
  expect(sim.world.get(units[0], Orders)!.list.length).toBe(0)
})

test('приказ группы ждёт всех: пока один едет, никто не берёт следующий', () => {
  const { sim, site } = start()
  const [a, b] = squad(sim, 2)
  // b занят своим путём — a стоит и ждёт.
  sim.send(1, { type: 'move', units: [b], x: site.x + 6, y: site.y + 6 })
  sim.send(1, { type: 'move', units: [a, b], x: site.x + 4, y: site.y + 5, queue: true })
  seconds(sim, 0.1)
  expect(sim.world.has(b, Path)).toBe(true)
  expect(sim.world.has(a, Path)).toBe(false)
})

test('после отмены общей стройки каждый строитель продолжает собственную очередь', () => {
  const { sim, builders: [first, second], site } = start()
  expect(apply(sim, 1, { type: 'build', building: 'generator', ...site, builders: [] })).toBe(true)
  const building = siteAt(sim, site.x, site.y)!
  sim.send(1, { type: 'assist', units: [first, second], site: building, queue: true })
  const destinations = [[first, site.x + 5], [second, site.x + 1]] as const
  const y = site.y + 6
  for (const [unit, x] of destinations) sim.send(1, { type: 'move', units: [unit], x, y, queue: true })
  sim.send(1, { type: 'cancelBuild', site: building })
  sim.advance(TICK)
  expect(sim.world.alive(building)).toBe(false)
  for (const [unit, x] of destinations) {
    const orders = sim.world.get(unit, Orders)!.list
    expect(orders).toHaveLength(1)
    expect(orders[0].command).toMatchObject({ type: 'move', x, y })
  }
  seconds(sim, 20)
  for (const [unit, x] of destinations) {
    const position = sim.world.get(unit, Position)!
    expect(sim.world.get(unit, Orders)!.list).toBeEmpty()
    expect(Math.hypot(position.x - x, position.y - y)).toBeLessThan(2)
  }
})

test('очередь построек: стройка закладывается сразу, строитель берётся за неё, закончив прежнее', () => {
  const { sim, builders, site } = start()
  const [builder] = builders
  sim.send(1, { type: 'move', units: [builder], x: site.x + 3, y: site.y + 6 })
  sim.send(1, { type: 'build', building: 'generator', x: site.x, y: site.y, builders: [builder], queue: true })
  seconds(sim, 0.1)
  const placed = siteAt(sim, site.x, site.y)
  expect(placed).toBeDefined()
  expect(sim.world.has(builder, Builds)).toBe(false)
  expect(sim.world.get(builder, Orders)!.list[0].command).toMatchObject({ type: 'assist', site: placed })
  seconds(sim, 20)
  expect(sim.world.get(builder, Builds)?.site ?? (sim.world.has(placed!, Site) ? -1 : placed)).toBe(placed!)
})

test('стройка из меню: строитель на своей стройке берёт новую в очередь, а ПКМ по ней — бросает всё и идёт', () => {
  const { sim, builders, site } = start()
  const [builder] = builders
  sim.send(1, { type: 'build', building: 'generator', x: site.x, y: site.y, builders: [builder] })
  seconds(sim, 0.1)
  const first = siteAt(sim, site.x, site.y)!
  expect(sim.world.get(builder, Builds)?.site).toBe(first)

  sim.send(1, { type: 'build', building: 'generator', x: site.x, y: site.y + 3, builders: [builder] })
  seconds(sim, 0.1)
  const second = siteAt(sim, site.x, site.y + 3)!
  expect(second).toBeDefined()
  expect(sim.world.get(builder, Builds)?.site).toBe(first)
  expect(sim.world.get(builder, Orders)!.list[0].command).toMatchObject({ type: 'assist', site: second })

  sim.send(1, { type: 'assist', units: [builder], site: second })
  seconds(sim, 0.1)
  expect(sim.world.get(builder, Builds)?.site).toBe(second)
  expect(sim.world.get(builder, Orders)!.list.length).toBe(0)
})

test('негодный приказ очередь не стирает; принятый — стирает', () => {
  const { sim, site } = start()
  const units = squad(sim, 2)
  sim.send(1, { type: 'move', units, x: site.x, y: site.y })
  sim.send(1, { type: 'move', units, x: site.x + 4, y: site.y, queue: true })
  seconds(sim, 0.1)
  // Атаковать некого: цели нет.
  sim.send(1, { type: 'attack', units, target: 999999 })
  seconds(sim, 0.1)
  expect(sim.world.get(units[0], Orders)!.list.length).toBe(1)
})

test('очередь приказов ограничена, а приказ в ней не хранит список юнитов', () => {
  const { sim, site } = start()
  const units = squad(sim, 2)
  sim.send(1, { type: 'move', units, x: site.x, y: site.y })
  for (let i = 0; i < ORDERS_LIMIT + 10; i++) sim.send(1, { type: 'move', units, x: site.x + (i % 4), y: site.y, queue: true })
  seconds(sim, 0.1)
  const list = sim.world.get(units[0], Orders)!.list
  expect(list.length).toBe(ORDERS_LIMIT)
  expect((list[0].command as { units: number[] }).units).toEqual([])
  // Взятый из очереди приказ получает всю группу.
  sim.send(1, { type: 'move', units, x: site.x + 1, y: site.y + 1 })
  sim.send(1, { type: 'move', units, x: site.x + 4, y: site.y + 5, queue: true })
  seconds(sim, 20)
  for (const entity of units) expect(Math.hypot(sim.world.get(entity, Position)!.x - site.x - 4, sim.world.get(entity, Position)!.y - site.y - 5)).toBeLessThan(3)
})

test('координаты команд проверяются на границы карты: точка сбора, патруль', () => {
  const { sim, core } = start()
  const units = squad(sim, 1)
  const cells = () => saveDeposits(sim.deposits).cells.length
  const before = cells()
  const { right, bottom } = sim.bounds
  for (const [x, y] of [[NaN, 0], [0.5, 1], [right + 100, 0], [0, bottom + 5000], [1e9, -1e9]]) {
    sim.send(1, { type: 'rally', building: core, x, y })
  }
  sim.send(1, { type: 'patrol', units, points: [right + 10, 0, 1e9, 1e9] })
  seconds(sim, 0.1)
  expect(cells()).toBe(before)
  expect(sim.world.get(core, Producer)!.rally).not.toEqual([right + 100, 0])
  expect(sim.world.get(units[0], Tactics)?.patrol ?? []).toEqual([])
})

test('мусор в полях команды не роняет тик: команда отбрасывается, и сразу, и из очереди', () => {
  const { sim, builders } = start()
  // Объект без рабочих toString и valueOf бросает при приведении к числу — так упал живой сервер.
  const junk = JSON.parse('{"toString":0,"valueOf":0}')
  for (const type of ['move', 'build', 'rally', 'sell', 'patrol', 'pave']) {
    for (const queue of [false, true]) {
      sim.send(1, { type, queue, units: builders, builders, x: junk, y: junk, points: [junk, junk], tiles: [junk, junk], building: junk, port: junk, amount: junk, resource: junk, kind: junk } as never)
    }
  }
  expect(() => seconds(sim, 2)).not.toThrow()
})

test('приказ точкой строителю: по своей стройке — строить, мимо неё — идти', () => {
  const { sim, builders: [first, second], site } = start()
  sim.send(1, { type: 'build', building: 'generator', x: site.x, y: site.y, builders: [first] })
  sim.advance(TICK)
  const placed = siteAt(sim, site.x, site.y)!
  expect(placed).toBeDefined()
  sim.send(1, { type: 'order', units: [second], x: site.x + 0.5, y: site.y + 0.5 })
  sim.advance(TICK)
  expect(sim.world.get(second, Builds)).toMatchObject({ site: placed, ordered: true })
  sim.send(1, { type: 'order', units: [second], x: site.x + 6.5, y: site.y + 6.5 })
  sim.advance(TICK)
  expect(sim.world.has(second, Builds)).toBe(false)
  expect(sim.world.get(second, Path)).toMatchObject({ goalX: site.x + 6, goalY: site.y + 6 })
})

test('стройка с Shift не задерживается из-за очереди выбранной машины сопровождения', () => {
  const { sim, builders: [builder], site } = start()
  const escort = unitsOf(sim, 'buggy')[0]
  sim.send(1, { type: 'move', units: [escort], x: site.x + 6, y: site.y + 8 })
  sim.send(1, { type: 'build', building: 'generator', ...site, builders: [builder, escort], queue: true })
  sim.advance(TICK)
  const placed = siteAt(sim, site.x, site.y)!
  expect(placed).toBeDefined()
  expect(sim.world.get(builder, Builds)?.site).toBe(placed)
  expect(sim.world.get(escort, Orders)?.list ?? []).toBeEmpty()
})

test('разбор смешанной группой сохраняет очередь движения грузовика', () => {
  const sim = createSim({ generator: { ...DEFAULT_CONFIG, blank: true }, size: 64 })
  const building = placeBuilding(sim.world, 'generator', 0, 0, 1)
  const builder = spawnUnit(sim, 'builder', 1, 0, 4)
  const truck = spawnUnit(sim, 'truck', 1, 4, 4)
  sim.send(1, { type: 'move', units: [truck], x: 8, y: 4 })
  sim.send(1, { type: 'move', units: [truck], x: 8, y: 12, queue: true })
  sim.send(1, { type: 'demolish', building, builders: [builder, truck] })
  seconds(sim, 15)
  expect(sim.world.alive(building)).toBe(false)
  expect(sim.world.get(truck, Position)).toMatchObject({ x: 8.5, y: 12.5 })
})
