import { expect, test } from 'bun:test'
import { DEFAULT_SETTINGS } from '@kharos/shared/settings'
import { BUILDINGS, Position, buildingSight, createSim, unitSight, type Sim } from '@kharos/sim-ts'
import { placeBuilding } from '@kharos/sim-ts/buildings'
import { spawnUnit } from '@kharos/sim-ts/units'
import { throughJson } from './throughJson'
import { createHost } from '@kharos/host'
import { decodeServer } from '@kharos/protocol'
import { createReplica, type Replica } from '@kharos/client/net/replica'

const options = { generator: DEFAULT_SETTINGS.generator, size: 256 }
const TICK = 1 / 20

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
  replica.world.set(scout, Position, { x: 0, y: 0 })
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
  replica.vision.receiveSight(1, initial)
  const revision = vision.field(1).changed
  for (const x of [0, 50]) {
    sim.world.set(scout, Position, { x, y: 0 })
    sim.advance(TICK * 5)
  }
  const catchup = vision.sightSince(1, revision)!
  replica.vision.receiveSight(1, catchup)
  expect(replica.vision.sees(1, 0, 0)).toBe(false)
  expect(replica.vision.explored(1, 0, 0)).toBe(true)
  expect(replica.vision.cells(1).cells).toEqual(vision.cells(1).cells)
  expect(replica.vision.seenCells(1, 16)).toEqual(vision.seenCells(1, 16))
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
  expect(createSim(throughJson(sim.save())).vision.sees(1, 100, -100)).toBe(true)
  expect(createSim(options).options.fog).toBeUndefined()
})
