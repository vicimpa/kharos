import { expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, rmdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createWorldWriter } from '@kharos/server/worldFile'
import { decodeSave, jsonSection, readJson } from '@kharos/protocol/save'
import { DEFAULT_CONFIG } from '@kharos/shared/terrain'
import { createSim } from '@kharos/sim-ts'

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
  } finally { rmSync(dir, { recursive: true, force: true }) }
})
