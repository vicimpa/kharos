import { expect, test } from 'bun:test'
import { DEFAULT_CONFIG, Terrain, terrainAt, tileBytes } from '@kharos/engine/terrain'
import { createHost, type Host } from '@kharos/session/host'
import { decodeServer } from '@kharos/session/protocol'
import { createReplica, type Replica } from '@kharos/session/replica'
import { Owner, Position, Unit, createSim, type Sim } from '@kharos/sim'
import { placeBuilding } from '@kharos/sim/buildings'
import { createLandMemory, editTile, knownEdits, saveLandMemory } from '@kharos/sim/landMemory'
import { paint } from '@kharos/sim/editor'
import { spawnUnit } from '@kharos/sim/units'
import { throughJson } from './throughJson'

const STEP = 1 / 20

/** Клиент на хосте напрямую; карта мира приходит асинхронно — после неё надо подождать, см. settle. */
function join(host: Host, id?: string) {
  let replica: Replica | undefined
  let issued: string | undefined
  const peer = host.join((data) => {
    const message = decodeServer(data)
    if (message.type === 'welcome' && !replica) {
      issued = message.id
      replica = createReplica(message, (reply) => peer.receive(reply), () => peer.leave())
    } else replica!.receive(message)
  }, id)
  return { peer, sim: replica!, id: issued! }
}

/** Сжатие и разбор карты идут промисами: даём им дойти. */
const settle = () => Bun.sleep(30)

const ownUnit = (sim: Sim, player: number) => {
  for (const [, , position, owner] of sim.world.query(Unit, Position, Owner)) if (owner.player === player) return { x: Math.floor(position.x), y: Math.floor(position.y) }
  throw new Error('нет юнитов')
}

/** Тайл, который игрок не видит и не видел: в дальнем углу карты от его юнитов. */
const hidden = (sim: Sim, player: number) => {
  const { x, y } = ownUnit(sim, player)
  const target = { x: x > 0 ? -100 : 100, y: y > 0 ? -100 : 100 }
  expect(sim.vision.sees(player, target.x, target.y)).toBe(false)
  return target
}

const rock = { terrain: Terrain.Rock, biome: 0, tier: 1, cliff: false }
const swamp = { terrain: Terrain.Swamp, biome: 0, tier: 0, cliff: false }

test('память карты читает прежние записи KHRS с нулевым тайлом и старшим битом байта рельефа', () => {
  const original = [-33, -32, 0, 0, 0, 0, 31, 32, 3, 255, 247, 232]
  const changed = [31, 32, 3, 128, 45, 193]
  const saved = { original, known: { 1: [...original.slice(0, 6), ...changed], 2: original } }
  const memory = createLandMemory(saved)
  expect(saveLandMemory(memory)).toEqual(saved)
  expect(knownEdits(memory, 1)).toEqual(changed)
  expect(knownEdits(memory, 2)).toEqual([])
})

test('правку в тумане игрок не узнаёт, пока не увидит; на виду — узнаёт сразу', async () => {
  const host = createHost(createSim({ generator: DEFAULT_CONFIG, size: 256 }))
  const client = join(host)
  host.advance(STEP)
  await settle()
  client.sim.advance(0)

  const near = ownUnit(host.sim, 1)
  const far = hidden(host.sim, 1)
  const before = terrainAt(client.sim.land, far.x, far.y)
  const changed = before === Terrain.Swamp ? rock : swamp
  editTile(host.sim, near.x, near.y, changed === rock ? swamp : rock)
  editTile(host.sim, far.x, far.y, changed)
  host.advance(STEP)
  client.sim.advance(0)
  await settle()
  expect(terrainAt(client.sim.land, near.x, near.y)).toBe(terrainAt(host.sim.land, near.x, near.y))
  expect(terrainAt(client.sim.land, far.x, far.y)).toBe(before)

  // Новая вкладка того же игрока получает ту же карту: правку на виду — да, в тумане — нет.
  const second = join(host, client.id)
  await settle()
  expect(terrainAt(second.sim.land, near.x, near.y)).toBe(terrainAt(host.sim.land, near.x, near.y))
  expect(terrainAt(second.sim.land, far.x, far.y)).toBe(before)

  // Своё здание у дальнего тайла открывает его: правка доходит.
  placeBuilding(host.sim.world, 'turret', far.x + 1, far.y + 1, 1)
  // Обзор пересчитывается не каждый тик, см. VISION_TICKS.
  for (let i = 0; i < 10; i++) host.advance(STEP)
  client.sim.advance(0)
  await settle()
  expect(terrainAt(client.sim.land, far.x, far.y)).toBe(changed.terrain)
})

test('знание игроков о карте переживает сохранение', () => {
  const sim = createSim({ generator: DEFAULT_CONFIG, size: 256 })
  sim.advance(STEP)
  const host = createHost(sim)
  join(host)
  host.advance(STEP)
  const near = ownUnit(host.sim, 1)
  editTile(host.sim, near.x, near.y, terrainAt(host.sim.land, near.x, near.y) === Terrain.Rock ? swamp : rock)
  host.advance(STEP)
  const edits = knownEdits(host.sim.landMemory, 1)
  expect(edits.length).toBe(6)
  const loaded = createSim(throughJson(host.sim.save()))
  expect(knownEdits(loaded.landMemory, 1)).toEqual(edits)
  expect(terrainAt(loaded.land, near.x, near.y)).toBe(terrainAt(host.sim.land, near.x, near.y))
})

test('живой редактор меняет вершины на своей карте, игрок видит кисть по обзору и после повторного входа', async () => {
  const sim = createSim({ generator: { ...DEFAULT_CONFIG, blank: true }, size: 128 })
  const scout = spawnUnit(sim, 'truck', 1, 0, 0)
  // Эта гора уже была на исходной карте до начала партии.
  paint(sim, 35, 0, 5, { terrain: Terrain.Mountain })
  const host = createHost(sim, undefined, { players: { observer: 1 }, names: {} }, { admin: 'правка' })
  const client = join(host, 'observer')
  const editor = join(host, 'observer')
  editor.sim.say('/admin правка')
  await Bun.sleep(510)
  editor.sim.say('/editor')
  expect(editor.sim.editor).toBe(true)
  const region = (land: Sim['land']) => {
    const bytes = []
    for (let y = -4; y <= 4; y++) for (let x = 25; x <= 39; x++) bytes.push(...tileBytes(land, x, y))
    return bytes
  }
  const original = region(sim.land)
  editor.sim.edit({ op: 'paint', x: 28, y: 0, size: 5, brush: { terrain: Terrain.Mountain } })
  editor.sim.edit({ op: 'paint', x: 37, y: 0, size: 1, brush: { terrain: Terrain.Swamp, shape: 'spray' } })
  editor.sim.edit({ op: 'paint', x: 1, y: 0, size: 3, brush: { terrain: Terrain.Swamp, shape: 'circle' } })
  for (let i = 0; i < 5; i++) host.advance(STEP)
  client.sim.advance(0)
  editor.sim.advance(0)
  await settle()
  expect(region(editor.sim.land)).toEqual(region(sim.land))
  expect(terrainAt(editor.sim.land, 28, 0)).toBe(Terrain.Mountain)
  expect(terrainAt(editor.sim.land, 35, 0)).toBe(Terrain.Rock)
  expect(terrainAt(client.sim.land, 1, 0)).toBe(Terrain.Swamp)
  expect(region(client.sim.land)).toEqual(original)
  const rejoined = join(host, 'observer')
  await settle()
  expect(rejoined.sim.land.loaded).toBe(true)
  expect(region(rejoined.sim.land)).toEqual(original)
  expect(terrainAt(rejoined.sim.land, 1, 0)).toBe(Terrain.Swamp)
  sim.world.set(scout, Position, { x: 32, y: 0 })
  for (let i = 0; i < 10; i++) host.advance(STEP)
  rejoined.sim.advance(0)
  expect(terrainAt(rejoined.sim.land, 35, 0)).toBe(Terrain.Rock)
  expect(terrainAt(rejoined.sim.land, 28, 0)).toBe(Terrain.Mountain)
})
