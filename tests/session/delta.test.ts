import { expect, test } from 'bun:test'
import { DEFAULT_CONFIG } from '@kharos/engine/terrain'
import { FACING, MOTION_FIELDS, POSITION, SPAN_MOST, decodeDelta, encodeDelta } from '@kharos/session/codec'
import { decodeServer } from '@kharos/session/protocol'
import { createSim } from '@kharos/sim'
import { placeBuilding } from '@kharos/sim/base'
import { WEAPONS, type WeaponType } from '@kharos/sim/combat'
import { Health, Owner, Position, Shot, Unit } from '@kharos/sim/components'
import { spawnUnit } from '@kharos/sim/units'
import { createReplica, type Replica } from '@kharos/session/replica'
import { type Entity } from '@kharos/engine/ecs'
import { TICK } from '../fixtures/time'
import { testHost, join } from '../fixtures/match'

test('движение в кадре несёт срок: за сколько тиков оно набежало, не больше SPAN_MOST', () => {
  const bytes = encodeDelta(7, [[5, [256, 512, null], 1], [300, [0, 0, FACING], 9], [2, [1, 1, null], 500]], [], '{"set":[],"unset":[],"remove":[]}')
  const { tick, motion } = decodeDelta(bytes)
  expect(tick).toBe(7)
  expect(motion).toEqual([5, 1, 2, NaN, 1, 300, 0, 0, 1, 9, 2, 1 / POSITION, 1 / POSITION, NaN, SPAN_MOST])
})

test('выстрел идёт в кадре двоичной записью, а клиенту приходит как set — раньше остального о той же сущности', () => {
  const shot = { weapon: 'cannon' as WeaponType, player: 3, source: 70000, target: -1, fromX: -12.345, fromY: 300.5, toX: 0.001, toY: -511.999, prevX: 1, prevY: 2, age: 4, life: 130, blocked: true, air: false }
  const bytes = encodeDelta(900, [], [[41, shot, 896], [42, { ...shot, weapon: 'rifle', target: 5, blocked: false, air: true }, 900]], '{"set":[[41,{"Owner":{"player":3}}]],"unset":[],"remove":[9]}')
  const { set, remove } = decodeDelta(bytes)
  const { prevX: _x, prevY: _y, age: _age, ...sent } = shot
  expect(set).toEqual([
    [41, { Shot: { ...sent, born: 896 } }],
    [42, { Shot: { ...sent, weapon: 'rifle', target: 5, blocked: false, air: true, born: 900 } }],
    [41, { Owner: { player: 3 } }],
  ])
  expect(remove).toEqual([9])
  // Запись — около 30 байт вместо полутора сотен в JSON.
  expect(bytes.length).toBeLessThan(6 + 2 * 34 + 60)
})

test('коды выстрелов v54 сохраняются при расширении каталога, каждый вид читается своим именем', () => {
  const legacy: readonly WeaponType[] = ['rifle', 'machinegun', 'cannon', 'launcher', 'laser', 'artillery', 'bomb', 'flame', 'flak', 'coreGun', 'arc']
  for (const weapon of Object.keys(WEAPONS) as WeaponType[]) {
    const bytes = encodeDelta(21, [], [[1, Shot.create({ weapon }), 20]], '{"set":[],"unset":[],"remove":[]}')
    const previous = legacy.indexOf(weapon)
    if (previous >= 0) expect(bytes[8]).toBe(previous)
    expect(decodeDelta(bytes).set).toMatchObject([[1, { Shot: { weapon } }]])
  }
})

test('неизвестный код оружия не превращается в выстрел без вида', () => {
  const bytes = encodeDelta(21, [], [[1, Shot.create({ weapon: 'arc' }), 20]], '{"set":[],"unset":[],"remove":[]}')
  bytes[8] = 255
  expect(() => decodeDelta(bytes)).toThrow()
})

test('тесный бюджет: новое приходит сразу, что на экране — чаще остального, а отложенное не застревает и догоняет', () => {
  const sim = createSim({ generator: DEFAULT_CONFIG, size: 256, fog: false, rules: { techTree: false } })
  // Байт на тик — на три десятка записей движения из четырёх сотен; время не ограничено, чтобы тест не зависел от машины.
  const host = testHost(sim, undefined, undefined, { budget: { ms: Infinity, bytes: 600 * 20 } })
  const updates = new Map<number, number>()
  let replica: Replica | undefined
  const peer = host.join((data) => {
    const message = decodeServer(data)
    if (message.type === 'welcome') replica = createReplica(message, () => {}, () => {})
    else replica!.receive(message)
    if (message.type === 'delta') for (let i = 0; i < message.motion.length; i += MOTION_FIELDS) updates.set(message.motion[i], (updates.get(message.motion[i]) ?? 0) + 1)
  })
  // Экран игрока стоит на первом отряде; второй — далеко за экраном.
  peer.receive(JSON.stringify({ type: 'view', left: -70, top: -20, right: -30, bottom: 20 }))
  const squad = (x: number) => Array.from({ length: 200 }, (_, i) => spawnUnit(sim, 'infantry', 1, x + (i % 20), -10 + Math.floor(i / 20)))
  const shown = squad(-60)
  const away = squad(40)
  const everyone = [...shown, ...away]
  host.advance(TICK)
  replica!.advance(TICK)
  // Появившееся — обязательное: все четыре сотни пришли в том же тике, бюджет им не указ.
  for (const unit of everyone) expect(replica!.world.has(unit, Unit)).toBe(true)

  updates.clear()
  let deferred = 0
  for (let tick = 0; tick < 200; tick++) {
    for (const unit of everyone) sim.world.get(unit, Position)!.x += 0.01
    host.advance(TICK)
    replica!.advance(TICK)
    deferred = Math.max(deferred, host.sending.deferred)
  }
  const count = (units: number[]) => units.reduce((sum, unit) => sum + (updates.get(unit) ?? 0), 0)
  expect(deferred).toBeGreaterThan(0)
  expect(count(shown)).toBeGreaterThan(count(away) * 4)
  // За экраном никто не забыт: возраст растёт, и очередь доходит до каждого.
  for (const unit of away) expect(updates.get(unit) ?? 0).toBeGreaterThan(0)

  // Юнит, появившийся посреди перегрузки, приходит в том же тике.
  const late = spawnUnit(sim, 'infantry', 1, 0, 30)
  host.advance(TICK)
  replica!.advance(TICK)
  expect(replica!.world.has(late, Unit)).toBe(true)

  // Юниты встали — отложенное доходит, и копия совпадает с хостом.
  const settled = everyone.map((unit) => ({ ...sim.world.get(unit, Position)! }))
  for (let tick = 0; tick < 200; tick++) {
    everyone.forEach((unit, i) => Object.assign(sim.world.get(unit, Position)!, settled[i]))
    host.advance(TICK)
    replica!.advance(TICK)
  }
  expect(host.sending.deferred).toBe(0)
  everyone.forEach((unit, i) => {
    expect(replica!.world.get(unit, Position)!.x).toBeCloseTo(settled[i].x, 2)
    expect(replica!.world.get(unit, Position)!.y).toBeCloseTo(settled[i].y, 2)
  })
})

test('юнит, которого хост придержал на несколько тиков, едет к новому месту столько же тиков, а не прыгает', () => {
  const host = testHost(createSim({ generator: DEFAULT_CONFIG, size: 256 }))
  const { sim } = join(host)
  sim.advance(0)
  const id = 100_000
  let tick = sim.time.tick
  const frame = (motion: number[] = [], set: [number, Record<string, object>][] = []) => {
    sim.receive({ type: 'delta', tick: ++tick, set, unset: [], remove: [], motion })
    sim.advance(TICK)
    return sim.world.get(id as Entity, Position)!
  }
  const unit = () => sim.world.get(id as Entity, Unit)!
  expect(frame([id, 0, 0, 0, 1], [[id, { Unit: { type: 'tank' }, Owner: { player: 1 } }]])).toEqual({ x: 0, y: 0 })
  // Четыре тика о нём не слышно, потом место в четырёх тайлах и срок — четыре тика.
  expect(frame([id, 4, 0, 2, 4]).x).toBeCloseTo(1)
  expect(unit().prevX).toBeCloseTo(0)
  expect(unit().facing).toBeCloseTo(0.5)
  expect(frame().x).toBeCloseTo(2)
  expect(unit().prevX).toBeCloseTo(1)
  expect(frame().x).toBeCloseTo(3)
  expect(frame()).toEqual({ x: 4, y: 0 })
  expect(unit().facing).toBe(2)
  // Доехал — стоит.
  expect(frame()).toEqual({ x: 4, y: 0 })
  expect(unit().prevX).toBe(4)
  // Новое место посреди пути — едет к нему оттуда, где оказался; срок в один тик — сразу на место.
  expect(frame([id, 8, 0, 2, 2]).x).toBeCloseTo(6)
  expect(frame([id, 0, 0, 2, 1])).toEqual({ x: 0, y: 0 })
  expect(unit().prevX).toBeCloseTo(6)
})

test('притихшее сверяется реже, но изменение доходит за секунду, а тронувшийся с места юнит не плывёт к новому месту', () => {
  const host = testHost(createSim({ generator: DEFAULT_CONFIG, size: 256 }))
  const motions: number[][] = []
  const peer = host.join((data) => {
    const message = decodeServer(data)
    if (message.type === 'delta') motions.push(message.motion)
  })
  const { sim, peer: second } = join(host)
  const ownUnit = (player: number) => {
    for (const [entity, , owner] of host.sim.world.query(Unit, Owner)) if (owner.player === player) return entity
    throw new Error(`у игрока ${player} нет юнитов`)
  }
  const near = host.sim.world.get(ownUnit(second.player), Position)!
  const building = placeBuilding(host.sim.world, 'metalYard', Math.floor(near.x) + 3, Math.floor(near.y) + 3, second.player)
  // Две секунды без дела: здание и стартовый набор притихли.
  for (let i = 0; i < 40; i++) {
    host.advance(TICK)
    sim.advance(TICK)
  }
  const health = host.sim.world.get(building, Health)!
  // Прочность меняется без попадания: здание не «в бою» и сверяется как притихшее.
  health.value = health.max / 2
  let ticks = 0
  while (sim.world.get(building, Health)?.value !== health.value && ticks < 40) {
    host.advance(TICK)
    sim.advance(TICK)
    ticks++
  }
  expect(sim.world.get(building, Health)?.value).toBe(health.value)
  expect(ticks).toBeGreaterThan(1)
  expect(ticks).toBeLessThanOrEqual(20)

  // Юнит первого клиента стоял, теперь сдвинулся на тайл: он тронулся только что, срок движения — один тик.
  const unit = ownUnit(peer.player)
  host.sim.world.get(unit, Position)!.x += 1
  motions.length = 0
  host.advance(TICK)
  const flat = motions.flat()
  const at = flat.findIndex((value, index) => index % MOTION_FIELDS === 0 && value === unit)
  expect(at).toBeGreaterThanOrEqual(0)
  expect(flat[at + 4]).toBe(1)
})
