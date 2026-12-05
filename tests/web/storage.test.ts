import { DEFAULT_CONFIG } from '@kharos/engine/terrain'
import { afterEach, beforeEach, expect, test } from 'bun:test'
import { createSlot, deleteSave, exportSave, importSave, listSaves, loadCamera, loadSave, renameSave, resetSaveFiles, storeCamera, storeSave } from '@kharos/web/game/storage'
import { lastLaunch, recentServers, rememberLast } from '@kharos/web/ui/launch'
import { decodeSave, encodeSave } from '@kharos/session/save'
import { createSim } from '@kharos/sim'
import { stubBrowser } from '../fixtures/browser'

const memory = new Map<string, string>()
let restoreBrowser: () => void
beforeEach(() => {
  memory.clear()
  resetSaveFiles()
  restoreBrowser = stubBrowser({
    localStorage: {
      getItem: (key: string) => memory.get(key) ?? null,
      setItem: (key: string, value: string) => void memory.set(key, value),
      removeItem: (key: string) => void memory.delete(key),
    },
  })
})
afterEach(() => {
  restoreBrowser()
  resetSaveFiles()
})

const save = () => createSim({ generator: DEFAULT_CONFIG, size: 256 }).save()

test('слоты: новый пуст, запись описывает его, удалённый не воскресает', async () => {
  const slot = createSlot('Первая', 256, 7)
  expect(listSaves().map((other) => other.name)).toEqual(['Первая'])
  expect(await loadSave(slot.id)).toBeNull()

  await storeSave(slot.id, save())
  expect((await loadSave(slot.id))?.size).toBe(256)
  expect(listSaves()[0].seed).toBe(DEFAULT_CONFIG.seed)
  storeCamera(slot.id, { x: 1, y: 2, zoom: 32 })
  expect(loadCamera(slot.id)).toEqual({ x: 1, y: 2, zoom: 32 })

  await deleteSave(slot.id)
  await storeSave(slot.id, save())
  expect(listSaves()).toEqual([])
  expect(await loadSave(slot.id)).toBeNull()
  expect(loadCamera(slot.id)).toBeNull()
})

test('меню скрывает прежние JSON-миры и сохраняет их данные и камеры при работе с другими слотами', async () => {
  memory.set('kharos.save', JSON.stringify(save()))
  memory.set('kharos.camera', JSON.stringify({ x: 5, y: 6, zoom: 20 }))
  memory.set('kharos.saves', JSON.stringify([
    { id: 'old', name: 'Старая', created: 1, updated: 1, tick: 5, size: 256, seed: 1 },
    { id: 'empty', name: 'Пустая', created: 1, updated: 1, tick: 0, size: 256, seed: 1 },
  ]))
  memory.set('kharos.save.old', JSON.stringify(save()))
  memory.set('kharos.camera.old', JSON.stringify({ x: 1, y: 1, zoom: 20 }))
  expect(listSaves().map((slot) => slot.id)).toEqual(['empty'])
  const keys = [...memory.keys()].sort()
  await deleteSave(createSlot('Новый', 256, 2).id)
  expect([...memory.keys()].sort()).toEqual(keys)
  expect(JSON.parse(memory.get('kharos.saves')!)[0].id).toBe('old')
})

test('файл сохранения переносится в новый слот, чужой файл — ошибка', async () => {
  const slot = createSlot('Перенос', 256, 1)
  await storeSave(slot.id, save())
  const file = await exportSave(slot.id)
  const copy = await importSave(file!)
  expect(copy.id).not.toBe(slot.id)
  expect(copy.name).toBe('Перенос')
  expect(await loadSave(copy.id)).toEqual(await loadSave(slot.id))
  await expect(importSave(new TextEncoder().encode('{"version":19}'))).rejects.toThrow()
})

test('испорченные байты в слоте прерывают загрузку мира', async () => {
  resetSaveFiles({ get: async () => new Uint8Array([0]), put: async () => {}, delete: async () => {} })
  await expect(loadSave('damaged')).rejects.toThrow()
})

test('после ошибки записи слот можно сохранить снова', async () => {
  let fail = true
  let stored: Uint8Array | null = null
  resetSaveFiles({
    get: async () => stored,
    put: async (_id, bytes) => {
      if (fail) throw new Error('Ошибка записи')
      stored = bytes
    },
    delete: async () => {},
  })
  const slot = createSlot('Игра', 256, 1)
  const snapshot = save()
  await expect(storeSave(slot.id, snapshot)).rejects.toThrow('Ошибка записи')
  expect(listSaves()[0].seed).toBe(1)
  fail = false
  await storeSave(slot.id, snapshot)
  expect(await loadSave(slot.id)).toEqual(snapshot)
})

test('завершившаяся запись сохраняет правки списка, сделанные во время записи', async () => {
  const started = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  resetSaveFiles({
    get: async () => null,
    put: async () => { started.resolve(); await release.promise },
    delete: async () => {},
  })
  const slot = createSlot('Исходное имя', 256, 1)
  const pending = storeSave(slot.id, save())
  await started.promise
  renameSave(slot.id, 'Новое имя')
  createSlot('Другой мир', 256, 2)
  release.resolve()
  await pending
  expect(listSaves().map(({ name }) => name).sort()).toEqual(['Другой мир', 'Новое имя'])
})

test('ошибка чтения индекса и повреждённый индекс не подтверждают запись', async () => {
  const slot = createSlot('Игра', 256, 1)
  memory.set('kharos.saves', '{')
  await expect(storeSave(slot.id, save())).rejects.toThrow()
  expect(memory.get('kharos.saves')).toBe('{')
  localStorage.getItem = () => { throw new Error('Доступ запрещён') }
  await expect(storeSave(slot.id, save())).rejects.toThrow('Доступ запрещён')
})

test('запоздавшая копия от второй вкладки не откатывает сохранение общего хоста', async () => {
  const slot = createSlot('Общий мир', 256, 1)
  const older = save()
  const newer = { ...older, tick: 20 }
  await storeSave(slot.id, newer, { host: 'shared', sequence: 3 })
  await storeSave(slot.id, older, { host: 'shared', sequence: 2 })
  expect((await loadSave(slot.id))?.tick).toBe(20)
  expect(listSaves()[0].tick).toBe(20)
  // Начать заново можно и при меньшем номере игрового тика.
  await storeSave(slot.id, older, { host: 'shared', sequence: 4 })
  expect((await loadSave(slot.id))?.tick).toBe(0)
})

test('повтор той же ревизии обновляет индекс после успешной записи файла и отказа localStorage', async () => {
  const slot = createSlot('Общий мир', 256, 1)
  const snapshot = { ...save(), tick: 17 }
  const revision = { host: 'shared', sequence: 2 }
  const setItem = localStorage.setItem
  localStorage.setItem = () => { throw new Error('Нет места') }
  await expect(storeSave(slot.id, snapshot, revision)).rejects.toThrow()
  expect((await loadSave(slot.id))?.tick).toBe(17)
  expect(listSaves()[0].tick).toBe(0)
  localStorage.setItem = setItem
  await storeSave(slot.id, snapshot, revision)
  expect(listSaves()[0].tick).toBe(17)
  expect(listSaves()[0].revision).toEqual(revision)
})

test('отказ удаления файла сохраняет слот и камеру, повтор удаляет оба хранилища', async () => {
  let fail = true
  let stored: Uint8Array | null = null
  resetSaveFiles({
    get: async () => stored,
    put: async (_id, bytes) => { stored = bytes },
    delete: async () => {
      if (fail) throw new Error('Транзакция прервана')
      stored = null
    },
  })
  const slot = createSlot('База', 256, 1)
  await storeSave(slot.id, { ...save(), tick: 77 })
  storeCamera(slot.id, { x: 2, y: 1, zoom: 10 })
  const attempt = async () => { await deleteSave(slot.id) }
  await expect(attempt()).rejects.toThrow('Транзакция прервана')
  expect(listSaves()[0]?.id).toBe(slot.id)
  expect((await loadSave(slot.id))?.tick).toBe(77)
  expect(loadCamera(slot.id)?.x).toBe(2)
  fail = false
  await attempt()
  expect(listSaves()).toBeEmpty()
  expect(await loadSave(slot.id)).toBeNull()
  expect(loadCamera(slot.id)).toBeNull()
})

test('маркер переживает отказ индекса после удаления файла и даёт завершить удаление', async () => {
  const slot = createSlot('База', 256, 1)
  await storeSave(slot.id, { ...save(), tick: 77 })
  rememberLast({ kind: 'save', slot })
  expect(lastLaunch()?.kind).toBe('save')
  storeCamera(slot.id, { x: 2, y: 1, zoom: 10 })
  const setItem = localStorage.setItem
  localStorage.setItem = (key, value) => {
    if (key === 'kharos.saves' && value === '[]') throw new Error('Нет записи')
    setItem(key, value)
  }
  await expect(deleteSave(slot.id)).rejects.toThrow()
  expect(listSaves()[0]?.deleting).toBe(true)
  expect(lastLaunch()).toBeNull()
  await expect(loadSave(slot.id)).rejects.toThrow()
  await storeSave(slot.id, { ...save(), tick: 78 })
  expect(listSaves()[0]?.tick).toBe(77)
  storeCamera(slot.id, { x: 5, y: 1, zoom: 10 })
  expect(loadCamera(slot.id)).toBeNull()
  localStorage.setItem = setItem
  await deleteSave(slot.id)
  expect(listSaves()).toBeEmpty()
  expect(await loadSave(slot.id)).toBeNull()
  expect(loadCamera(slot.id)).toBeNull()
})


test('экспорт импортированного локального слота содержит актуальное имя и исключает серверные данные входа', async () => {
  const incoming = await encodeSave(save(), { NAME: 'Сценарий', HOST: { players: { fixture: 1 } }, NOTE: ['редактор'] })
  const slot = await importSave(incoming)
  renameSave(slot.id, 'Моя игра')
  const { sections } = await decodeSave((await exportSave(slot.id))!)
  expect(sections.has('HOST')).toBe(false)
  expect(sections.has('NOTE')).toBe(false)
  expect(JSON.parse(new TextDecoder().decode(sections.get('NAME')))).toBe('Моя игра')
})

test('устаревшие и неполные записи запуска не открывают игру', () => {
  for (const launch of [{ kind: 'obsolete' }, { kind: 'server' }, { kind: 'server', url: 3, lag: 0 }]) {
    memory.set('kharos.last', JSON.stringify(launch))
    expect(lastLaunch()).toBeNull()
  }
  memory.set('kharos.servers', JSON.stringify([{ url: 'ws://localhost', name: 42 }]))
  expect(recentServers()).toEqual([])
})
