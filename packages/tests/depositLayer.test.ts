import { expect, test } from 'bun:test'
import { DEFAULT_CONFIG, Terrain, setTile } from '@kharos/shared/terrain'
import { createHost } from '@kharos/host'
import { decodeServer } from '@kharos/protocol'
import { createReplica, type Replica } from '@kharos/client/net/replica'
import { knownReserve } from '@kharos/client/game/knownReserve'
import { DEPOSIT_CELL, Deposit, Position, createSim, depositAt, depositsIn, type Sim } from '@kharos/sim-ts'
import { addDeposit, createDeposits, fillDeposits, saveDeposits, takeReserve, type DepositKind } from '@kharos/sim-ts/deposits'
import { moveDeposit, paint, putDeposit, removeDeposit, setDeposit } from '@kharos/sim-ts/editor'
import { spawnUnit } from '@kharos/sim-ts/units'
import { editTile } from '@kharos/sim-ts/landMemory'
import { throughJson } from './throughJson'

const world = () => createSim({ generator: DEFAULT_CONFIG, size: 256 })

test('коды видов KHRS читаются одинаково в месторождениях и памяти тумана', () => {
  const kinds: DepositKind[] = ['metal', 'silicon', 'fuel', 'kharite', 'lithium', 'uranium']
  const spots = kinds.flatMap((_, code) => [code * 2, 0, code, 75])
  const ghosts = kinds.flatMap((_, code) => [code * 2, 1, code, 20, 1, 7])
  const layer = createDeposits({ cells: [], spots, ghosts })
  expect([...layer.cells.values()].flat().map(spot => spot.kind)).toEqual(kinds)
  expect(layer.ghosts.map(spot => spot.kind)).toEqual(kinds)
  expect(saveDeposits(layer)).toMatchObject({ spots, ghosts })
})

/** Клетка, где генератор ничего не положил, а вся она — песок: туда кисть нарисует скалу. */
function emptyCell(sim: Sim) {
  for (let cellY = -3; cellY < 3; cellY++) for (let cellX = -3; cellX < 3; cellX++) if (!depositsIn(sim, cellX, cellY).length) return { cellX, cellY }
  throw new Error('нет пустой клетки')
}

test('кисть и правка карты месторождений не создают и не двигают', () => {
  const sim = world()
  const { cellX, cellY } = emptyCell(sim)
  const x = cellX * DEPOSIT_CELL
  const y = cellY * DEPOSIT_CELL
  // Вся клетка — ровная скала: генератор положил бы сюда месторождение, но клетка уже взята пустой.
  for (let i = 0; i < DEPOSIT_CELL; i += 9) for (let j = 0; j < DEPOSIT_CELL; j += 9) paint(sim, x + i + 4, y + j + 4, 9, { terrain: Terrain.Rock, tier: 1, cliff: false })
  expect(depositsIn(sim, cellX, cellY)).toEqual([])

  // Правка игрой — так же: клетка берётся у генератора до правки.
  const other = world()
  const before = depositsIn(other, 1, 1).map((spot) => ({ ...spot }))
  for (const spot of before) editTile(other, spot.x, spot.y, { terrain: Terrain.Sand, biome: 0, tier: 0, cliff: false })
  expect(depositsIn(other, 1, 1)).toEqual(before)
})

test('слой месторождений — в сохранении: и правки, и клетки, взятые до правок карты', () => {
  const sim = world()
  const { cellX, cellY } = emptyCell(sim)
  paint(sim, cellX * DEPOSIT_CELL + 20, cellY * DEPOSIT_CELL + 20, 15, { terrain: Terrain.Rock, tier: 1, cliff: false })
  expect(putDeposit(sim, cellX * DEPOSIT_CELL + 20, cellY * DEPOSIT_CELL + 20, 'kharite', 77)).toBe(true)
  const again = createSim(throughJson(sim.save()))
  expect(depositsIn(again, cellX, cellY)).toEqual([{ x: cellX * DEPOSIT_CELL + 20, y: cellY * DEPOSIT_CELL + 20, kind: 'kharite', reserve: 77, found: [] }])
})

/** Хост на sim и подключённый к нему клиент; mirrored — сколько месторождений у клиента. */
function joined(sim: Sim) {
  const host = createHost(sim, 1)
  let replica: Replica | undefined
  const layers: number[][] = []
  const peer = host.join((data) => {
    const message = decodeServer(data)
    if (message.type === 'deposits') layers.push(message.deposits.spots)
    if (message.type === 'welcome' && !replica) replica = createReplica(message, (reply) => peer.receive(reply), () => peer.leave())
    else replica!.receive(message)
  })
  const client = replica!
  const mirrored = () => {
    client.advance(0)
    return [...client.deposits.cells.values()].flat().length
  }
  return { host, client, layers, mirrored }
}

test('последнее наблюдение руды переживает добычу, правки под туманом и перезапуск, даже если HUD не открывали', () => {
  const sim = createSim({ generator: { ...DEFAULT_CONFIG, depositChance: 0 }, size: 128 })
  const { host, client, layers } = joined(sim)
  const scout = spawnUnit(sim, 'infantry', 1, 0, 0)
  paint(sim, 2, 0, 15, { terrain: Terrain.Rock, tier: 1, cliff: false })
  expect(putDeposit(sim, 0, 0, 'metal', 100)).toBe(true)
  expect(putDeposit(sim, 4, 3, 'fuel', 50)).toBe(true)
  const advance = (n: number) => {
    for (let i = 0; i < n; i++) host.advance(1 / 20)
    client.advance(0)
  }
  advance(4)
  takeReserve(sim, 0, 0, 15)
  advance(1)
  sim.world.set(scout, Position, { x: 45, y: 0 })
  advance(4)
  const messages = layers.length
  takeReserve(sim, 0, 0, 50)
  const spot = depositAt(sim, 0, 0)!
  setDeposit(sim, spot, 'silicon', 9)
  const moved = moveDeposit(sim, depositAt(sim, 0, 0)!, 4, 0)
  expect(moved).toBeTruthy()
  advance(1)
  expect(layers.length).toBe(messages)
  expect(depositAt(client, 0, 0)).toMatchObject({ kind: 'metal', reserve: 100 })
  expect(knownReserve(client, 1, spot)).toBe(85)
  expect(depositAt(client, 4, 0)).toBeNull()
  const restored = joined(createSim(throughJson(sim.save())))
  restored.client.advance(0)
  expect(depositAt(restored.client, 0, 0)?.kind).toBe('metal')
  expect(knownReserve(restored.client, 1, spot)).toBe(85)
  expect(depositAt(restored.client, 4, 0)).toBeNull()
  sim.world.set(scout, Position, { x: 3, y: 2 })
  advance(4)
  expect(depositAt(client, 0, 0)).toBeNull()
  expect(depositAt(client, 4, 0)?.kind).toBe('silicon')
  expect(knownReserve(client, 1, moved!)).toBe(9)
  removeDeposit(sim, moved!)
  advance(1)
  expect(depositAt(client, 4, 0)).toBeNull()
})

test('если виден только край залежи, её вид и добытый запас попадают в один кадр', () => {
  const sim = createSim({ generator: { ...DEFAULT_CONFIG, depositChance: 0 }, size: 128 })
  spawnUnit(sim, 'infantry', 1, 0, 0)
  const { host, client } = joined(sim)
  let x = 0
  while (sim.vision.sees(1, x, 0)) x--
  expect(sim.vision.sees(1, x + 1, 0)).toBe(true)
  addDeposit(sim, { x, y: 0, kind: 'metal', reserve: 70 })
  takeReserve(sim, x, 0, 23)
  host.advance(1 / 20)
  client.advance(0)
  expect(client.vision.sees(1, x, 0)).toBe(false)
  expect(depositAt(client, x, 0)?.kind).toBe('metal')
  expect(knownReserve(client, 1, { x, y: 0 })).toBe(47)
})

test('клиент получает месторождения от хоста и правки — следом', () => {
  const sim = createSim({ generator: DEFAULT_CONFIG, size: 256, fog: false })
  const { host, mirrored } = joined(sim)
  const spots = () => [...sim.deposits.cells.values()].flat().length
  expect(mirrored()).toBe(spots())
  expect(mirrored()).toBeGreaterThan(0)
  const at = depositsIn(sim, 0, 0)[0] ?? depositsIn(sim, 1, 0)[0]
  for (let dy = 0; dy < 2; dy++) for (let dx = 0; dx < 2; dx++) setTile(sim.land, at.x + 3 + dx, at.y + dy, { terrain: Terrain.Rock, biome: 0, tier: 1, cliff: false })
  putDeposit(sim, at.x + 3, at.y, 'fuel', 10)
  host.advance(1 / 20)
  expect(mirrored()).toBe(spots())
})

test('месторождения в тумане клиенту не шлются', () => {
  const sim = world()
  const { host, mirrored } = joined(sim)
  host.advance(1)
  expect([...sim.deposits.cells.values()].flat().length).toBeGreaterThan(0)
  expect(mirrored()).toBe(0)
})

test('правки месторождений из прежних сохранений переносятся в слой', () => {
  const sim = world()
  fillDeposits(sim)
  const [spot] = depositsIn(sim, 0, 0).length ? depositsIn(sim, 0, 0) : depositsIn(sim, 1, 1)
  const save = sim.save()
  // Так выглядели правки до слоя: в сущности Deposit, без самого слоя.
  delete save.deposits
  save.world.entities.push([9999, { Position: { x: spot.x, y: spot.y }, Deposit: { mined: 5, kind: 'kharite', reserve: 300, gone: false } }] as never)
  const loaded = createSim(save)
  expect(depositsIn(loaded, Math.floor(spot.x / DEPOSIT_CELL), Math.floor(spot.y / DEPOSIT_CELL))[0]).toMatchObject({ kind: 'kharite', reserve: 300 })
  // Массив строки обхода один на весь обход: берём первую строку и выходим — for..of сам закроет обход.
  const [, , deposit] = (() => {
    for (const row of loaded.world.query(Position, Deposit)) return row
    throw new Error('Месторождения из сохранения нет')
  })()
  expect(deposit).toEqual({ mined: 5, spent: false })
})

test('клиенту шлются ушедшие месторождения, которые игрок помнит, и не шлются новые, которых он не видел', () => {
  const sim = world()
  const { host, mirrored } = joined(sim)
  host.advance(1)
  expect(mirrored()).toBe(0)
  sim.deposits.ghosts.push({ x: 0, y: 0, kind: 'metal', reserve: 100, players: [1] }, { x: 4, y: 0, kind: 'fuel', reserve: 100, players: [2] })
  sim.deposits.revision++
  host.advance(1)
  expect(mirrored()).toBe(1)
  // Вся карта разведана: шлются все месторождения генератора и помнимое ушедшее, а новое, которого никто не нашёл, — нет.
  sim.vision.explore(1, [0, 256 * 256])
  addDeposit(sim, { x: 8, y: 0, kind: 'silicon', reserve: 100, found: [] })
  host.advance(1)
  expect(sim.vision.exploredIn(1, 8, 0, 2, 2)).toBe(true)
  const generated = [...sim.deposits.cells.values()].flat().filter((spot) => !spot.found).length
  expect(mirrored()).toBe(generated + 1)
})
