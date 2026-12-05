import type { Entity } from '@kharos/engine/ecs'
import { type Sim, createSim } from '@kharos/sim'
import { canDeploy, placeBuilding } from '@kharos/sim/base'
import { Building, Owner, Position, Unit } from '@kharos/sim/components'
import { creditsOf } from '@kharos/sim/economy'
import { DEFAULT_BATTLE_CONFIG } from '@kharos/sim/settings'
import { expect, test } from 'bun:test'
import { createHost, type Host } from '@kharos/session/host'
import { createLocalServer, createWorld, type LocalPort } from '@kharos/session/local'
import { decodeServer, type ServerMessage } from '@kharos/session/protocol'
import { DEFAULT_CONFIG, Terrain, batchLand, setTile, tileBytes } from '@kharos/engine/terrain'

const options = (size: number, height = size) => ({ size, height, generator: { ...DEFAULT_CONFIG, blank: true } })

function connect(host: Host, id?: string) {
  const messages: ServerMessage[] = []
  const peer = host.join(data => messages.push(decodeServer(data)), id)
  const welcome = messages.find(message => message.type === 'welcome')!
  return { peer, id: welcome.id, messages }
}

function mcvOf(sim: Sim, who: number) {
  for (const [id, unit, owner] of sim.world.query(Unit, Owner)) if (unit.type === 'mcv' && owner.player === who) return id
  throw new Error('В стартовом отряде отсутствует MCV')
}

/** Редакторская песчаная карта с ровно одной площадкой 3×3 в каждой указанной точке. */
function mapWithSites(size: number, height: number, centers: number[]) {
  const sim = createSim(options(size, height))
  const { left, top, right, bottom } = sim.bounds
  batchLand(sim.land, () => {
    for (let y = top; y < bottom; y++) for (let x = left; x < right; x++) {
      const rock = Math.abs(y) <= 1 && centers.some(cx => Math.abs(x - cx) <= 1)
      setTile(sim.land, x, y, { terrain: rock ? Terrain.Rock : Terrain.Sand, biome: 0, tier: rock ? 1 : 0, cliff: false })
    }
  })
  return sim
}

test('генерация малой карты сохраняет seed, даёт шестерым место и разворачивает базу реальным приказом', () => {
  for (const seed of [0, 4, 16, 25, 34, 37, 38, 41, 42, 52]) {
    const config = { size: 64, generator: { ...DEFAULT_CONFIG, seed } }
    const a = createWorld(config, 'play', DEFAULT_BATTLE_CONFIG)
    const b = createWorld(config, 'play', DEFAULT_BATTLE_CONFIG)
    const land = a.save().land
    const natural = createSim(config)
    for (let y = -3; y <= 3; y++) for (let x = -3; x <= 3; x++) {
      expect(tileBytes(a.land, x, y)[1]).toBe(tileBytes(natural.land, x, y)[1])
    }
    expect(b.save().land).toEqual(land)
    expect(a.options.generator.seed).toBe(seed)
    expect(a.world.count(Unit)).toBe(6)
    const unit = mcvOf(a, 1)
    expect(canDeploy(a, 1, unit)).toBe(true)
    a.send(1, { type: 'deploy', unit })
    for (let i = 0; i < 80; i++) a.advance(a.time.step)
    expect(a.world.alive(unit)).toBe(false)
    expect(a.world.count(Building)).toBe(1)
    expect(createSim(a.save()).save().land).toEqual(land)
  }
  const ordinary = { size: 256, generator: { ...DEFAULT_CONFIG, seed: 177 } }
  expect(createWorld(ordinary, 'play', DEFAULT_BATTLE_CONFIG).save().land).toEqual(createSim(ordinary).save().land)
})

test('хост находит единственное основание за 64 тайла, бережёт карту, резервирует MCV и повторно пускает владельца', () => {
  const edited = mapWithSites(256, 24, [-105])
  // В файле редактора уже есть владелец, хотя у него ещё нет сетевого токена.
  placeBuilding(edited.world, 'wall', 30, 2, 1)
  const source = edited.save()
  const sim = createSim(source)
  const host = createHost(sim)
  const first = connect(host)
  expect(first.peer.player).toBe(2)
  const unit = mcvOf(sim, 2)
  expect(sim.world.get(unit, Position)).toMatchObject({ x: -104.5, y: 0.5 })
  expect(canDeploy(sim, 2, unit)).toBe(true)
  const before = host.save()
  expect(() => connect(host)).toThrow()
  expect(host.peers).toBe(1)
  expect(host.save().players).toEqual(before.players)
  expect(sim.save().world).toEqual(before.sim.world)
  expect(connect(host, first.id).peer.player).toBe(2)
  expect(sim.save().land).toEqual(source.land)
})

test('соседние MCV сохраняют право развернуть обе базы в один тик', () => {
  const sim = mapWithSites(96, 24, [-22, -15, 19])
  const host = createHost(sim)
  const players = [connect(host).peer.player, connect(host).peer.player]
  for (const player of players) sim.send(player, { type: 'deploy', unit: mcvOf(sim, player) })
  for (let i = 0; i < 80; i++) host.advance(sim.time.step)
  expect(sim.world.count(Building)).toBe(2)
  expect(() => connect(host)).toThrow()
})

test('отказ в возрождении сохраняет отряд, счёт и туман, после освобождения места повтор срабатывает', () => {
  const sim = mapWithSites(40, 24, [0])
  const host = createHost(sim)
  const { peer, messages } = connect(host)
  sim.world.destroy(mcvOf(sim, peer.player))
  const wall = placeBuilding(sim.world, 'wall', 0, 0, 7)
  const before = sim.save()
  peer.receive(JSON.stringify({ type: 'respawn' }))
  expect(sim.save().world).toEqual(before.world)
  expect(sim.save().explored).toEqual(before.explored)
  expect(messages.some(message => message.type === 'chat' && message.lines.some(line => Array.isArray(line.text) && line.text[0] === 'noStartingSite'))).toBe(true)
  sim.world.destroy(wall)
  peer.receive(JSON.stringify({ type: 'respawn' }))
  expect(canDeploy(sim, peer.player, mcvOf(sim, peer.player))).toBe(true)
  expect(sim.world.count(Unit)).toBe(6)
  expect(creditsOf(sim, peer.player)).toBe(1500)
})

test('пустой редакторский файл и карта меньше основания не превращаются в игровую площадку при входе', () => {
  const edited = mapWithSites(32, 24, [])
  const save = edited.save()
  for (const sim of [edited, createSim(save)]) {
    const host = createHost(sim)
    expect(() => connect(host)).toThrow()
    expect(host.peers).toBe(0)
    expect(host.save().players).toEqual({})
    expect(sim.save().land).toEqual(save.land)
  }
  const server = createLocalServer()
  const received: ServerMessage[] = []
  const port: LocalPort = { onmessage: null, postMessage: data => received.push(decodeServer(data as string)) }
  server.connect(port)
  port.onmessage!({ data: { type: 'start', options: options(2), mode: 'play', battle: DEFAULT_BATTLE_CONFIG } })
  expect(received).toContainEqual({ type: 'refused', reason: ['noStartingSite'] })
  expect(server.host).toBeNull()
})

test('локальная загрузка редакторской карты и неудачный перезапуск сохраняют действующую сессию', () => {
  const save = mapWithSites(32, 24, []).save()
  const server = createLocalServer()
  const messages: ServerMessage[] = []
  const port: LocalPort = { onmessage: null, postMessage: data => {
    if (typeof data === 'string') messages.push(decodeServer(data))
  } }
  server.connect(port)
  port.onmessage!({ data: { type: 'start', save, options: options(32, 24), mode: 'play', battle: DEFAULT_BATTLE_CONFIG } })
  const before = server.host!.sim
  expect(before.save().land).toEqual(save.land)
  expect(before.save().world).toEqual(save.world)
  port.onmessage!({ data: { type: 'restart', options: options(2), battle: DEFAULT_BATTLE_CONFIG } })
  expect(server.host!.sim).toBe(before)
  expect(messages.some(message => message.type === 'chat' && message.lines.some(line => Array.isArray(line.text) && line.text[0] === 'noStartingSite'))).toBe(true)
  port.onmessage!({ data: { type: 'restart', options: options(16, 5), battle: DEFAULT_BATTLE_CONFIG } })
  expect(server.host!.sim.world.count(Unit)).toBe(6)
})

test('новая песчаная карта готовит площадку без генерации всех далёких чанков', () => {
  const size = 2048
  const sim = createWorld(options(size), 'play', DEFAULT_BATTLE_CONFIG)
  expect(canDeploy(sim, 1, mcvOf(sim, 1))).toBe(true)
  expect(sim.land.owned[0]).toBeUndefined()
  expect(sim.land.owned.at(-1)).toBeUndefined()
})

test('локальный старт даёт MCV площадку для немедленного разворота на разных картах', () => {
  for (const seed of [0, 3, 10, 52, 177]) {
    const sim = createWorld({ generator: { ...DEFAULT_CONFIG, seed }, size: 256 }, 'play', DEFAULT_BATTLE_CONFIG)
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
