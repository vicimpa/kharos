import { expect, test } from 'bun:test'
import { DEFAULT_CONFIG } from '@kharos/engine/terrain'
import { testHost, join } from '../../fixtures/match'
import type { Replica } from '@kharos/session/replica'
import { type Sim, createSim } from '@kharos/sim'
import { Owner, Position, Unit } from '@kharos/sim/components'
import { TRACE_LIFE, type Trace, traceCell } from '@kharos/sim/terrain'
import { spawnUnit } from '@kharos/sim/units'
import { TICK, seeded } from '../../fixtures/time'

const options = { generator: DEFAULT_CONFIG, size: 256 }

const run = (sim: Sim, seconds: number, each?: () => void) => {
  for (let i = 0; i < seconds / TICK; i++) {
    sim.advance(TICK)
    each?.()
  }
}
const own = (sim: Sim, player: number) => {
  // Запрос отдаёт один и тот же массив на каждом шаге: сущности собираются по ходу.
  const units = []
  for (const [entity, , owner] of sim.world.query(Unit, Owner)) if (owner.player === player) units.push(entity)
  return units
}

test('идущий юнит оставляет точки пути, летающий — нет; следы истекают', () => {
  const sim = createSim(options)
  const tank = spawnUnit(sim, 'tank', 1, 0, 0)
  spawnUnit(sim, 'drone', 1, 0, 4)
  sim.advance(TICK)
  sim.send(1, { type: 'move', units: [tank], x: 10, y: 0 })
  run(sim, 5)
  const tracks = sim.traces.all().filter((trace) => trace.kind === 'track')
  expect(tracks.length).toBeGreaterThan(5)
  expect(tracks.every((trace) => trace.kind === 'track' && trace.entity === tank && trace.player === 1)).toBe(true)
  run(sim, TRACE_LIFE.track + 2)
  expect(sim.traces.all().some((trace) => trace.kind === 'track' && trace.tick < tracks.at(-1)!.tick)).toBe(false)
})

test('колея учитывает поворот в движении и начинается заново после полёта', () => {
  const sim = createSim(options, { systems: list => list.filter(([name]) => name === 'traces') })
  try {
    const unit = spawnUnit(sim, 'buggy', 1, 0, 0)
    const move = (x: number, facing: number) => {
      sim.world.set(unit, Position, { x })
      sim.world.set(unit, Unit, { facing })
      sim.advance(TICK)
      return sim.traces.fresh().map(trace => trace.x)
    }
    expect(move(0, 0)).toEqual([0])
    expect(move(0, 1)).toEqual([])
    expect(move(0.1, 2 * Math.PI - 0.1)).toEqual([])
    expect(move(0.1, 0.4)).toEqual([0.1])
    // На полном тайле точка всё равно становится началом следующего отрезка.
    expect(move(0.8, 0.4)).toEqual([])
    expect(move(1, 0.4)).toEqual([])
    expect(move(1.3, 0.4)).toEqual([1.3])
    sim.world.set(unit, Unit, { type: 'drone' })
    expect(move(1.3, 0.4)).toEqual([])
    sim.world.set(unit, Unit, { type: 'buggy' })
    expect(move(1.3, 0.4)).toEqual([1.3])
  } finally { sim.destroy() }
})

test('очистка сохраняет порядок разных видов, меняет только затронутую ячейку и освобождает тайл', () => {
  const sim = createSim(options, { systems: list => list.filter(([name]) => name === 'traces') })
  try {
    const { traces } = sim
    const track = { kind: 'track', type: 'buggy', entity: 1, player: 1, facing: 0, x: -1, y: 0 } as const
    const cell = () => traces.inCell(traceCell(-1, 0))
    const other = () => traces.inCell(traceCell(1, 0))
    const ids = (list: readonly Trace[]) => list.map(trace => trace.id)
    const empty = cell()
    traces.add({ kind: 'wreck', type: 'buggy', facing: 0, x: -1, y: 0 })
    expect(other()).toBeEmpty()
    traces.add(track)
    traces.add({ kind: 'burn', x: 1, y: 0 })
    traces.add(track)
    run(sim, 1)
    traces.add({ ...track, x: -2 })
    const before = cell()
    const untouched = other()
    const { cursor } = traces.since(0)
    run(sim, TRACE_LIFE.track - 1)
    // Последняя проверка прошла за тик до истечения срока первой колеи.
    traces.add(track)
    expect(ids(traces.all())).toEqual([1, 2, 3, 4, 5])
    expect(cell()).toBe(before)
    run(sim, 1)
    expect(ids(traces.all())).toEqual([1, 3, 5])
    expect(cell()).not.toBe(before)
    expect(ids(cell())).toEqual([1, 5])
    expect(other()).toBe(untouched)
    expect(traces.fresh()).toBeEmpty()
    traces.add(track)
    sim.advance(TICK)
    expect(ids(traces.fresh())).toEqual([6])
    expect(traces.since(cursor)).toEqual({ traces: traces.fresh(), cursor: 6 })
    run(sim, 1)
    expect(ids(traces.all())).toEqual([1, 3, 6])
    expect(ids(cell())).toEqual([1, 6])
    run(sim, TRACE_LIFE.burn - TRACE_LIFE.track)
    expect(ids(traces.all())).toEqual([1])
    expect(other()).toBeEmpty()
    run(sim, TRACE_LIFE.wreck - TRACE_LIFE.burn)
    expect(traces.all()).toBeEmpty()
    expect(cell()).toBeEmpty()
    expect(empty).toBeEmpty()
    expect(traces.since(cursor)).toEqual({ traces: [], cursor: 6 })
  } finally { sim.destroy() }
})

test('погибшая техника оставляет остов и гарь', () => {
  const sim = createSim(options)
  const tank = spawnUnit(sim, 'tank', 2, 0, 0)
  sim.advance(TICK)
  for (const _ of Array(3)) spawnUnit(sim, 'lancer', 1, 4, 0)
  run(sim, 30)
  expect(sim.world.alive(tank)).toBe(false)
  const kinds = new Set(sim.traces.all().map((trace) => trace.kind))
  expect(kinds.has('wreck')).toBe(true)
  expect(kinds.has('scar') || kinds.has('burn')).toBe(true)
})

test('следы приходят только в обзор: пришедший позже видит колею врага, ушедший её забывает, вернувшийся получает снова', () => {
  const host = testHost(createSim(options), undefined, undefined, { random: seeded(3) })
  const first = join(host).sim
  join(host)
  // Созданное попадает в запросы мира с первым тиком.
  host.advance(TICK * 2)
  // Юнит игрока 2 проходит в стороне от всех, и никто его не видит.
  const [scout] = own(host.sim, 2)
  const path = host.sim.world.get(scout, Position)!
  const home = own(host.sim, 1).map((entity) => host.sim.world.get(entity, Position)!)
  const far = { x: home[0].x + 40, y: home[0].y + 40 }
  Object.assign(path, far)
  host.sim.send(2, { type: 'move', units: [scout], x: Math.floor(far.x) + 6, y: Math.floor(far.y) })
  const tick = () => {
    host.advance(TICK)
    first.advance(TICK)
  }
  for (let i = 0; i < 3 / TICK; i++) tick()
  const enemyTracks = (traces: readonly Trace[]) => traces.filter((trace) => trace.kind === 'track' && trace.player === 2)
  expect(enemyTracks(host.sim.traces.all()).length).toBeGreaterThan(3)
  expect(enemyTracks(first.traces.all())).toEqual([])

  // Ушёл — следы остались. Игрок 1 приводит своих туда, где враг прошёл.
  Object.assign(path, { x: far.x + 80, y: far.y })
  for (const position of home) Object.assign(position, { x: far.x + 3, y: far.y })
  for (let i = 0; i < 1 / TICK; i++) tick()
  const seen = enemyTracks(first.traces.all())
  expect(seen.length).toBeGreaterThan(3)
  // Пришли они старыми: по их времени видно, давно ли тут прошли.
  expect(Math.max(...seen.map((trace) => trace.tick))).toBeLessThan(first.time.tick - 0.5 / TICK)
  expect(new Set(seen.map((trace) => trace.id)).size).toBe(seen.length)

  // Ушли — клиент о следах больше не знает; вернулись — хост присылает их снова.
  for (const position of home) Object.assign(position, { x: far.x - 60, y: far.y })
  for (let i = 0; i < 1 / TICK; i++) tick()
  expect(enemyTracks(first.traces.all())).toEqual([])
  for (const position of home) Object.assign(position, { x: far.x + 3, y: far.y })
  for (let i = 0; i < 1 / TICK; i++) tick()
  expect(enemyTracks(first.traces.all()).length).toBe(seen.length)
})

test('краткая потеря обзора между обходами возвращает след один раз и отставшей вкладке', () => {
  const sim = createSim(options)
  const scout = spawnUnit(sim, 'truck', 1, 0, 0)
  sim.traces.add({ kind: 'burn', x: 1, y: 1 })
  const host = testHost(sim, 1)
  const live = join(host).sim
  const paused = join(host).sim
  const burns = (replica: Replica) => replica.traces.all().filter(trace => trace.kind === 'burn')
  host.advance(TICK)
  live.advance(0)
  paused.advance(0)
  const initial = burns(live)
  expect(initial).toHaveLength(1)
  const moveEyes = (x: number) => {
    sim.world.set(scout, Position, { x })
    sim.vision.refresh(1)
    host.advance(TICK)
  }
  moveEyes(50)
  live.advance(0)
  expect(burns(live)).toBeEmpty()
  moveEyes(0)
  live.advance(0)
  paused.advance(0)
  expect(burns(live)).toEqual(initial)
  expect(burns(paused)).toEqual(initial)
})

test('тайл держит не больше двух следов одного вида, а истёкшие освобождают место', () => {
  const sim = createSim(options)
  for (let i = 0; i < 10; i++) sim.traces.add({ kind: 'scar', x: 5.2, y: 5.7, size: 1 })
  sim.traces.add({ kind: 'burn', x: 5.5, y: 5.5 })
  sim.traces.add({ kind: 'scar', x: 6.5, y: 5.5, size: 1 })
  const kinds = (x: number) => sim.traces.all().filter((trace) => Math.floor(trace.x) === x).map((trace) => trace.kind)
  expect(kinds(5)).toEqual(['scar', 'scar', 'burn'])
  expect(kinds(6)).toEqual(['scar'])

  run(sim, TRACE_LIFE.scar + 1)
  sim.traces.add({ kind: 'scar', x: 5.5, y: 5.5, size: 1 })
  expect(kinds(5)).toEqual(['scar'])
})

test('толпа на одном месте не множит колею без предела', () => {
  const sim = createSim(options)
  const units = Array.from({ length: 40 }, (_, i) => spawnUnit(sim, 'infantry', 1, 10 + (i % 8) * 0.6, 10 + Math.floor(i / 8) * 0.6))
  sim.send(1, { type: 'move', units, x: 40, y: 10 })
  run(sim, 15)
  const perTile = new Map<string, number>()
  for (const trace of sim.traces.all()) {
    if (trace.kind !== 'track') continue
    const key = `${Math.floor(trace.x)},${Math.floor(trace.y)}`
    perTile.set(key, (perTile.get(key) ?? 0) + 1)
  }
  expect(perTile.size).toBeGreaterThan(10)
  expect(Math.max(...perTile.values())).toBe(2)
})
