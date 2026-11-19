import { expect, test } from 'bun:test'
import { DEFAULT_SETTINGS } from '@kharos/shared/settings'
import { OLDEST_VERSION, decodeSave, encodeSave, extraSections, jsonSection, packSections, readJson, unpackSections } from '@kharos/protocol/save'
import { tileBytes } from '@kharos/shared/terrain'
import { Building, Inventory, Player, creditsOf, SAVE_VERSION, createSim, spawnStartingUnits } from '@kharos/sim-ts'

const world = () => {
  const sim = createSim({ generator: DEFAULT_SETTINGS.generator, size: 256, weather: { startHour: 9 } })
  spawnStartingUnits(sim, 1, 0, 0)
  sim.advance(1)
  return sim.save()
}

test('мир переживает файл без потерь, и из файла продолжается тот же', async () => {
  const save = world()
  const { save: loaded } = await decodeSave(await encodeSave(save))
  expect(loaded).toEqual(save)
  expect(createSim(loaded).save()).toEqual(save)
})

test('свои разделы вызывающего доходят, незнакомые не мешают', async () => {
  const { sections } = await decodeSave(await encodeSave(world(), { HOST: { players: { a: 1 } }, ZZZZ: 'потом' }))
  expect(readJson<{ players: Record<string, number> }>(sections.get('HOST'))).toEqual({ players: { a: 1 } })
})

test('не сохранение, прежний JSON и версия новее игры — ошибки', async () => {
  await expect(decodeSave(new TextEncoder().encode(JSON.stringify(world())))).rejects.toThrow('не файл сохранения')
  const sections = new Map([['META', jsonSection({})]])
  await expect(unpackSections(await packSections(sections, OLDEST_VERSION - 1))).rejects.toThrow('старой')
  await expect(unpackSections(await packSections(sections, SAVE_VERSION + 1))).rejects.toThrow('новой')
})

test('повреждённое тело — ошибка, а не мусорный мир', async () => {
  const file = await encodeSave(world())
  await expect(decodeSave(file.subarray(0, file.length >> 1))).rejects.toThrow()
})

test('настоящий файл v22 сохраняет прямоугольную землю и единожды возвращает кредиты отменённого исследования', async () => {
  // Файл собран кодеком коммита 5847a784 из синтетической карты 96×48 с техцентром и незавершённой темой.
  const bytes = Buffer.from(await Bun.file(new URL('fixtures/legacy-v22.b64', import.meta.url)).text(), 'base64')
  expect(bytes.readUint16LE(4)).toBe(22)
  const { save, sections } = await decodeSave(bytes)
  const sim = createSim(save)
  expect(sim.bounds).toEqual({ left: -48, top: -24, right: 48, bottom: 24 })
  expect(tileBytes(sim.land, -46, -22)).toEqual([2, 64, 0, 7])
  expect(tileBytes(sim.land, 45, 21)).toEqual([3, 32, 128, 136])
  expect(sim.save().land).toEqual(save.land)
  expect(Array.from(sim.world.query(Building), ([, building]) => building.type)).toEqual(['command', 'lab'])
  expect(creditsOf(sim, 1)).toBe(1600)
  const stock = Array.from(sim.world.query(Building, Inventory), ([, building, stock]) => [building.type, stock.items.metal ?? 0])
  expect(stock).toContainEqual(['command', 7.5])
  const research = Array.from(sim.world.query(Player), ([, player]) => player.research)[0]
  expect(research.indexOf('lasers')).toBeGreaterThan(research.indexOf('science'))
  expect(research).toContain('arcs')
  expect(new Set(research).size).toBe(research.length)
  // Перестановка секций и повтор преобразования уже перенесённого состояния не меняют результат.
  const repeated = await decodeSave(await packSections(new Map([...sections].reverse()), 22))
  expect(repeated.save).toEqual(save)
  const next = await decodeSave(await encodeSave(sim.save(), extraSections(sections)))
  expect(next.save.version).toBe(SAVE_VERSION)
  expect(next.save).toEqual(sim.save())
  expect(next.sections.get('NOTE')).toEqual(new Uint8Array([0x19, 0xf6, 4, 0xff]))
  expect(next.sections.get('HOST')).toEqual(sections.get('HOST'))
  sim.destroy()
})
