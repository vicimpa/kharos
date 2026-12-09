import { createSim } from '@kharos/sim'
import { placeBuilding } from '@kharos/sim/base'
import { Missile, Orders, Owner, Position, Transfer, Unit } from '@kharos/sim/components'
import { creditsOf } from '@kharos/sim/economy'
import { exitAlliance, offerAlliance } from '@kharos/sim/players'
import { DEFAULT_BATTLE_CONFIG } from '@kharos/sim/settings'
import { TRACE_LIFE, addDeposit, paveCode } from '@kharos/sim/terrain'
import { spawnUnit } from '@kharos/sim/units'
import { editTile, packTile } from '@kharos/sim/vision'
import { expect, test } from 'bun:test'
import { testHost } from '../fixtures/match'
import { seconds } from '../fixtures/time'
import type { Host } from '@kharos/session/host'
import { createLocalServer, type LocalControl, type LocalPort } from '@kharos/session/local'
import { decodeServer, type ServerMessage } from '@kharos/session/protocol'
import { encodeDelta } from '@kharos/session/codec'
import { DEFAULT_CONFIG, Terrain, tileBytes, tileKey } from '@kharos/engine/terrain'

const options = { generator: DEFAULT_CONFIG, size: 128 }
const step = 1 / 20

test('реплика читает допустимый 32-битный номер и отклоняет оборванную запись движения', () => {
  const bytes = encodeDelta(23, [[0xffffffff, [0, 0, null], 1]], [], '{"set":[],"unset":[],"remove":[]}')
  const message = decodeServer(bytes)
  expect(message).toMatchObject({ type: 'delta', tick: 23, motion: [0xffffffff, 0, 0, NaN, 1] })
  expect(() => decodeServer(bytes.subarray(0, 10))).toThrow()
})

function connect(host: Host, id?: string) {
  const inbox: ServerMessage[] = []
  const peer = host.join(data => inbox.push(decodeServer(data)), id)
  const welcome = inbox.find(message => message.type === 'welcome')!
  const notices = (key: string) => inbox.flatMap(message => message.type === 'chat' ? message.lines : [])
    .filter(line => Array.isArray(line.text) && line.text[0] === key)
  return { peer, inbox, id: welcome.id, notices }
}

test('новая команда хоста доступна подключённой вкладке и в списке дополнения, и при исполнении', () => {
  const host = testHost(createSim(options), 1)
  const tab = connect(host)
  host.addCommand({
    name: 'tick', args: [],
    run: (_args, _rest, caller) => caller.reply(String(host.sim.time.tick)),
  })
  expect(tab.inbox.filter(message => message.type === 'commands').at(-1)?.commands.map(command => command.name)).toContain('tick')
  tab.peer.receive(JSON.stringify({ type: 'chat', text: '/tick' }))
  expect(tab.inbox.at(-1)).toMatchObject({ type: 'chat', lines: [{ text: '0' }] })
})

test('закрытая вкладка завершает сессию один раз и больше не отправляет сообщения', () => {
  const host = testHost(createSim(options), 1)
  const observer = connect(host)
  const closing = connect(host)
  closing.peer.leave()
  observer.inbox.length = 0
  closing.peer.leave()
  closing.peer.receive(JSON.stringify({ type: 'chat', text: 'После выхода' }))
  expect(host.peers).toBe(1)
  expect(observer.inbox).toEqual([])
})

test('при неизменном обзоре хост досылает отложенные следы по порядку, а после разведки возвращает скрытые', () => {
  const sim = createSim({ generator: { ...DEFAULT_CONFIG, blank: true }, size: 128 })
  try {
    const scout = spawnUnit(sim, 'buggy', 1, 0, 0)
    // В бюджет одного тика помещается один след.
    const host = testHost(sim, undefined, { players: { first: 1 }, names: {} }, { budget: { bytes: 10_000 } })
    const tab = connect(host, 'first')
    const burns = () => tab.inbox.flatMap(message => message.type === 'delta' ? message.traces ?? [] : [])
      .filter(trace => trace.kind === 'burn').map(trace => trace.x)
    const run = (ticks: number) => {
      for (let i = 0; i < ticks; i++) host.advance(step)
    }
    run(5)
    for (const x of [1, 2, 3, 42]) sim.traces.add({ kind: 'burn', x, y: 1 })
    run(1)
    expect(burns()).toEqual([1])
    run(4)
    expect(burns()).toEqual([1, 2])
    run(10)
    expect(burns()).toEqual([1, 2, 3])
    sim.world.get(scout, Position)!.x = 42.5
    run(10)
    expect(burns()).toEqual([1, 2, 3, 42])
    sim.world.get(scout, Position)!.x = 0.5
    run(25)
    expect(burns()).toEqual([1, 2, 3, 42, 1, 2, 3])
  } finally { sim.destroy() }
})

test('отложенные следы по разные стороны нуля остаются в порядке ячеек у каждой вкладки', () => {
  const sim = createSim({ generator: { ...DEFAULT_CONFIG, blank: true }, size: 128, fog: false })
  try {
    const host = testHost(sim, 1, undefined, { budget: { bytes: 10_000 } })
    const first = connect(host)
    const burns = (tab: typeof first) => tab.inbox.flatMap(message => message.type === 'delta' ? message.traces ?? [] : [])
      .filter(trace => trace.kind === 'burn').map(trace => trace.x)
    for (const x of [2, -3, 1, -2]) sim.traces.add({ kind: 'burn', x, y: -1 })
    host.advance(step * 5)
    expect(burns(first)).toEqual([-3, -2, 2, 1])
    const second = connect(host)
    expect(burns(second)).toEqual([-3])
    for (const x of [3, -1]) sim.traces.add({ kind: 'burn', x, y: -1 })
    for (let i = 0; i < 25; i++) host.advance(step)
    expect(burns(first)).toEqual([-3, -2, 2, 1, 3, -1])
    expect(burns(second)).toEqual([-3, 3, -2, -1, 2, 1])
  } finally { sim.destroy() }
})

test('после сдвига обзора внутри ячейки хост оставляет только видимые отложенные следы', () => {
  const sim = createSim({ generator: { ...DEFAULT_CONFIG, blank: true }, size: 128 })
  try {
    const scout = spawnUnit(sim, 'truck', 1, 2, 2)
    const host = testHost(sim, 1, undefined, { budget: { bytes: 10_000 } })
    const tab = connect(host)
    const burns = () => tab.inbox.flatMap(message => message.type === 'delta' ? message.traces ?? [] : [])
      .filter(trace => trace.kind === 'burn').map(trace => trace.x)
    for (const x of [1, 2, 14]) sim.traces.add({ kind: 'burn', x, y: 1 })
    host.advance(step)
    expect(burns()).toEqual([1])
    const move = (x: number) => {
      sim.world.get(scout, Position)!.x = x
      sim.vision.refresh(1)
      host.advance(step)
    }
    move(14)
    expect(burns()).toEqual([1, 14])
    move(2)
    for (let i = 0; i < 8; i++) host.advance(step)
    expect(burns()).toEqual([1, 14, 1, 2])
  } finally { sim.destroy() }
})

test('при открытии тайлов старые следы и отложенные идут по времени, пропуск ревизии возвращает полный обход', () => {
  const sim = createSim({ generator: { ...DEFAULT_CONFIG, blank: true }, size: 128 })
  try {
    const scout = spawnUnit(sim, 'truck', 1, 2, 2)
    for (const x of [14, 2, 6, 48]) sim.traces.add({ kind: 'burn', x, y: 1 })
    const host = testHost(sim, 1, undefined, { budget: { bytes: 10_000 } })
    const tab = connect(host)
    const burns = () => tab.inbox.flatMap(message => message.type === 'delta' ? message.traces ?? [] : [])
      .filter(trace => trace.kind === 'burn').map(trace => trace.x)
    const move = (x: number) => {
      sim.world.get(scout, Position)!.x = x
      sim.vision.refresh(1)
    }
    expect(burns()).toEqual([2])
    move(10)
    expect(sim.vision.sees(1, 14, 1)).toBe(true)
    expect(sim.vision.sees(1, 6, 1)).toBe(true)
    host.advance(step)
    expect(burns()).toEqual([2, 14])
    for (let i = 0; i < 4; i++) host.advance(step)
    expect(burns()).toEqual([2, 14, 6])
    move(48)
    move(46)
    host.advance(step)
    expect(burns()).toEqual([2, 14, 6, 48])
  } finally { sim.destroy() }
})

test('истёкший отложенный след не уходит вместе с живыми из той же ячейки', () => {
  const sim = createSim({ generator: { ...DEFAULT_CONFIG, blank: true }, size: 32, fog: false })
  try {
    for (const x of [1, 2]) sim.traces.add({ kind: 'burn', x, y: 1 })
    sim.traces.add({ kind: 'wreck', type: 'buggy', x: 3, y: 1, facing: 0 })
    const host = testHost(sim, 1, undefined, { budget: { bytes: 10_000 } })
    const tab = connect(host)
    const sent = () => tab.inbox.flatMap(message => message.type === 'delta' ? message.traces ?? [] : []).map(trace => trace.x)
    expect(sent()).toEqual([1])
    seconds(sim, TRACE_LIFE.burn + 1)
    sim.traces.add({ kind: 'burn', x: 4, y: 1 })
    host.advance(step * 5)
    expect(sent()).toEqual([1, 3, 4])
  } finally { sim.destroy() }
})

test('после опустошения ячейки хост передаёт новый след без просроченного остатка очереди', () => {
  const sim = createSim({ generator: { ...DEFAULT_CONFIG, blank: true }, size: 64 })
  try {
    spawnUnit(sim, 'truck', 1, 2, 2)
    for (const x of [1, 2]) sim.traces.add({ kind: 'burn', x, y: 1 })
    const host = testHost(sim, 1, undefined, { budget: { bytes: 10_000 } })
    const tab = connect(host)
    const burns = () => tab.inbox.flatMap(message => message.type === 'delta' ? message.traces ?? [] : [])
      .filter(trace => trace.kind === 'burn').map(trace => trace.x)
    expect(burns()).toEqual([1])
    seconds(sim, TRACE_LIFE.burn + 1)
    host.advance(step * 5)
    expect(burns()).toEqual([1])
    sim.traces.add({ kind: 'burn', x: 3, y: 1 })
    host.advance(step * 5)
    host.advance(step * 5)
    expect(burns()).toEqual([1, 3])
  } finally { sim.destroy() }
})

test('при повторном открытии тайла хост забывает истёкший след и показывает уцелевший и новый', () => {
  const sim = createSim({ generator: { ...DEFAULT_CONFIG, blank: true }, size: 128 })
  try {
    const scout = spawnUnit(sim, 'truck', 1, 2, 2)
    const tile = { x: 14, y: 1 }
    sim.traces.add({ kind: 'burn', ...tile })
    sim.traces.add({ kind: 'wreck', type: 'buggy', facing: 0, ...tile })
    const host = testHost(sim, 1)
    const tab = connect(host)
    const sent = () => tab.inbox.flatMap(message => message.type === 'delta' ? message.traces ?? [] : [])
      .filter(trace => trace.x === tile.x && trace.y === tile.y).map(trace => trace.kind)
    const move = (x: number) => {
      sim.world.set(scout, Position, { x })
      sim.vision.refresh(1)
      host.advance(step)
    }
    expect(sent()).toBeEmpty()
    move(14)
    expect(sent()).toEqual(['burn', 'wreck'])
    move(2)
    seconds(sim, TRACE_LIFE.burn + 1)
    sim.traces.add({ kind: 'scar', size: 1, ...tile })
    host.advance(step)
    expect(sent()).toEqual(['burn', 'wreck'])
    move(14)
    expect(sent()).toEqual(['burn', 'wreck', 'wreck', 'scar'])
  } finally { sim.destroy() }
})

test('обход подбирает следы пропущенного тика и оставляет свежую видимую колею клиенту', () => {
  const sim = createSim({ generator: { ...DEFAULT_CONFIG, blank: true }, size: 128, fog: false })
  try {
    const host = testHost(sim, undefined, { players: { first: 1 }, names: {} })
    const tab = connect(host, 'first')
    const traces = () => tab.inbox.flatMap(message => message.type === 'delta' ? message.traces ?? [] : [])
    host.advance(step * 5)
    tab.inbox.length = 0
    sim.traces.add({ kind: 'burn', x: -18, y: 1 })
    host.advance(step * 2)
    expect(traces()).toBeEmpty()
    spawnUnit(sim, 'buggy', 1, -18, 1)
    host.advance(step)
    expect(sim.traces.fresh().some(trace => trace.kind === 'track')).toBe(true)
    host.advance(step * 2)
    host.advance(step * 5)
    expect(traces()).toMatchObject([{ kind: 'burn', x: -18, y: 1 }])
    expect(traces()).toHaveLength(1)
  } finally { sim.destroy() }
})

test('замена мира сохраняет режим редактора открытой вкладки', () => {
  const host = testHost(createSim(options), 1)
  const tab = connect(host)
  const say = (text: string) => tab.peer.receive(JSON.stringify({ type: 'chat', text }))
  host.sim.traces.add({ kind: 'burn', x: -40, y: -40 })
  host.advance(1 / 20)
  const traces = () => tab.inbox.flatMap(message => message.type === 'delta' ? message.traces ?? [] : [])
  expect(traces()).toBeEmpty()
  say('/admin')
  host.elapse(500)
  say('/editor')
  expect(tab.inbox.filter(message => message.type === 'welcome').at(-1)?.editor).toBe(true)
  expect(traces()).toMatchObject([{ kind: 'burn', x: -40, y: -40 }])
  tab.inbox.length = 0
  host.replace(createSim({ ...options, fog: true }))
  expect(tab.inbox.find(message => message.type === 'welcome')).toMatchObject({ editor: true, options: { fog: false } })
})

test('редактор получает всю историю земли при входе и только последние правки при рассылке', () => {
  const sim = createSim(options)
  const host = testHost(sim, 1)
  const edit = (x: number) => editTile(sim, x, 0, { terrain: Terrain.Rock, biome: 0, tier: 1, cliff: false })
  for (let x = -32; x < 32; x++) edit(x)
  host.advance(1 / 20)
  const tab = connect(host)
  const say = (text: string) => tab.peer.receive(JSON.stringify({ type: 'chat', text }))
  say('/admin')
  host.elapse(500)
  tab.inbox.length = 0
  say('/editor')
  const tiles = () => tab.inbox.flatMap(message => message.type === 'tiles' ? message.edits : [])
  expect(tiles()).toHaveLength(64 * 6)
  tab.inbox.length = 0
  for (const x of [-32, 32, -32]) edit(x)
  host.advance(0)
  expect(tiles()).toEqual([-32, 0, ...tileBytes(sim.land, -32, 0), 32, 0, ...tileBytes(sim.land, 32, 0)])
  tab.inbox.length = 0
  host.advance(1 / 20)
  expect(tiles()).toEqual([])
})

test('команда администратора после замены мира меняет баланс в новой симуляции', () => {
  const host = testHost(createSim(options), 1)
  const { peer } = connect(host)
  const next = createSim(options)
  host.replace(next)
  host.command(`credits ${peer.player} 77`, { admin: true, reply() {} })
  expect(creditsOf(next, peer.player)).toBe(77)
})

test('две команды подарить один грузовик за тик дают одно подтверждение после передачи', () => {
  const sim = createSim(options)
  const host = testHost(sim)
  const first = connect(host)
  const second = connect(host)
  offerAlliance(sim, first.peer.player, second.peer.player)
  offerAlliance(sim, second.peer.player, first.peer.player)
  const unit = spawnUnit(sim, 'truck', first.peer.player, 0, 0)
  const gift = JSON.stringify({ type: 'command', command: { type: 'gift', to: second.peer.player, units: [unit] } })
  first.peer.receive(gift)
  first.peer.receive(gift)
  expect(second.notices('giftGot')).toHaveLength(0)
  host.advance(step)
  expect(sim.world.get(unit, Owner)!.player).toBe(second.peer.player)
  expect(second.notices('giftGot')).toHaveLength(1)
  expect(first.notices('giftSent')).toHaveLength(1)
})

test('космопорт успевает начать новый рейс на следующем тике после выгрузки', () => {
  const sim = createSim(options)
  const host = testHost(sim)
  const first = connect(host)
  const second = connect(host)
  offerAlliance(sim, first.peer.player, second.peer.player)
  offerAlliance(sim, second.peer.player, first.peer.player)
  const port = placeBuilding(sim.world, 'spaceport', 0, 0, first.peer.player)
  placeBuilding(sim.world, 'command', 20, 0, second.peer.player)
  for (let trip = 1; trip <= 2; trip++) {
    first.peer.receive(JSON.stringify({ type: 'command', command: { type: 'ferry', port, to: second.peer.player, credits: 10, goods: {} } }))
    host.advance(step)
    const flight = sim.world.get(port, Transfer)!
    flight.left = 1
    host.advance(step)
    expect(sim.world.has(port, Transfer)).toBe(false)
    expect(second.notices('ferryGot')).toHaveLength(trip)
    expect(first.notices('ferrySent')).toHaveLength(trip)
  }
})

test('реплика показывает планы отряда и назначение подарка своей стороне и редактору', () => {
  const sim = createSim({ ...options, fog: false })
  const host = testHost(sim, undefined, undefined, { admin: 'секрет' })
  const player = connect(host)
  const ally = connect(host)
  offerAlliance(sim, player.peer.player, ally.peer.player)
  offerAlliance(sim, ally.peer.player, player.peer.player)
  const port = placeBuilding(sim.world, 'spaceport', 0, 0, player.peer.player)
  const unit = spawnUnit(sim, 'truck', player.peer.player, 4, 0)
  sim.world.add(port, Transfer({ to: ally.peer.player, x: 30, y: 30, goods: { metal: 5 }, left: 100, total: 100 }))
  sim.world.add(unit, Orders({ list: [{ group: 4, command: { type: 'move', units: [], x: 20, y: 10 } }] }))
  const observer = connect(host)
  const editor = connect(host, observer.id)
  editor.peer.receive(JSON.stringify({ type: 'chat', text: '/admin секрет' }))
  host.elapse(500)
  editor.peer.receive(JSON.stringify({ type: 'chat', text: '/editor' }))
  expect(editor.inbox.filter(message => message.type === 'welcome').at(-1)?.editor).toBe(true)
  for (const [view, own] of [[connect(host, player.id), true], [connect(host, ally.id), true], [observer, false], [editor, true]] as const) {
    const snapshot = new Map(view.inbox.filter(message => message.type === 'delta').at(-1)!.set)
    expect(snapshot.get(unit)).toHaveProperty(Unit.key)
    expect(Object.hasOwn(snapshot.get(unit)!, Orders.key)).toBe(own)
    expect(Object.hasOwn(snapshot.get(port)!, Transfer.key)).toBe(own)
  }
})

test('возрождение сбрасывает разведку только проигравшего и сохраняет его собственные дороги', () => {
  const sim = createSim(options)
  const host = testHost(sim)
  const first = connect(host)
  const other = connect(host)
  const who = first.peer.player
  const key = tileKey(-62, -62)
  const owned = paveCode('road', who)
  sim.paving.lay(-61, -62, owned)
  sim.paving.lay(-62, -62, paveCode('road', other.peer.player))
  const bytes = tileBytes(sim.land, -62, -62)
  sim.landMemory.original.set(key, packTile(bytes))
  for (const id of [who, other.peer.player]) {
    sim.paveMemory.known.set(id, new Map([[key, paveCode('road', other.peer.player)], [tileKey(-61, -62), owned]]))
    sim.landMemory.known.set(id, new Map([[key, packTile(bytes) ^ 1]]))
  }
  addDeposit(sim, { x: -62, y: -62, kind: 'lithium', reserve: 100, found: [who, other.peer.player] })
  sim.deposits.ghosts.push({ x: -61, y: -60, kind: 'metal', reserve: 88, players: [who, other.peer.player] })
  for (const [entity, unit, owner] of sim.world.query(Unit, Owner)) {
    if (owner.player === who && unit.type === 'mcv') sim.world.destroy(entity)
  }
  first.inbox.length = 0
  first.peer.receive(JSON.stringify({ type: 'respawn' }))
  expect(first.inbox.some(message => message.type === 'welcome')).toBe(true)
  expect(sim.paveMemory.known.get(who)?.has(key) ?? false).toBe(false)
  expect(sim.landMemory.known.get(who)?.has(key) ?? false).toBe(false)
  expect(sim.landMemory.known.get(other.peer.player)?.has(key)).toBe(true)
  expect(sim.deposits.ghosts[0].players).toEqual([other.peer.player])
  const deposit = first.inbox.find(message => message.type === 'deposits')!
  expect(deposit.deposits.spots).not.toContain(88)
  expect(first.inbox.find(message => message.type === 'paving')?.tiles).toEqual([-61, -62, owned])
})

test('вход второй вкладки до рассылки покрытия не лишает первую вкладку её изменений', () => {
  const sim = createSim(options)
  const host = testHost(sim)
  const first = connect(host)
  const code = paveCode('road', first.peer.player)
  sim.paving.lay(2, 2, code)
  // Между тиком симуляции и следующей рассылкой может подключиться вкладка.
  sim.advance(step)
  expect(sim.paveMemory.learned.get(first.peer.player)?.size).toBe(1)
  const second = connect(host, first.id)
  expect(second.inbox.find(message => message.type === 'paving')?.tiles).toEqual([2, 2, code])
  host.advance(0)
  expect(first.inbox.filter(message => message.type === 'paving').at(-1)?.tiles).toEqual([2, 2, code])
})

test('после смены мира приходит только новая карта, а закрытой вкладке не приходит ни одна', async () => {
  // Управляем только порядком завершения двух сжатий, сеть и хост работают как в игре.
  const finish: (() => void)[] = []
  const original = globalThis.CompressionStream
  globalThis.CompressionStream = class extends TransformStream<BufferSource, Uint8Array<ArrayBuffer>> {
    constructor() {
      const wait = new Promise<void>(resolve => finish.push(resolve))
      super({ flush: () => wait })
    }
  }
  try {
    const host = testHost(createSim(options), 1)
    const client = connect(host)
    const closing = connect(host)
    host.replace(createSim({ ...options, size: 96 }))
    closing.peer.leave()
    finish[1]()
    await Bun.sleep(0)
    expect(client.inbox.filter(message => message.type === 'land')).toHaveLength(1)
    finish[0]()
    await Bun.sleep(0)
    expect(client.inbox.filter(message => message.type === 'land')).toHaveLength(1)
    expect(closing.inbox.some(message => message.type === 'land')).toBe(false)
  } finally {
    for (const resolve of finish) resolve()
    globalThis.CompressionStream = original
  }
})

test('загрузка слота и правка в редакторе сохраняют правила мира, перезапуск принимает новые', () => {
  const server = createLocalServer()
  const port: LocalPort = { onmessage: null, postMessage() {} }
  server.connect(port)
  const control = (message: LocalControl) => port.onmessage!({ data: message })
  const world = createSim({ ...options, rules: { unitAmmo: false, researchScale: 13 } }).save()
  const newOptions = { ...options, rules: { unitAmmo: true, researchScale: 2 } }
  control({ type: 'start', options: newOptions, mode: 'play', battle: DEFAULT_BATTLE_CONFIG, save: world })
  expect(server.host?.sim.rules.unitAmmo).toBe(false)
  expect(server.host?.sim.rules.researchScale).toBe(13)
  control({ type: 'reload', save: { ...world, rules: { ...world.rules, researchScale: 4 } } })
  expect(server.host?.sim.rules.researchScale).toBe(4)
  control({ type: 'restart', options: newOptions, battle: DEFAULT_BATTLE_CONFIG })
  expect(server.host?.sim.rules.researchScale).toBe(2)
})

test('защита новичка видна уже в первом списке игроков', () => {
  const host = testHost(createSim(options))
  const { inbox, peer } = connect(host)
  const roster = inbox.find(message => message.type === 'players')!
  expect(roster.players).toMatchObject([{ player: peer.player, safe: true }])
})

test('возрождение отменяет старые приказы только возродившегося игрока', () => {
  const sim = createSim(options)
  const host = testHost(sim)
  const first = connect(host)
  const second = connect(host)
  for (const [entity, unit, owner] of sim.world.query(Unit, Owner)) {
    if (owner.player === first.peer.player && unit.type === 'mcv') sim.world.destroy(entity)
  }
  const surrender = JSON.stringify({ type: 'command', command: { type: 'surrender' } })
  first.peer.receive(surrender)
  second.peer.receive(surrender)
  first.peer.receive(JSON.stringify({ type: 'respawn' }))
  host.advance(step)
  expect(creditsOf(sim, first.peer.player)).toBeGreaterThan(0)
  expect(creditsOf(sim, second.peer.player)).toBe(0)
})

test('после выхода из союза следующая дельта скрывает место падения уже летящей ракеты', () => {
  const sim = createSim(options)
  const host = testHost(sim)
  const first = connect(host)
  const second = connect(host)
  const owner = first.peer.player
  const viewer = second.peer.player
  offerAlliance(sim, owner, viewer)
  offerAlliance(sim, viewer, owner)
  const id = sim.world.spawn(Missile({ player: owner, fromX: -50, toX: 50 }))
  const flight = () => second.inbox.flatMap(message => message.type === 'delta' ? message.set : [])
    .find(([entity, parts]) => entity === id && parts.Missile)?.[1].Missile
  for (let tick = 0; tick < 12; tick++) host.advance(step)
  expect(flight()).toMatchObject({ toX: 50 })
  second.inbox.length = 0
  exitAlliance(sim, viewer)
  host.advance(step)
  expect(flight()).toMatchObject({ blind: true })
})

test('после замены мира редактор ждёт новые области обзора вкладок', () => {
  const host = testHost(createSim(options), undefined, undefined, { admin: 'ключ' })
  const editor = connect(host)
  const player = connect(host)
  for (const text of ['/admin ключ', '/editor']) {
    host.elapse(500)
    editor.peer.receive(JSON.stringify({ type: 'chat', text }))
  }
  player.peer.receive(JSON.stringify({ type: 'view', left: 51, top: 51, right: 62, bottom: 62 }))
  const views = () => editor.inbox.filter(message => message.type === 'views').at(-1)?.views
  host.advance(step)
  expect(views()).toHaveLength(1)
  host.replace(createSim({ ...options, size: 32 }))
  host.advance(step)
  expect(views()).toEqual([])
})

test('команда без подключённой вкладки не меняет режим игрока', () => {
  const host = testHost(createSim(options), 1)
  const replies: unknown[] = []
  for (const text of ['editor', 'logout', 'admin']) {
    host.command(text, { player: 1, admin: true, reply: message => replies.push(message) })
  }
  expect(replies).toEqual(['editor', 'logout', 'admin'].map(name => ['noCommand', { name }]))
})
