import { expect, test } from 'bun:test'
import { DEFAULT_CONFIG } from '@kharos/engine/terrain'
import type { HostSave } from '@kharos/session/host'
import { decodeServer } from '@kharos/session/protocol'
import { createSim } from '@kharos/sim'
import { placeBuilding } from '@kharos/sim/base'
import { Batch, Building, Ghost, Inventory, Mark, Missile, Owner, Player, Position, Scan, Shot } from '@kharos/sim/components'
import { connectAll } from '@kharos/sim/logistics'
import { exitAlliance, offerAlliance } from '@kharos/sim/players'
import { NO_PAVE, paveCode } from '@kharos/sim/terrain'
import { spawnUnit } from '@kharos/sim/units'
import { unitSight } from '@kharos/sim/vision'
import { wireOf } from '@kharos/session/wire'
import { TICK } from '../fixtures/time'
import { testHost, join, unitsOf } from '../fixtures/match'
import { throughJson } from '../fixtures/throughJson'

test('сетевая сетка находит край здания и точку попадания, скрывая чужой груз в трубах', () => {
  const sim = createSim({ generator: { ...DEFAULT_CONFIG, blank: true }, size: 128 })
  const { world } = sim
  spawnUnit(sim, 'buggy', 1, 16 + unitSight('buggy'), 0)
  const players = Object.fromEntries(Array.from({ length: 8 }, (_, i) => [`test-${i + 1}`, i + 1]))
  const host = testHost(sim, undefined, { players, names: {} })
  const client = join(host, 'test-1')
  for (let player = 2; player <= 8; player++) host.join(() => {}, `test-${player}`)
  const yard = placeBuilding(world, 'metalYard', 15, 0, 2)
  const shot = world.spawn(Shot({ player: 2, fromX: -40, fromY: 0, toX: 16, toY: 0, life: 10 }))
  const batch = world.spawn(Batch({ resource: 'metal', amount: 1, arrive: 10 }), Owner({ player: 2 }))
  const mark = world.spawn(Mark({ player: 2, viewers: [1], until: 10 }), Position({ x: -40, y: 0 }))
  const missile = world.spawn(Missile({ fromX: -60, fromY: 20, toX: -40, toY: 30 }), Owner({ player: 2 }))
  expect(sim.vision.sees(1, 15, 0)).toBe(false)
  expect(sim.vision.sees(1, 16, 0)).toBe(true)
  host.advance(TICK)
  client.sim.advance(TICK)
  expect(client.sim.world.has(yard, Building)).toBe(true)
  expect(client.sim.world.has(shot, Shot)).toBe(true)
  expect(client.sim.world.has(mark, Mark)).toBe(true)
  expect(client.sim.world.has(missile, Missile)).toBe(true)
  expect(client.sim.world.alive(batch)).toBe(false)
})

test('после отбора из нескольких ячеек у каждой вкладки свой обзор в порядке мира', () => {
  const sim = createSim({ generator: { ...DEFAULT_CONFIG, blank: true }, size: 128 })
  try {
    spawnUnit(sim, 'buggy', 1, -32, 0)
    spawnUnit(sim, 'buggy', 2, 32, 0)
    const host = testHost(sim, undefined, { players: { a: 1, b: 2 }, names: {} })
    const tabs = Array.from({ length: 8 }, (_, i) => {
      const received: number[] = []
      host.join(data => {
        const message = decodeServer(data)
        if (message.type === 'delta') for (const [id] of message.set) received.push(id)
      }, i % 2 ? 'b' : 'a')
      received.length = 0
      return received
    })
    // Собственные и чужие видимые сущности чередуются на границах слов маски. Часть видна обоим.
    const ids = Array.from({ length: 101 }, (_, i) => {
      const x = (i % 2 ? 32 : -32) + i % 3 - 1
      return sim.world.spawn(Owner({ player: 1 + i % 3 }), Position({ x, y: i % 4 - 2 }))
    })
    host.advance(TICK)
    const added = new Set<number>(ids)
    for (const [index, received] of tabs.entries()) {
      const player = 1 + index % 2
      const expected = ids.filter(id => sim.vision.seesEntity(player, id))
      expect(received.filter(id => added.has(id))).toEqual(expected)
    }
  } finally { sim.destroy() }
})

test('чужое здание, ушедшее в туман, остаётся призраком, пока место не увидят снова', () => {
  const host = testHost(createSim({ generator: DEFAULT_CONFIG, size: 256 }))
  const first = join(host)
  join(host)
  host.advance(TICK)
  // Все юниты игрока 1 ходят вместе: сдвинуть его глаза — значит сдвинуть их всех.
  const eyes = unitsOf(host.sim, 1).map((entity) => host.sim.world.get(entity, Position)!)
  const shift = (dx: number) => eyes.forEach((position) => (position.x += dx))
  const { x, y } = eyes[0]
  const yard = placeBuilding(host.sim.world, 'khariteVault', Math.floor(x) + 2, Math.floor(y), 2)
  const step = () => {
    host.advance(TICK)
    first.sim.advance(TICK)
  }
  // Обзор пересчитывается раз в несколько тиков: столько и ждём, чтобы хост заметил перемену.
  const settle = () => {
    for (let i = 0; i < 5; i++) step()
  }
  step()
  expect(first.sim.world.has(yard, Building)).toBe(true)
  expect(first.sim.world.has(yard, Ghost)).toBe(false)

  // Юниты ушли — хост заменяет живое здание последним наблюдением.
  shift(-60)
  settle()
  expect(first.sim.world.has(yard, Ghost)).toBe(true)

  // Здание снесли в тумане: клиент узнаёт об этом, только вернувшись.
  host.sim.world.destroy(yard)
  step()
  expect(first.sim.world.has(yard, Ghost)).toBe(true)
  shift(60)
  settle()
  expect(first.sim.world.alive(yard)).toBe(false)
})

test('новая разведка заменяет призрак актуальным состоянием стоящего здания', () => {
  const host = testHost(createSim({ generator: DEFAULT_CONFIG, size: 256 }))
  const first = join(host)
  join(host)
  host.advance(TICK)
  const eyes = unitsOf(host.sim, 1).map((entity) => host.sim.world.get(entity, Position)!)
  const shift = (dx: number) => eyes.forEach((position) => (position.x += dx))
  const { x, y } = eyes[0]
  const yard = placeBuilding(host.sim.world, 'khariteVault', Math.floor(x) + 2, Math.floor(y), 2)
  const settle = () => {
    for (let i = 0; i < 8; i++) host.advance(TICK)
    first.sim.advance(0)
  }
  settle()
  expect(first.sim.world.has(yard, Ghost)).toBe(false)
  shift(-60)
  settle()
  expect(first.sim.world.has(yard, Ghost)).toBe(true)
  host.sim.world.set(yard, Building, { level: 2 })
  settle()
  expect(first.sim.world.get(yard, Building)?.level).toBe(1)
  shift(60)
  settle()
  expect(first.sim.world.has(yard, Ghost)).toBe(false)
  expect(first.sim.world.get(yard, Building)?.level).toBe(2)
})

test('при длинной очереди смена владельца, вступление в союз и выход из него сразу меняют доступ к складу', () => {
  const sim = createSim({ generator: { ...DEFAULT_CONFIG, blank: true }, size: 64, fog: false })
  try {
    const { world } = sim
    // В начале у обеих сторон ещё нет счёта. За один круг до склада очередь не доходит.
    for (let i = 0; i < 120; i++) world.spawn(Owner({ player: 1 }), Position)
    const store = world.spawn(Owner({ player: 1 }), Position, Inventory({ items: { metal: 5 } }))
    const host = testHost(sim, undefined, { players: { a: 1, b: 2 }, names: {} }, { budget: { ms: Infinity, rounds: 1 } })
    const first = join(host, 'a').sim
    const second = join(host, 'b').sim
    const advance = () => {
      host.advance(TICK)
      first.advance(TICK)
      second.advance(TICK)
      expect(host.sending.deferred).toBeGreaterThan(0)
    }
    advance()
    expect(first.world.has(store, Inventory)).toBe(true)
    expect(second.world.has(store, Inventory)).toBe(false)
    world.set(store, Owner, { player: 2 })
    advance()
    expect(first.world.has(store, Inventory)).toBe(false)
    expect(second.world.has(store, Inventory)).toBe(true)

    world.spawn(Player({ id: 1 }))
    world.spawn(Player({ id: 2 }))
    offerAlliance(sim, 1, 2)
    offerAlliance(sim, 2, 1)
    advance()
    expect(first.world.get(store, Inventory)?.items.metal).toBe(5)
    exitAlliance(sim, 1)
    advance()
    expect(first.world.has(store, Inventory)).toBe(false)
    expect(second.world.has(store, Inventory)).toBe(true)
  } finally { sim.destroy() }
})

test('после выхода из союза скрытое изменение и уничтожение сохраняют прежнее наблюдение для обеих вкладок', () => {
  const host = testHost(createSim({ generator: DEFAULT_CONFIG, size: 256 }))
  const first = join(host)
  const second = join(host)
  const positionOf = (player: number) => host.sim.world.get(unitsOf(host.sim, player)[0], Position)!
  const { x, y } = positionOf(2)
  const near = positionOf(1)
  const live = placeBuilding(host.sim.world, 'khariteVault', Math.floor(near.x), Math.floor(near.y), 2)
  const far = placeBuilding(host.sim.world, 'khariteVault', Math.floor(x), Math.floor(y), 2)
  const lost = placeBuilding(host.sim.world, 'khariteVault', Math.floor(x) + 2, Math.floor(y), 2)
  offerAlliance(host.sim, 1, 2)
  offerAlliance(host.sim, 2, 1)
  for (let i = 0; i < 16; i++) host.advance(TICK)
  first.sim.advance(0)
  expect(first.sim.world.has(far, Inventory)).toBe(true)
  expect(first.sim.world.has(live, Inventory)).toBe(true)
  exitAlliance(host.sim, 1)
  host.sim.world.set(far, Building, { level: 3 })
  host.sim.world.destroy(lost)
  host.advance(TICK)
  const rejoined = join(host, first.id)
  for (const { sim } of [first, rejoined]) {
    sim.advance(0)
    expect(sim.world.get(far, Building)?.level).toBe(1)
    expect(sim.world.has(far, Ghost)).toBe(true)
    expect(sim.world.has(lost, Ghost)).toBe(true)
    expect(sim.world.has(far, Inventory)).toBe(false)
    expect(sim.world.has(live, Inventory)).toBe(false)
    expect(sim.world.has(live, Ghost)).toBe(false)
    expect(sim.world.has(live, Building)).toBe(true)
  }
  // Владелец получает изменение уровня с обычной частотой сверки спокойного здания.
  for (let i = 0; i < 20; i++) host.advance(TICK)
  second.sim.advance(0)
  expect(second.sim.world.get(far, Building)?.level).toBe(3)
})

test('вернувшийся игрок видит призраками чужие здания, разведанные раньше, — и после перезапуска сервера', () => {
  const host = testHost(createSim({ generator: DEFAULT_CONFIG, size: 256 }))
  const first = join(host)
  join(host)
  host.advance(TICK)
  const eyes = unitsOf(host.sim, 1).map((entity) => host.sim.world.get(entity, Position)!)
  const shift = (dx: number) => eyes.forEach((position) => (position.x += dx))
  const { x, y } = eyes[0]
  const yard = placeBuilding(host.sim.world, 'khariteVault', Math.floor(x) + 2, Math.floor(y), 2)
  const settle = () => {
    for (let i = 0; i < 8; i++) host.advance(TICK)
  }
  settle()
  shift(-60)
  settle()
  first.peer.leave()

  // Здание в тумане: новая вкладка его не видит, но хост помнит, каким игрок видел его последний раз.
  const again = join(host, first.id)
  again.sim.advance(0)
  expect(again.sim.world.has(yard, Ghost)).toBe(true)
  expect(again.sim.world.get(yard, Building)?.type).toBe('khariteVault')
  expect(again.sim.world.get(yard, Position)).toEqual({ x: Math.floor(x) + 2, y: Math.floor(y) })
  // Чужой склад — тайна хозяина и в памяти.
  expect(host.sim.world.has(yard, Inventory)).toBe(true)
  expect(again.sim.world.has(yard, Inventory)).toBe(false)
  again.peer.leave()

  const save = throughJson(host.save()) as HostSave
  const restarted = join(testHost(createSim(save.sim), undefined, save), first.id)
  restarted.sim.advance(0)
  expect(restarted.sim.world.has(yard, Ghost)).toBe(true)

  // Здание снесли, и юниты игрока увидели пустое место, пока его самого не было: призрака больше нет.
  host.sim.world.destroy(yard)
  settle()
  const absent = join(host, first.id)
  absent.sim.advance(0)
  expect(absent.sim.world.has(yard, Ghost)).toBe(true)
  absent.peer.leave()
  shift(60)
  settle()
  shift(-60)
  settle()
  const back = join(host, first.id)
  back.sim.advance(0)
  expect(back.sim.world.alive(yard)).toBe(false)
})

test('вернувшийся игрок получает карту, разведанную раньше', () => {
  const host = testHost(createSim({ generator: DEFAULT_CONFIG, size: 256 }))
  const first = join(host)
  host.advance(TICK)
  first.sim.advance(TICK)
  const [unit] = unitsOf(first.sim, 1)
  const { x, y } = first.sim.world.get(unit, Position)!
  first.peer.leave()

  const again = join(host, first.id)
  // Ещё ни одного мира от хоста, а разведанное уже есть.
  expect(again.sim.vision.explored(1, x, y)).toBe(true)
  expect(again.sim.vision.explored(1, x + 100, y)).toBe(false)
})

test('готовое покрытие: своё клиент знает сразу, чужое — увидев, и помнит его в тумане, пока не увидит снова', () => {
  const host = testHost(createSim({ generator: DEFAULT_CONFIG, size: 512 }))
  const first = join(host)
  const second = join(host)
  const tick = (count = 1) => {
    for (let i = 0; i < count; i++) {
      host.advance(TICK)
      first.sim.advance(TICK)
      second.sim.advance(TICK)
    }
  }
  tick(2)
  const positions = (player: number) => {
    const found: { x: number; y: number }[] = []
    for (const [, position, owner] of host.sim.world.query(Position, Owner)) if (owner.player === player) found.push(position)
    return found
  }
  // Дорога второго игрока в стороне от всех; войско первого — ещё дальше.
  const [base] = positions(second.peer.player)
  const road = { x: Math.floor(base.x) + 60, y: Math.floor(base.y) }
  const away = { x: road.x - 120, y: road.y }
  for (const position of positions(first.peer.player)) Object.assign(position, away)
  host.sim.paving.lay(road.x, road.y, paveCode('road', second.peer.player))
  tick(2)
  expect(second.sim.paving.laid(road.x, road.y)).toBe(paveCode('road', second.peer.player))
  expect(first.sim.paving.laid(road.x, road.y)).toBe(NO_PAVE)

  // Подошёл — увидел.
  for (const position of positions(first.peer.player)) Object.assign(position, { x: road.x + 2, y: road.y })
  tick(10)
  expect(first.sim.paving.laid(road.x, road.y)).toBe(paveCode('road', second.peer.player))
  // Ушёл — дорогу разобрали, а он помнит её такой, какой видел.
  for (const position of positions(first.peer.player)) Object.assign(position, away)
  tick(10)
  host.sim.paving.lift(road.x, road.y)
  tick(10)
  expect(first.sim.paving.laid(road.x, road.y)).toBe(paveCode('road', second.peer.player))
  expect(second.sim.paving.laid(road.x, road.y)).toBe(NO_PAVE)
  // Вернулся — узнал.
  for (const position of positions(first.peer.player)) Object.assign(position, { x: road.x + 2, y: road.y })
  tick(10)
  expect(first.sim.paving.laid(road.x, road.y)).toBe(NO_PAVE)
})

test('вспышки радара видит только хозяин: его копия открывает туман там же, где хост, а чужой про них не знает', () => {
  const host = testHost(createSim({ generator: DEFAULT_CONFIG, size: 256, rules: { techTree: false } }))
  const first = join(host)
  const second = join(host)
  const { world } = host.sim
  const at = world.get(unitsOf(host.sim, 1)[0]!, Position)!
  const x = Math.floor(at.x)
  const y = Math.floor(at.y)
  placeBuilding(world, 'command', x, y + 3, 1)
  placeBuilding(world, 'generator', x + 4, y + 3, 1)
  const radar = placeBuilding(world, 'radar', x + 8, y + 3, 1)
  connectAll(host.sim, 1)
  let flash = world.get(radar, Scan)
  for (let tick = 0; tick < 4000 && !((flash = world.get(radar, Scan)) && flash.tick >= 0 && Math.hypot(flash.x - x, flash.y - y) > 25); tick++) {
    host.advance(TICK)
    first.sim.advance(TICK)
    second.sim.advance(TICK)
  }
  expect(flash!.tick).toBeGreaterThanOrEqual(0)
  for (let tick = 0; tick < 6; tick++) {
    host.advance(TICK)
    first.sim.advance(TICK)
    second.sim.advance(TICK)
  }
  // Далеко за постоянным обзором радара: открыто вспышкой — и на хосте, и в копии хозяина.
  expect(host.sim.vision.sees(1, flash!.x, flash!.y)).toBe(true)
  expect(first.sim.world.get(radar, Scan)).toMatchObject({ x: flash!.x, y: flash!.y, tick: flash!.tick })
  expect(first.sim.vision.sees(1, flash!.x, flash!.y)).toBe(true)
  // Куда смотрит чужой радар, сосед не знает, даже видя сам радар.
  expect(wireOf(world, radar, 2, 0).parts.has(Scan.key)).toBe(false)
  expect(wireOf(world, radar, 1, 0).parts.has(Scan.key)).toBe(true)
})
