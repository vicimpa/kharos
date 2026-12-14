/** Сотня независимых баз с туманом войны, трубами, рейсами и одновременными приказами. */
import { configuredWorkers } from '@kharos/server/workers'
import { DEFAULT_CONFIG, Terrain, batchLand, setTile } from '@kharos/engine/terrain'
import { ridgeTile } from './ridge'
import type { Entity } from '@kharos/engine/ecs'
import { createListener } from '@kharos/server/listener'
import { LAND } from '@kharos/session/codec'
import { createHost } from '@kharos/session/host'
import { decodeServer, PROTOCOL_VERSION, type ClientMessage } from '@kharos/session/protocol'
import { createSim, type Sim, type SimHooks } from '@kharos/sim'
import { type BuildingType, placeBuilding } from '@kharos/sim/base'
import { Batch, Building, Hauler, Inventory, Path, Shot, Unit } from '@kharos/sim/components'
import { addCredits } from '@kharos/sim/economy'
import { offerAlliance } from '@kharos/sim/players'
import { DEPOSIT_KINDS, addDeposit } from '@kharos/sim/terrain'
import { spawnUnit } from '@kharos/sim/units'
import { until } from './network'
import { tickProfile } from './tickProfile'
import { movementDelivery } from './delivery'
import { tickPauses } from './tickPauses'
import { serverTimer } from './serverTimer'

const args = process.argv.slice(2)
const pauses = tickPauses(args)
const realtime = args.includes('--realtime')
const compensate = args.includes('--compensate')
if (compensate && !realtime) throw new Error('Для --compensate нужен таймер --realtime')
const sockets = args.includes('--ws')
const battle = args.includes('--battle')
const verify = args.includes('--verify')
if (verify && sockets) throw new Error('Для сверки порядка сообщений используйте --verify без --ws')
const roundsArg = args.find(arg => arg.startsWith('--rounds='))
const rounds = roundsArg === undefined ? undefined : Number(roundsArg.split('=')[1])
const fixedWork = verify || args.includes('--fixed-work') || rounds !== undefined
const districts = Number(args.find(arg => arg.startsWith('--districts='))?.split('=')[1] ?? 1)
const [playerCount = '100', tickCount = '360'] = args.filter(arg => !arg.startsWith('--'))
const players = Number(playerCount)
const ticks = Number(tickCount)
const allianceFlags = args.filter(arg => arg === '--alliances' || arg.startsWith('--alliances='))
const alliances = allianceFlags.length ? Number(allianceFlags[0].split('=')[1]) : undefined
if (alliances !== undefined && (allianceFlags.length > 1 || !/^--alliances=\d+$/.test(allianceFlags[0]) || alliances * 2 > players)) {
  throw new Error('Укажите --alliances=N один раз. Для каждой пары нужны два игрока')
}
if (![players, ticks, districts].every(Number.isSafeInteger) || players < 1 || players > 100 || ticks < 1 || districts < 1 || districts > 3 ||
    (rounds !== undefined && (!Number.isSafeInteger(rounds) || rounds < 1))) {
  throw new Error('bun tools/playtest/scale.ts [игроков 1–100] [тиков] [--ws] [--realtime [--compensate] | --yield-every=N --yield-offset=K] [--districts=1–3] [--battle] [--alliances=N] [--fixed-work] [--rounds=N] [--verify]')
}
const roster = Array.from({ length: players }, (_, i) => i + 1)
const profile = tickProfile()
// В боевом сценарии у южного края карты сходятся первые отряды всех игроков. Остальные идут у баз.
const columns = Math.ceil(Math.sqrt(players))
const rows = Math.ceil(players / columns)
const fieldHeight = rows * 16 + 32
const height = Math.max(960, 88 * Math.ceil(players * districts / 10) + 80) + (battle ? fieldHeight : 0)
const hooks: SimHooks = { ...profile.hooks, rows: configuredWorkers() }
// Таймер может перешагнуть границу волны. Выпускаем принятые хостом приказы перед нужным шагом.
let nextMove = 12
const pending: Parameters<Sim['send']>[] = []
if (realtime) hooks.systems = list => [
  ['moveOrders', (_, time) => {
    if (time.tick !== nextMove) return
    if (pending.length !== sites.length) throw new Error(`К тику ${nextMove + 1} хост получил ${pending.length} из ${sites.length} приказов идти`)
    for (const [player, command] of pending) sendToSim(player, command)
    pending.length = 0
  }],
  ...profile.hooks.systems!(list),
]
const sim = createSim({ generator: { ...DEFAULT_CONFIG, blank: true }, size: 960, height, rules: { techTree: false, protection: 0 } }, hooks)
const sendToSim = sim.send.bind(sim)
const centerY = sim.bounds.bottom - fieldHeight / 2
const sites = Array.from({ length: players * districts }, (_, i) => ({ player: roster[i % players], x: -430 + 88 * (i % 10), y: sim.bounds.top + 50 + 88 * Math.floor(i / 10) }))
batchLand(sim.land, () => {
  for (const { x, y } of sites) for (let dy = -9; dy <= 30; dy++) for (let dx = -28; dx <= 28; dx++) {
    const barrier = dx === 0 && dy >= 10 && dy < 29
    if (barrier) ridgeTile(sim.land, x + dx, y + dy)
    else setTile(sim.land, x + dx, y + dy, { terrain: Terrain.Rock, tier: 0, cliff: false, biome: 0 })
  }
})
const bases = sites.map(({ player, x, y }, at) => {
  const put = (type: BuildingType, dx: number, dy: number) => placeBuilding(sim.world, type, x + dx, y + dy, player)
  put('command', 0, 0)
  put('generator', 0, -4)
  put('generator', 6, -4)
  put('factory', 8, 1)
  put('radar', -9, 0)
  put('lab', -7, -5)
  put('smelter', 5, 5)
  const smelter = put('smelter', -13, 5)
  const store = put('metalYard', -17, 5)
  put('metalYard', 10, 5)
  for (const dx of [-5, 13]) {
    addDeposit(sim, { kind: 'metal', x: x + dx, y: y + 5, reserve: DEPOSIT_KINDS.metal.max })
    put('mine', dx, 5)
  }
  for (let i = -3; i <= 16; i++) put('pipe', i, 4)
  for (const dx of [-14, -10, -6, 8, 12, 16]) put('turret', dx, -7)
  const ammo = put('ammoBunker', -4, -5)
  sim.world.get(ammo, Inventory)!.items.ammo = 180
  const trucks = Array.from({ length: 10 }, (_, i) => spawnUnit(sim, 'truck', player, x - 17 + i, y + 8))
  const fighting = battle && at < players
  const startX = fighting ? (at % columns - (columns - 1) / 2) * 16 - 4 : x - 23
  const startY = fighting ? centerY + (Math.floor(at / columns) - (rows - 1) / 2) * 16 - 4 : y + 14
  const width = fighting ? 6 : 9
  const spacing = fighting ? 1.5 : 1
  const units: Entity[] = Array.from({ length: 36 }, (_, i) => spawnUnit(sim, i % 3 ? 'tank' : 'infantry', player,
    startX + i % width * spacing, startY + Math.floor(i / width) * spacing))
  return { player, x, y, trucks, units, smelter, store, fighting }
})
// При нуле пар сохраняем те же счета игроков для сравнения стоимости общего обзора.
if (alliances !== undefined) {
  for (const player of roster) addCredits(sim, player, 2500)
  for (let first = 1; first <= alliances * 2; first += 2) {
    const second = first + 1
    if (offerAlliance(sim, first, second) !== 'offered' || offerAlliance(sim, second, first) !== 'allied') {
      throw new Error(`Не удалось объединить игроков ${first} и ${second}`)
    }
  }
}
let bytes = 0
// Сверяем только синхронные кадры партии после входа всех игроков. Включаем границы и адресата каждого сообщения.
let messages: Bun.CryptoHasher | undefined
const token = (player: number) => `test-${player}`
// Для сравнения версий объём рассылки за тик не должен зависеть от скорости симуляции.
const budget = { bytes: 256 * 1024, ms: fixedWork ? Infinity : undefined, rounds }
const views = bases.slice(0, players).map(({ x, y }) => battle
  ? { left: -26, top: centerY - 21, right: 26, bottom: centerY + 22 }
  : { left: x - 25, top: y - 10, right: x + 27, bottom: y + 33 })
const delivery = sockets ? movementDelivery(views, bases.slice(players, players * 2).map(base => new Set<number>(base.units))) : undefined
const host = createHost(sim, undefined, { players: Object.fromEntries(roster.map(player => [token(player), player])), names: {} }, {
  budget, replicationPhase: profile.replicationPhase,
  onReplicationFrame(frame) {
    profile.replicationFrame(frame)
    delivery?.report(frame)
  },
})
// В stdout должен остаться один JSON-отчёт, включая прогоны с сокетами.
const listener = sockets ? createListener(
  host, 0, { connections: 0, connectsPerMinute: 0, newPlayersPerHour: 0 }, '', () => false, '127.0.0.1', console.error,
)() : undefined
const steps = new Map<number, number>()
let failure: Error | undefined
const connect = async (player: number) => {
  // Карта сжимается асинхронно. Иначе при первой паузе она попадёт в байты и контрольную сумму партии.
  let hasLand = false
  if (!listener) {
    const peer = host.join(frame => {
      if (typeof frame !== 'string' && frame[0] === LAND) hasLand = true
      const size = typeof frame === 'string' ? Buffer.byteLength(frame) : frame.byteLength
      bytes += size
      if (messages) messages.update(player + '/' + typeof frame + '/' + size + '/').update(frame)
    }, token(player))
    if (peer.player !== player) throw new Error(`Игрок ${player} не подключился`)
    await until(`Игрок ${player} не получил карту`, () => hasLand)
    return (message: ClientMessage) => peer.receive(JSON.stringify(message))
  }
  const socket = new WebSocket(`ws://127.0.0.1:${listener.port}/?id=${token(player)}&version=${PROTOCOL_VERSION}`)
  socket.binaryType = 'arraybuffer'
  socket.addEventListener('error', () => { failure ??= new Error(`Ошибка WebSocket игрока ${player}`) })
  socket.addEventListener('close', () => { failure ??= new Error(`Соединение игрока ${player} закрыто`) })
  socket.addEventListener('message', ({ data }) => {
    try {
      bytes += typeof data === 'string' ? Buffer.byteLength(data) : (data as ArrayBuffer).byteLength
      const message = decodeServer(data)
      if (message.type === 'refused' || (message.type === 'welcome' && message.player !== player)) throw new Error(`Игрок ${player} не подключился`)
      if (message.type === 'land') hasLand = true
      if (message.type === 'delta') {
        delivery!.receive(player, message.tick, message.motion, message.remove)
        if (message.tick) pauses?.received()
        steps.set(player, message.tick)
      }
    } catch (error) {
      failure ??= error instanceof Error ? error : new Error(String(error))
    }
  })
  await until(`Игрок ${player} не получил карту и первый кадр`, () => (hasLand && steps.has(player)) || !!failure)
  if (failure) throw failure
  return (message: ClientMessage) => socket.send(JSON.stringify(message))
}

try {
  const peers = await Promise.all(roster.map(connect))
  const send = (player: number, message: ClientMessage) => peers[player - 1](message)
  let orders = 0
  sim.send = (player, command) => {
    if (realtime && command.type === 'move') pending.push([player, command])
    else sendToSim(player, command)
    orders++
  }
  bases.forEach(({ player, trucks, smelter, store }, i) => {
    if (i < players) send(player, { type: 'view', ...views[i] })
    send(player, { type: 'command', command: { type: 'route', units: trucks.slice(0, 2), stops: [smelter, store] } })
  })
  if (listener) await until('Хост не получил маршруты', () => orders === bases.length || !!failure)
  if (failure) throw failure
  const sendMoves = () => {
    bases.forEach(({ player, x, y, units, fighting }) => {
      const goal = fighting ? { x: 0, y: centerY } : { x: x + (nextMove % 240 < 120 ? 19 : -19), y: y + 18 }
      send(player, { type: 'command', command: { type: 'move', units, ...goal } })
    })
  }
  if (realtime && nextMove < ticks) {
    sendMoves()
    if (listener) await until('Хост не получил приказы идти', () => pending.length === bases.length || !!failure)
    if (failure) throw failure
  }
  profile.attach(sim)
  bytes = 0
  if (verify) messages = new Bun.CryptoHasher('sha256')
  const timers = { maxBatches: 0, maxTruckJobs: 0, maxPaths: 0, maxShots: 0, maxWait: 0, maxDeferred: 0, checked: 0, motions: 0, overBudget: 0 }
  let yieldMs: number | undefined
  let frames = 0
  const advance = (seconds: number) => {
    if (failure) throw failure
    const i = sim.time.tick
    const start = performance.now()
    const advanced = host.advance(seconds)
    const ms = performance.now() - start
    const moveOrders = sim.time.tick > nextMove ? bases.length : 0
    const call = profile.sample(ms, sim.time.tick, moveOrders, advanced, nextMove + 1)
    // При нуле шагов host.sending всё ещё содержит счётчики предыдущей рассылки.
    if (!advanced) return call
    frames++
    const overBudget = ms > sim.time.step * 1000
    if (overBudget) timers.overBudget++
    pauses?.sample({ tick: sim.time.tick, hostMs: ms, simMs: call.simMs, moveOrders, overBudget, yieldMs })
    timers.maxBatches = Math.max(timers.maxBatches, sim.world.count(Batch))
    timers.maxPaths = Math.max(timers.maxPaths, sim.world.count(Path))
    timers.maxShots = Math.max(timers.maxShots, sim.world.count(Shot))
    if (i % 5 === 0 || i % 5 + advanced > 5) {
      let jobs = 0
      for (const [, hauler] of sim.world.query(Hauler)) if (hauler.from >= 0 || hauler.to >= 0 || hauler.route.length) jobs++
      timers.maxTruckJobs = Math.max(timers.maxTruckJobs, jobs)
    }
    timers.maxWait = Math.max(timers.maxWait, host.sending.waited)
    timers.maxDeferred = Math.max(timers.maxDeferred, host.sending.deferred)
    timers.checked += host.sending.checked
    timers.motions += host.sending.motions
    if (moveOrders) {
      nextMove += 120
      if (realtime && nextMove < ticks) sendMoves()
    }
    return call
  }
  const timer = realtime ? serverTimer(sim.time, ticks, advance, compensate ? 'compensated' : 'interval') : undefined
  const started = performance.now()
  if (timer) await timer.run()
  else for (let i = 0; i < ticks; i++) {
    if (i === nextMove) {
      const expected = orders + bases.length
      sendMoves()
      if (listener) await until('Хост не получил приказы идти', () => orders === expected || !!failure)
    }
    advance(sim.time.step)
    yieldMs = undefined
    if (pauses?.due(i + 1)) {
      const before = performance.now()
      await Bun.sleep(0)
      yieldMs = performance.now() - before
    }
    if (failure) throw failure
  }
  if (listener) await until('Клиенты не получили последний тик', () =>
    !!failure || (steps.size === players && [...steps.values()].every(tick => tick === sim.time.tick)))
  const wallMs = performance.now() - started
  if (failure) throw failure
  const received = delivery?.summary()
  if (received && received.frames !== frames * players) throw new Error('Число кадров на хосте и у клиентов различается')
  if (received && received.records !== timers.motions) throw new Error('Число записей движения на хосте и у клиентов различается')
  if (received && (received.byPlayer.reduce((sum, p) => sum + p.checked, 0) !== timers.checked ||
      Math.max(...received.byPlayer.map(p => p.maxWait)) !== timers.maxWait)) {
    throw new Error('Статистика очередей игроков не совпала с итогами хоста')
  }
  const hash = fixedWork ? new Bun.CryptoHasher('sha256').update(JSON.stringify(sim.save().world)).digest('hex') : undefined
  console.log(JSON.stringify({ hash, messages: messages?.digest('hex'), transport: sockets ? 'websocket' : 'in-process', battle, players, districts, rounds, orders, entities: sim.world.size,
    buildings: sim.world.count(Building), units: sim.world.count(Unit), alliances, ...timers, bytes, wallMs, frames, received,
    timer: timer?.summary(), tickPauses: pauses?.summary(), ...profile.summary() }, null, 2))
} finally {
  await listener?.stop(true)
  sim.destroy()
}
