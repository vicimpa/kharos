import { World } from '@kharos/engine/ecs'
import { DEFAULT_CONFIG, tileKey } from '@kharos/engine/terrain'
import { expect, test } from 'bun:test'
import { type Sim, createSim } from '@kharos/sim'
import { BUILDINGS, placeBuilding } from '@kharos/sim/base'
import { Glare, Position } from '@kharos/sim/components'
import { spawnUnit } from '@kharos/sim/units'
import { buildingSight, createVision, unitSight } from '@kharos/sim/vision'
import { throughJson } from '../../fixtures/throughJson'
import { createHost } from '@kharos/session/host'
import { decodeServer } from '@kharos/session/protocol'
import { createReplica, type Replica } from '@kharos/session/replica'
import { TICK } from '../../fixtures/time'

const options = { generator: DEFAULT_CONFIG, size: 256 }

test('перекрывающиеся круги сохраняют порядок ячеек и слов при открытии и потере тайлов', () => {
  const world = new World()
  const vision = createVision(world, { left: 0, top: 0, right: 65, bottom: 1 }, () => 0)
  const light = (x: number) => world.spawn(Glare({ radius: 7, until: 1 }), Position({ x: x + 0.5, y: 0.5 }))
  const right = light(38)
  const left = light(14)
  light(26)
  // Сначала открыты тайлы 31–45, затем 7–21 и оставшийся промежуток 22–30.
  const field = vision.field(1)
  const revision = field.changed
  expect([...vision.seenCells(1, 8)]).toEqual([3, 4, 5, 0, 1, 2].map(x => tileKey(x, 0)))
  world.set(right, Position, { x: 59.5 })
  world.set(left, Position, { x: 0.5 })
  vision.refresh(1)
  // Новый обзор состоит из 52–64, 0–7 и 19–33. В обоих полных словах часть тайлов закрылась.
  expect(vision.sightSince(1, revision)?.words).toEqual([1, 0xfff00003, 2, 1, 0, 0xfff800ff])
  expect([...vision.seenCells(1, 8)]).toEqual([6, 7, 8, 0, 2, 3, 4].map(x => tileKey(x, 0)))
  const changed: number[] = []
  expect(vision.changedTiles(1, revision, x => changed.push(x))).toBe(true)
  const range = (start: number, end: number) => Array.from({ length: end - start + 1 }, (_, i) => start + i)
  expect(changed).toEqual([...range(34, 45), ...range(52, 64), ...range(0, 6), ...range(8, 18)])
  expect(vision.map(1)).toEqual([0, 46, 6, 13])
  vision.refresh(1)
  expect(field.changed).toBe(revision + 1)
})

test('реплика видит ячейки в порядке тайлов, даже когда одно слово охватывает несколько строк', () => {
  const bounds = { left: -5, top: -3, right: 6, bottom: 3 }
  const vision = createVision(new World(), bounds, () => 0, true, 'replica')
  vision.receiveSight(1, { words: [0, 0x80000007, 1, 0xf0ffaffc, 2, 3] })
  for (const size of [1, 3, 8, 16]) {
    const expected = new Set<number>()
    for (let y = bounds.top; y < bounds.bottom; y++) {
      for (let x = bounds.left; x < bounds.right; x++) {
        if (vision.sees(1, x, y)) expected.add(tileKey(Math.floor(x / size), Math.floor(y / size)))
      }
    }
    expect([...vision.seenCells(1, size)]).toEqual([...expected])
  }
})

test('карта разведки объединяет отрезки через границы слов и строк, без хвоста последнего слова', () => {
  const sim = createSim({ ...options, size: 35, height: 3 })
  try {
    const { vision } = sim
    // У первого игрока открыты тайлы 0, 31–63 и 96–104. У второго границы точно между словами.
    const runs = [[0, 1, 30, 33, 32, 9], [32, 32, 41], [105], [0, 105], [104, 1]]
    for (const [i, map] of runs.entries()) {
      vision.explore(i + 1, map)
      expect(vision.map(i + 1)).toEqual(map)
    }
    const saved = sim.save()
    vision.explore(1, [0, 105])
    expect(vision.map(1)).toEqual([0, 105])
    expect(saved.explored?.[1]).toEqual(runs[0])
    expect(vision.map(2)).toEqual(runs[1])
  } finally { sim.destroy() }
})

test('карта разведки сохраняет чередование на каждом бите двух полных слов', () => {
  const sim = createSim({ ...options, size: 32, height: 2 })
  try {
    const alternating = Array(64).fill(1)
    sim.vision.explore(1, alternating)
    sim.vision.explore(2, [0, ...alternating])
    expect(sim.vision.map(1)).toEqual(alternating)
    expect(sim.vision.map(2)).toEqual([0, ...alternating])
  } finally { sim.destroy() }
})

test('реплика применяет обзор и сущности одного кадра, даже когда положение разведчика сглаживается', () => {
  const sim = createSim(options)
  const scout = spawnUnit(sim, 'infantry', 1, -60, 0)
  const host = createHost(sim, 1)
  let replica!: Replica
  let sightPackets = 0
  host.join(data => {
    const message = decodeServer(data)
    if (message.type === 'welcome') replica = createReplica(message, () => {}, () => {})
    else {
      if (message.type === 'delta' && message.sight) sightPackets++
      replica.receive(message)
    }
  })
  replica.advance(0)
  expect(replica.vision.sees(1, -60, 0)).toBe(true)
  host.advance(TICK * 5)
  replica.advance(0)
  expect(sightPackets).toBe(1)
  sim.world.set(scout, Position, { x: 60, y: 0 })
  host.advance(TICK * 5)
  expect(sim.vision.sees(1, 60, 0)).toBe(true)
  expect(replica.vision.sees(1, 60, 0)).toBe(false)
  replica.advance(0)
  expect(replica.vision.cells(1).cells).toEqual(sim.vision.cells(1).cells)
  expect(replica.vision.explored(1, -60, 0)).toBe(true)
  // Положение в реплике может запаздывать на несколько кадров и само по себе обзор не даёт.
  replica.receive({ type: 'delta', tick: sim.time.tick + 1, set: [], unset: [], remove: [], motion: [scout, 0, 0, 0, 0] })
  replica.advance(0)
  expect(replica.world.get(scout, Position)?.x).toBe(0)
  host.advance(TICK * 5)
  replica.advance(0)
  expect(replica.vision.sees(1, 0, 0)).toBe(false)
  expect(sightPackets).toBe(2)
})

test('догоняющий кадр восстанавливает разведанное между двумя полученными обзорами', () => {
  const sim = createSim({ ...options, size: 143, height: 83 })
  const scout = spawnUnit(sim, 'infantry', 1, -50, 0)
  const replica = createReplica({ type: 'welcome', options: sim.options, player: 1, step: TICK }, () => {}, () => {})
  const { vision } = sim
  const initial = vision.sightSince(1)!
  const deliver = (sight: typeof initial) => {
    replica.receive({ type: 'delta', tick: sim.time.tick, set: [], unset: [], remove: [], motion: [], sight })
    replica.advance(0)
  }
  deliver(initial)
  const revision = vision.field(1).changed
  for (const x of [0, 50]) {
    sim.world.set(scout, Position, { x, y: 0 })
    sim.advance(TICK * 5)
  }
  const catchup = vision.sightSince(1, revision)!
  deliver(catchup)
  expect(replica.vision.sees(1, 0, 0)).toBe(false)
  expect(replica.vision.explored(1, 0, 0)).toBe(true)
  expect(replica.vision.cells(1).cells).toEqual(vision.cells(1).cells)
  expect(replica.vision.seenCells(1, 16)).toEqual(vision.seenCells(1, 16))
})

test('разница обзора включает открытые и потерянные тайлы, при пропуске ревизии нужен полный обход', () => {
  const sim = createSim({ ...options, size: 143, height: 83 })
  try {
    const scout = spawnUnit(sim, 'infantry', 1, -50, -8)
    const { vision } = sim
    const field = vision.field(1)
    const revision = field.changed
    const before = vision.cells(1).cells.slice()
    sim.world.set(scout, Position, { x: 50, y: 8 })
    vision.refresh(1)
    const after = vision.cells(1).cells
    const expected = new Set<number>()
    for (let i = 0; i < before.length; i++) {
      if (before[i] === after[i]) continue
      const x = i % 143 + sim.bounds.left
      const y = Math.floor(i / 143) + sim.bounds.top
      expected.add(tileKey(x, y))
    }
    const changed: number[] = []
    const record = (x: number, y: number) => changed.push(tileKey(x, y))
    expect(vision.changedTiles(1, revision, record)).toBe(true)
    expect(new Set(changed)).toEqual(expected)
    expect(changed).toHaveLength(expected.size)
    changed.length = 0
    expect(vision.changedTiles(1, field.changed, record)).toBe(true)
    expect(changed).toBeEmpty()
    sim.world.set(scout, Position, { x: 0, y: 0 })
    vision.refresh(1)
    expect(vision.changedTiles(1, revision, record)).toBe(false)
    expect(changed).toBeEmpty()
  } finally { sim.destroy() }
})

test('битовый обзор передаёт границы изменённых тайлов, а разведка остаётся после ухода юнита', () => {
  const sim = createSim(options)
  const scout = spawnUnit(sim, 'infantry', 1, 0, 0)
  const field = sim.vision.field(1)
  const revision = field.changed
  const at = (x: number, y: number) => (y - sim.bounds.top) * options.size + x - sim.bounds.left
  expect(field.at(at(0, 0))).toBe(2)
  expect(field.dirtySince(revision)).toBeNull()
  sim.world.set(scout, Position, { x: 30, y: 0 })
  for (let i = 0; i < 5; i++) sim.advance(TICK)
  expect(field.at(at(0, 0))).toBe(1)
  expect(field.at(at(30, 0))).toBe(2)
  const dirty = field.dirtySince(revision)!
  expect(dirty.left).toBeLessThanOrEqual(0)
  expect(dirty.right).toBeGreaterThan(30)
  expect(dirty.right - dirty.left).toBeLessThan(50)
  expect(sim.vision.cells(1).cells[at(0, 0)]).toBe(1)
})

test('обзор: разведчик видит дальше пехоты, стрелок — дальше своего оружия, радар — дальше всех зданий', () => {
  expect(unitSight('buggy')).toBeGreaterThan(unitSight('infantry'))
  expect(unitSight('lancer')).toBeGreaterThan(7.5)
  expect(buildingSight('radar')).toBeGreaterThan(buildingSight('command'))
  expect(buildingSight('command', true)).toBeLessThan(buildingSight('command'))
})

test('игрок видит вокруг своих юнитов, а ушедший юнит оставляет за собой разведанное, но не видимое', () => {
  const sim = createSim(options)
  const scout = spawnUnit(sim, 'infantry', 1, 0, 0)
  const sight = unitSight('infantry')
  expect(sim.vision.sees(1, 0, 0)).toBe(true)
  expect(sim.vision.sees(1, sight - 1, 0)).toBe(true)
  expect(sim.vision.sees(1, sight + 2, 0)).toBe(false)
  expect(sim.vision.explored(1, 30, 30)).toBe(false)
  // Другой игрок здесь ничего не видит.
  expect(sim.vision.sees(2, 0, 0)).toBe(false)

  sim.world.get(scout, Position)!.x = 40
  // Обзор пересчитывается раз в несколько тиков, системой vision в конце тика.
  for (let i = 0; i < 5; i++) sim.advance(TICK)
  expect(sim.vision.sees(1, 0, 0)).toBe(false)
  expect(sim.vision.explored(1, 0, 0)).toBe(true)
  expect(sim.vision.sees(1, 40, 0)).toBe(true)
})

test('чужое видно, только пока оно в обзоре: здание — хотя бы краем основания', () => {
  const sim: Sim = createSim(options)
  spawnUnit(sim, 'infantry', 1, 0, 0)
  const sight = unitSight('infantry')
  const near = spawnUnit(sim, 'tank', 2, 3, 0)
  const far = spawnUnit(sim, 'tank', 2, 0, 30)
  // Край склада металла — в обзоре, его середина — нет.
  const edge = placeBuilding(sim.world, 'metalYard', Math.floor(sight) - 1, -1, 2)
  expect(BUILDINGS.metalYard.width).toBeGreaterThan(1)
  sim.advance(TICK)
  expect(sim.vision.seesEntity(1, near)).toBe(true)
  expect(sim.vision.seesEntity(1, far)).toBe(false)
  expect(sim.vision.seesEntity(1, edge)).toBe(true)
  // Своё видно всегда.
  expect(sim.vision.seesEntity(2, far)).toBe(true)
})

test('разведанное переживает сохранение, а видимое — нет: после загрузки видно только то, что видят юниты', () => {
  const sim = createSim(options)
  const scout = spawnUnit(sim, 'infantry', 1, 0, 0)
  sim.advance(TICK)
  sim.world.get(scout, Position)!.x = 60
  sim.advance(TICK)
  expect(sim.vision.explored(1, 0, 0)).toBe(true)

  const loaded = createSim(throughJson(sim.save()))
  expect(loaded.vision.explored(1, 0, 0)).toBe(true)
  expect(loaded.vision.sees(1, 0, 0)).toBe(false)
  expect(loaded.vision.sees(1, 60, 0)).toBe(true)
  expect(loaded.vision.explored(1, -60, 0)).toBe(false)
})

test('без тумана войны видно всё, и параметр переживает сохранение', () => {
  const sim = createSim({ ...options, fog: false })
  spawnUnit(sim, 'infantry', 1, 0, 0)
  const far = spawnUnit(sim, 'tank', 2, 0, 80)
  sim.advance(TICK)
  expect(sim.vision.sees(1, 100, -100)).toBe(true)
  expect(sim.vision.seesEntity(1, far)).toBe(true)
  // У игрока, у которого на карте ничего нет, — тоже.
  expect(sim.vision.sees(3, 0, 0)).toBe(true)
  expect(sim.vision.map(3)).toEqual([0, options.size ** 2])
  expect(sim.vision.players()).toContain(3)
  expect(createSim(throughJson(sim.save())).vision.sees(1, 100, -100)).toBe(true)
  expect(createSim(options).options.fog).toBeUndefined()
})

test('обзор нескольких игроков обновляется в разные тики и укладывается в один цикл', () => {
  const sim = createSim(options)
  for (let player = 3; player <= 20; player++) placeBuilding(sim.world, 'wall', -100 + player * 5, 65, player)
  const first = spawnUnit(sim, 'infantry', 1, -70, 0)
  const second = spawnUnit(sim, 'infantry', 2, 70, 0)
  expect(sim.vision.sees(1, -70, 0)).toBe(true)
  expect(sim.vision.sees(2, 70, 0)).toBe(true)
  sim.world.get(first, Position)!.x = -40
  sim.world.get(second, Position)!.x = 40
  const updated = [0, 0]
  for (let tick = 1; tick <= 5; tick++) {
    sim.advance(TICK)
    if (!updated[0] && sim.vision.sees(1, -40, 0)) updated[0] = tick
    if (!updated[1] && sim.vision.sees(2, 40, 0)) updated[1] = tick
  }
  expect(updated[1]).toBeGreaterThan(0)
  expect(updated[0]).toBeGreaterThan(0)
  expect(updated[0]).not.toBe(updated[1])
})
