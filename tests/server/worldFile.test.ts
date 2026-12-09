import { expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, rmdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createWorldWriter, loadWorld } from '@kharos/server/worldFile'
import { createHost } from '@kharos/session/host'
import { decodeSave, encodeSave, jsonSection, readJson } from '@kharos/session/save'
import { DEFAULT_CONFIG } from '@kharos/engine/terrain'
import { createSim } from '@kharos/sim'
import { spawnStartingUnits } from '@kharos/sim/units'

test('запись в очереди совпадает побайтно с обычным снимком того же тика', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'kharos-queued-world-'))
  const path = join(dir, 'world.kharos')
  const sim = createSim({ generator: DEFAULT_CONFIG, size: 64 })
  try {
    const host = createHost(sim, undefined, { players: { alice: 1 }, names: { 1: 'Алиса' } })
    const units = spawnStartingUnits(sim, 1, 0, 0)
    sim.send(1, { type: 'move', units, x: 15, y: -4 })
    host.advance(sim.time.step)
    const { sim: expected, ...players } = host.save()
    const pending = createWorldWriter(path)(host.saveForFile())
    for (let i = 0; i < 20; i++) host.advance(sim.time.step)
    await pending

    const continued = sim.save().world
    expect(continued).not.toEqual(expected.world)
    expect(readFileSync(path).equals(await encodeSave(expected, { HOST: players }))).toBe(true)
    const loaded = (await loadWorld(path))!
    expect(loaded.state.sim).toEqual(expected)
    const resumed = createSim(loaded.state.sim)
    const reference = createSim(expected)
    try {
      for (let i = 0; i < 20; i++) {
        resumed.advance(resumed.time.step)
        reference.advance(reference.time.step)
      }
      const result = resumed.save()
      expect(result.world).toEqual(continued)
      expect(result).toEqual(reference.save())
    } finally {
      resumed.destroy()
      reference.destroy()
    }
  } finally {
    sim.destroy()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('ошибка промежуточного файла сохраняет предыдущий мир, повторные записи завершаются по порядку', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'kharos-test-world-'))
  const path = join(dir, 'world.kharos')
  const write = createWorldWriter(path)
  const sim = createSim({ generator: DEFAULT_CONFIG, size: 64 })
  const snapshot = () => ({ sim: sim.save(), players: {}, names: {} })
  try {
    await write(snapshot())
    const original = readFileSync(path)
    mkdirSync(path + '.tmp')
    sim.advance(0.1)
    await expect(write(snapshot())).rejects.toThrow()
    expect(readFileSync(path)).toEqual(original)
    rmdirSync(path + '.tmp')
    const first = write(snapshot())
    sim.advance(0.1)
    const last = write(snapshot())
    await Promise.all([last, first])
    expect((await decodeSave(readFileSync(path))).save.tick).toBe(sim.time.tick)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('рабочий файл сервера обновляет список игроков и сохраняет расширения исходного файла', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'kharos-host-fields-'))
  const path = join(dir, 'world.kharos')
  try {
    const extras = new Map([
      ['HOST', jsonSection({ players: { old: 1 }, names: { 1: 'Первый' }, scenario: 'flight' })],
      ['NOTE', new Uint8Array([0xfa, 0x11])],
    ])
    const state = { sim: createSim({ generator: DEFAULT_CONFIG, size: 96 }).save(), players: { old: 1, newcomer: 2 }, names: { 1: 'Первый', 2: 'Второй' } }
    await createWorldWriter(path, extras)(state)
    const { sections } = await decodeSave(readFileSync(path))
    expect(readJson<Record<string, unknown>>(sections.get('HOST'))).toEqual({ players: state.players, names: state.names, scenario: 'flight' })
    expect(sections.get('NOTE')).toEqual(extras.get('NOTE'))
    const loaded = await loadWorld(path)
    expect(loaded?.state.players).toEqual(state.players)
    expect(loaded?.state.names).toEqual(state.names)
    expect(loaded?.extras.get('NOTE')).toEqual(extras.get('NOTE'))
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('первый запуск обходится без файла, повреждённое сохранение откладывается целиком', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'kharos-corrupt-world-'))
  const path = join(dir, 'world.kharos')
  try {
    expect(await loadWorld(path)).toBeUndefined()
    const bytes = Uint8Array.of(0x4b, 0x48)
    writeFileSync(path, bytes)
    expect(await loadWorld(path)).toBeUndefined()
    const archived = readdirSync(dir)
    expect(archived).toHaveLength(1)
    expect(archived[0]).toMatch(/^world\.kharos\.\d+\.old$/)
    expect(new Uint8Array(readFileSync(join(dir, archived[0])))).toEqual(bytes)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
