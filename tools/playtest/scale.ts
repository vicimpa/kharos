/** Сотня независимых баз с туманом войны, трубами, рейсами и одновременными приказами. */
import { DEFAULT_CONFIG, Terrain, batchLand, setTile } from '@kharos/engine/terrain'
import type { Entity } from '@kharos/engine/ecs'
import { createListener } from '@kharos/server/listener'
import { createHost } from '@kharos/session/host'
import { decodeServer, PROTOCOL_VERSION, type ClientMessage } from '@kharos/session/protocol'
import { createSim } from '@kharos/sim'
import { type BuildingType, placeBuilding } from '@kharos/sim/base'
import { Batch, Building, Hauler, Inventory, Path, Unit } from '@kharos/sim/components'
import { DEPOSIT_KINDS, addDeposit } from '@kharos/sim/terrain'
import { spawnUnit } from '@kharos/sim/units'
import { until } from './network'
import { tickProfile } from './tickProfile'

const args = process.argv.slice(2)
const sockets = args.includes('--ws')
const fixedWork = args.includes('--fixed-work')
const districts = Number(args.find(arg => arg.startsWith('--districts='))?.split('=')[1] ?? 1)
const [playerCount = '100', tickCount = '360'] = args.filter(arg => !arg.startsWith('--'))
const players = Number(playerCount)
const ticks = Number(tickCount)
if (![players, ticks, districts].every(Number.isSafeInteger) || players < 1 || players > 100 || ticks < 1 || districts < 1 || districts > 3) {
  throw new Error('bun tools/playtest/scale.ts [игроков 1–100] [тиков] [--ws] [--districts=1–3] [--fixed-work]')
}
const roster = Array.from({ length: players }, (_, i) => i + 1)
const profile = tickProfile()
const height = Math.max(960, 88 * Math.ceil(players * districts / 10) + 80)
const sim = createSim({ generator: { ...DEFAULT_CONFIG, blank: true }, size: 960, height, rules: { techTree: false, protection: 0 } }, profile.hooks)
const sites = Array.from({ length: players * districts }, (_, i) => ({ player: roster[i % players], x: -430 + 88 * (i % 10), y: sim.bounds.top + 50 + 88 * Math.floor(i / 10) }))
batchLand(sim.land, () => {
  for (const { x, y } of sites) for (let dy = -9; dy <= 30; dy++) for (let dx = -28; dx <= 28; dx++) {
    const barrier = dx === 0 && dy >= 10 && dy < 29
    setTile(sim.land, x + dx, y + dy, { terrain: barrier ? Terrain.Mountain : Terrain.Rock, tier: 0, cliff: false, biome: 0 })
  }
})
const bases = sites.map(({ player, x, y }) => {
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
  const units: Entity[] = Array.from({ length: 36 }, (_, i) => spawnUnit(sim, i % 3 ? 'tank' : 'infantry', player, x - 23 + i % 9, y + 14 + Math.floor(i / 9)))
  return { player, x, y, trucks, units, smelter, store }
})
let bytes = 0
const token = (player: number) => `test-${player}`
// Для сравнения версий объём рассылки за тик не должен зависеть от скорости симуляции.
const budget = { bytes: 256 * 1024, ms: fixedWork ? Infinity : undefined }
const host = createHost(sim, undefined, { players: Object.fromEntries(roster.map(player => [token(player), player])), names: {} }, { budget })
const listener = sockets ? createListener(host, 0, { connections: 0, connectsPerMinute: 0, newPlayersPerHour: 0 }, '', () => false, '127.0.0.1')() : undefined
const steps = new Map<number, number>()
let failure: Error | undefined
const connect = async (player: number) => {
  if (!listener) {
    const peer = host.join(frame => { bytes += typeof frame === 'string' ? Buffer.byteLength(frame) : frame.byteLength }, token(player))
    if (peer.player !== player) throw new Error(`Игрок ${player} не подключился`)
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
      if (message.type === 'delta') steps.set(player, message.tick)
    } catch (error) {
      failure ??= error instanceof Error ? error : new Error(String(error))
    }
  })
  await until(`Игрок ${player} не получил первый кадр`, () => steps.has(player) || !!failure)
  if (failure) throw failure
  return (message: ClientMessage) => socket.send(JSON.stringify(message))
}

try {
  const peers = await Promise.all(roster.map(connect))
  const send = (player: number, message: ClientMessage) => peers[player - 1](message)
  let orders = 0
  const sendToSim = sim.send.bind(sim)
  sim.send = (player, command) => {
    sendToSim(player, command)
    orders++
  }
  bases.forEach(({ player, x, y, trucks, smelter, store }, i) => {
    if (i < players) send(player, { type: 'view', left: x - 25, top: y - 10, right: x + 27, bottom: y + 33 })
    send(player, { type: 'command', command: { type: 'route', units: trucks.slice(0, 2), stops: [smelter, store] } })
  })
  if (listener) await until('Хост не получил маршруты', () => orders === bases.length || !!failure)
  if (failure) throw failure
  profile.attach(sim)
  bytes = 0
  const timers = { maxBatches: 0, maxTruckJobs: 0, maxPaths: 0, maxWait: 0, maxDeferred: 0, overBudget: 0 }
  for (let i = 0; i < ticks; i++) {
    if (i % 120 === 12) {
      const expected = orders + bases.length
      bases.forEach(({ player, x, y, units }) => {
        send(player, { type: 'command', command: { type: 'move', units, x: x + (i % 240 < 120 ? 19 : -19), y: y + 18 } })
      })
      if (listener) await until('Хост не получил приказы идти', () => orders === expected || !!failure)
    }
    const start = performance.now()
    host.advance(sim.time.step)
    const ms = performance.now() - start
    profile.sample(ms, sim.time.tick)
    if (ms > sim.time.step * 1000) timers.overBudget++
    timers.maxBatches = Math.max(timers.maxBatches, sim.world.count(Batch))
    timers.maxPaths = Math.max(timers.maxPaths, sim.world.count(Path))
    if (i % 5 === 0) {
      let jobs = 0
      for (const [, hauler] of sim.world.query(Hauler)) if (hauler.from >= 0 || hauler.to >= 0 || hauler.route.length) jobs++
      timers.maxTruckJobs = Math.max(timers.maxTruckJobs, jobs)
    }
    timers.maxWait = Math.max(timers.maxWait, host.sending.waited)
    timers.maxDeferred = Math.max(timers.maxDeferred, host.sending.deferred)
    if (listener && i % 4 === 3) await Bun.sleep(0)
    if (failure) throw failure
  }
  if (listener) await until('Клиенты не получили последний тик', () =>
    !!failure || (steps.size === players && [...steps.values()].every(tick => tick === sim.time.tick)))
  if (failure) throw failure
  const hash = fixedWork ? new Bun.CryptoHasher('sha256').update(JSON.stringify(sim.save().world)).digest('hex') : undefined
  console.log(JSON.stringify({ hash, transport: sockets ? 'websocket' : 'in-process', players, districts, orders, entities: sim.world.size,
    buildings: sim.world.count(Building), units: sim.world.count(Unit), ...timers, bytes, ...profile.summary() }, null, 2))
} finally {
  await listener?.stop(true)
  sim.destroy()
}
