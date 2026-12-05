import { expect, test } from 'bun:test'
import {
  CHUNK_SIZE, DEFAULT_CONFIG, FOOT_BIT, STEP_BIT, TILE_BYTES, Terrain, applyEdits, areaOf, batchLand,
  biomeAt, chunkRevision, createLand, getChunk, isCliffFoot, loadLand, patchSavedTile, saveLand, setPeakTile,
  setTile, terrainAt, tileBytes,
} from '@kharos/engine/terrain'

const bounds = { left: -64, top: -64, right: 64, bottom: 64 }
const area = areaOf(bounds)

/** Все чанки карты подряд — для сравнения местностей целиком. */
const chunks = (land: ReturnType<typeof createLand>) => {
  const all: number[] = []
  for (let y = area.top; y < area.top + area.height; y++) for (let x = area.left; x < area.left + area.width; x++) all.push(...getChunk(land, x, y))
  return all
}

test('область карты покрывает границы мира чанками', () => {
  expect(area).toEqual({ left: -2, top: -2, width: 4, height: 4 })
  expect(areaOf({ left: -50, top: -50, right: 50, bottom: 50 })).toEqual({ left: -2, top: -2, width: 4, height: 4 })
})

test('карта из сохранения та же байт в байт, а лениво собранная — та же, что из генератора', () => {
  const land = createLand(DEFAULT_CONFIG, area)
  const loaded = loadLand(DEFAULT_CONFIG, saveLand(land))
  expect(chunks(loaded)).toEqual(chunks(land))
  expect(chunks(land)).toEqual(chunks(createLand(DEFAULT_CONFIG, area)))
})

test('смена генератора не трогает сохранённый мир, а край мира берёт новый генератор', () => {
  const land = createLand(DEFAULT_CONFIG, area)
  const other = { ...DEFAULT_CONFIG, seed: DEFAULT_CONFIG.seed + 1 }
  const loaded = loadLand(other, saveLand(land))
  expect(chunks(loaded)).toEqual(chunks(land))
  expect(getChunk(loaded, 10, 10)).toEqual(getChunk(createLand(other), 10, 10))
})

test('скала у границы чанка уменьшает глубину песка по другую сторону, в сохранении и на реплике', () => {
  const config = { ...DEFAULT_CONFIG, blank: true }
  const land = createLand(config, area)
  const replica = createLand(config, area)
  const depth = () => getChunk(land, 0, 0)[2]
  expect(depth()).toBe(255)
  setTile(land, -1, 0, { terrain: Terrain.Rock, biome: 0, tier: 1, cliff: true })
  expect(terrainAt(land, -1, 0)).toBe(Terrain.Rock)
  expect(depth()).toBe(Math.round((0.5 / 8) * 255))
  expect(land.revision).toBe(1)

  applyEdits(replica, [-1, 0, ...tileBytes(land, -1, 0)])
  expect(chunks(replica)).toEqual(chunks(land))
  expect(chunks(loadLand(config, saveLand(land)))).toEqual(chunks(land))
})

test('перепад виден на две строки ниже обрыва, а подножие только на соседней', () => {
  const land = createLand({ ...DEFAULT_CONFIG, blank: true }, area)
  // Кромка в верхнем чанке, три проверяемых тайла в следующем.
  setTile(land, 0, -1, { terrain: Terrain.Rock, biome: 0, tier: 2, cliff: true })
  const chunk = getChunk(land, 0, 0)
  const relief = (row: number) => chunk[row * CHUNK_SIZE * TILE_BYTES + 3] & (STEP_BIT | FOOT_BIT)
  expect([relief(0), relief(1), relief(2)]).toEqual([STEP_BIT | FOOT_BIT, STEP_BIT, 0])
  expect(tileBytes(land, 0, 0)[3] & (STEP_BIT | FOOT_BIT)).toBe(0)
})

test('вне карты править нельзя', () => {
  const land = createLand(DEFAULT_CONFIG, area)
  setTile(land, 500, 500, { terrain: Terrain.Rock, biome: 0, tier: 1, cliff: false })
  expect(land.revision).toBe(0)
})

test('живая карта и байты сохранения адресуют одни тайлы на отрицательных стыках', () => {
  const config = { ...DEFAULT_CONFIG, blank: true }
  const land = createLand(config, area)
  const saved = saveLand(land)
  for (const x of [-33, -32, -1, 0, 31, 32]) {
    const y = -x - 1
    setTile(land, x, y, { terrain: Terrain.Rock, biome: 128, tier: 2, cliff: true })
    expect(terrainAt(land, x + 0.9, y + 0.1)).toBe(Terrain.Rock)
    expect(biomeAt(land, x + 0.1, y + 0.9)).toBe(2)
    patchSavedTile(saved, x, y, tileBytes(land, x, y))
  }
  setPeakTile(land, -32, -32, 64, -31, -32, 1.5)
  patchSavedTile(saved, -32, -32, tileBytes(land, -32, -32))
  expect(saved).toEqual(saveLand(land))
  expect(chunks(loadLand(config, saved))).toEqual(chunks(land))
})

test('при выходе из вложенной пакетной правки обновляются соседние чанки даже после ошибки кисти', () => {
  const land = createLand({ ...DEFAULT_CONFIG, blank: true }, area)
  expect(() => batchLand(land, () => {
    batchLand(land, () => setTile(land, -1, -1, { terrain: Terrain.Rock, biome: 0, tier: 2, cliff: true }))
    expect(chunkRevision(land, 0, 0)).toBe(0)
    throw new Error('кисть')
  })).toThrow('кисть')
  expect(chunkRevision(land, 0, 0)).toBe(land.revision)
  expect(isCliffFoot(land, 0, 0)).toBe(true)
})

test('реплика применяет пакет через границы чанков так же, как последовательные правки', () => {
  const config = { ...DEFAULT_CONFIG, blank: true }
  const source = createLand(config, area)
  const replica = createLand(config, area)
  const edits: number[] = []
  for (const [x, y, tier] of [[-33, -1, 1], [-32, -1, 3], [0, 0, 2], [-33, -1, 2]]) {
    setTile(source, x, y, { terrain: Terrain.Rock, biome: 128, tier, cliff: true })
    edits.push(x, y, ...tileBytes(source, x, y))
  }
  applyEdits(replica, edits)
  expect(replica.revision).toBe(source.revision)
  expect(chunks(replica)).toEqual(chunks(source))
})

test('выводимое у чанков не зависит от порядка сборки и не меняется после загрузки', () => {
  // Сид 3: здесь у гор на стыке чанков выводимые биты зависели от того, собран ли сосед.
  const config = { ...DEFAULT_CONFIG, seed: 3 }
  const area = areaOf({ left: -256, top: -256, right: 256, bottom: 256 })
  const chunks: [number, number][] = []
  for (let y = 0; y < area.height; y++) for (let x = 0; x < area.width; x++) chunks.push([area.left + x, area.top + y])
  const forward = createLand(config, area)
  const backward = createLand(config, area)
  for (const [x, y] of chunks) getChunk(forward, x, y)
  for (const [x, y] of [...chunks].reverse()) getChunk(backward, x, y)
  const loaded = loadLand(config, saveLand(forward))
  for (const [x, y] of chunks) {
    expect(getChunk(backward, x, y)).toEqual(getChunk(forward, x, y))
    expect(getChunk(loaded, x, y)).toEqual(getChunk(forward, x, y))
  }
})
