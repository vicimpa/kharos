import type { Replica } from '@kharos/session/replica'
import { expect, test } from 'bun:test'
import { DEFAULT_CONFIG, Terrain, terrainAt, tileBytes } from '@kharos/engine/terrain'
import { testHost, join } from '../../fixtures/match'
import { type GameView, createSim } from '@kharos/sim'
import { placeBuilding } from '@kharos/sim/base'
import { Owner, Position, Unit } from '@kharos/sim/components'
import { paint } from '@kharos/sim/editor'
import { spawnUnit } from '@kharos/sim/units'
import { createLandMemory, editTile, knownEdits, saveLandMemory } from '@kharos/sim/vision'
import { throughJson } from '../../fixtures/throughJson'
import { TICK } from '../../fixtures/time'

async function waitForLand(sim: Replica) {
  const deadline = performance.now() + 3000
  while (!sim.land.loaded) {
    if (performance.now() > deadline) throw new Error('Карта не загрузилась за 3 секунды')
    await Bun.sleep(0)
    sim.advance(0)
  }
}

const ownUnit = (sim: GameView, player: number) => {
  for (const [, , position, owner] of sim.world.query(Unit, Position, Owner)) if (owner.player === player) return { x: Math.floor(position.x), y: Math.floor(position.y) }
  throw new Error('нет юнитов')
}

/** Тайл, который игрок не видит и не видел: в дальнем углу карты от его юнитов. */
const hidden = (sim: GameView, player: number) => {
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
  const host = testHost(createSim({ generator: DEFAULT_CONFIG, size: 256 }))
  const client = join(host)
  host.advance(TICK)
  await waitForLand(client.sim)
  client.sim.advance(0)

  const near = ownUnit(host.sim, 1)
  const far = hidden(host.sim, 1)
  const before = terrainAt(client.sim.land, far.x, far.y)
  const changed = before === Terrain.Swamp ? rock : swamp
  editTile(host.sim, near.x, near.y, changed === rock ? swamp : rock)
  editTile(host.sim, far.x, far.y, changed)
  host.advance(TICK)
  client.sim.advance(0)
  expect(terrainAt(client.sim.land, near.x, near.y)).toBe(terrainAt(host.sim.land, near.x, near.y))
  expect(terrainAt(client.sim.land, far.x, far.y)).toBe(before)

  // Новая вкладка того же игрока получает ту же карту: правку на виду — да, в тумане — нет.
  const second = join(host, client.id)
  await waitForLand(second.sim)
  expect(terrainAt(second.sim.land, near.x, near.y)).toBe(terrainAt(host.sim.land, near.x, near.y))
  expect(terrainAt(second.sim.land, far.x, far.y)).toBe(before)

  // Своё здание у дальнего тайла открывает его: правка доходит.
  placeBuilding(host.sim.world, 'turret', far.x + 1, far.y + 1, 1)
  // Обзор пересчитывается не каждый тик, см. VISION_TICKS.
  for (let i = 0; i < 10; i++) host.advance(TICK)
  client.sim.advance(0)
  expect(terrainAt(client.sim.land, far.x, far.y)).toBe(changed.terrain)
})

test('знание игроков о карте переживает сохранение', () => {
  const sim = createSim({ generator: DEFAULT_CONFIG, size: 256 })
  sim.advance(TICK)
  const host = testHost(sim)
  join(host)
  host.advance(TICK)
  const near = ownUnit(host.sim, 1)
  editTile(host.sim, near.x, near.y, terrainAt(host.sim.land, near.x, near.y) === Terrain.Rock ? swamp : rock)
  host.advance(TICK)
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
  const host = testHost(sim, undefined, { players: { observer: 1 }, names: {} }, { admin: 'правка' })
  const client = join(host, 'observer')
  const editor = join(host, 'observer')
  editor.sim.say('/admin правка')
  host.elapse(500)
  editor.sim.say('/editor')
  expect(editor.sim.editor).toBe(true)
  const region = (land: GameView['land']) => {
    const bytes = []
    for (let y = -4; y <= 4; y++) for (let x = 25; x <= 39; x++) bytes.push(...tileBytes(land, x, y))
    return bytes
  }
  const original = region(sim.land)
  editor.sim.edit({ op: 'paint', x: 28, y: 0, size: 5, brush: { terrain: Terrain.Mountain } })
  editor.sim.edit({ op: 'paint', x: 37, y: 0, size: 1, brush: { terrain: Terrain.Swamp, shape: 'spray' } })
  editor.sim.edit({ op: 'paint', x: 1, y: 0, size: 3, brush: { terrain: Terrain.Swamp, shape: 'circle' } })
  for (let i = 0; i < 5; i++) host.advance(TICK)
  client.sim.advance(0)
  editor.sim.advance(0)
  await Promise.all([waitForLand(client.sim), waitForLand(editor.sim)])
  expect(region(editor.sim.land)).toEqual(region(sim.land))
  expect(terrainAt(editor.sim.land, 28, 0)).toBe(Terrain.Mountain)
  expect(terrainAt(editor.sim.land, 35, 0)).toBe(Terrain.Rock)
  expect(terrainAt(client.sim.land, 1, 0)).toBe(Terrain.Swamp)
  expect(region(client.sim.land)).toEqual(original)
  const rejoined = join(host, 'observer')
  await waitForLand(rejoined.sim)
  expect(rejoined.sim.land.loaded).toBe(true)
  expect(region(rejoined.sim.land)).toEqual(original)
  expect(terrainAt(rejoined.sim.land, 1, 0)).toBe(Terrain.Swamp)
  sim.world.set(scout, Position, { x: 32, y: 0 })
  for (let i = 0; i < 10; i++) host.advance(TICK)
  rejoined.sim.advance(0)
  expect(terrainAt(rejoined.sim.land, 35, 0)).toBe(Terrain.Rock)
  expect(terrainAt(rejoined.sim.land, 28, 0)).toBe(Terrain.Mountain)
})
