import type { SaveRevision } from '@kharos/session/local'
import type { GeneratorConfig } from '@kharos/engine/terrain'
import type { SimSave } from '@kharos/sim'
import type { WeatherOptions } from '@kharos/sim/terrain'
import { decodeSave, encodeSave, readJson } from '@kharos/session/save'
import { t } from '@kharos/i18n'

/**
 * Сохранения локальной игры в браузере. Их несколько, у каждого своё место (слот): список с названиями и
 * временем лежит в localStorage отдельно от самих миров, чтобы меню не разбирало их целиком; миры — двоичными
 * файлами (см. packages/session/src/save/index.ts) в IndexedDB. Камера помнится для каждого слота.
 */
export interface SaveSlot {
  id: string
  name: string
  /** Когда слот создан и когда в него последний раз писали, в миллисекундах эпохи. */
  created: number
  updated: number
  /** Сколько тиков прошло в мире: по нему меню показывает время игры. */
  tick: number
  /** Номер снимка в приславшем хосте. У старых файлов и правок редактора поля нет. */
  revision?: SaveRevision
  saved?: true
  /** Удаление запрошено. При отказе между двумя хранилищами слот остаётся доступен для повтора. */
  deleting?: true
  /** Ширина и высота карты (нет — квадрат) и зерно местности — чтобы отличать миры в списке. */
  size: number
  height?: number
  seed: number
  /** Погода нового мира: пока мир слота не сохранён, он заводится с ней. Дальше она лежит в самом сохранении. */
  weather?: Partial<WeatherOptions>
  /** Местность нового мира, отличия от генератора по умолчанию; зерно — в seed. Как и погода, нужна до первого сохранения. */
  generator?: Partial<GeneratorConfig>
}

const INDEX_KEY = 'kharos.saves'
/** Мир старого формата остаётся в localStorage, в меню показываем поддерживаемые слоты. */
const jsonSlotKey = (id: string) => `kharos.save.${id}`
const cameraKey = (id: string) => `kharos.camera.${id}`

const read = <T>(key: string): T | null => {
  try {
    return JSON.parse(localStorage.getItem(key) ?? 'null') as T | null
  } catch {
    return null
  }
}

/** Пишет значение; false — хранилище недоступно или переполнено. */
const write = (key: string, value: unknown) => {
  try {
    localStorage.setItem(key, JSON.stringify(value))
    return true
  } catch {
    return false
  }
}

const has = (key: string) => {
  try {
    return localStorage.getItem(key) !== null
  } catch {
    return false
  }
}

/**
 * Где лежат файлы миров: двоичные, по слоту на запись. В браузере — IndexedDB (localStorage строковый и мал для
 * карты); где IndexedDB нет (тесты, сервер), — память процесса.
 */
interface Files {
  get(id: string): Promise<Uint8Array | null>
  /** false — в слоте уже лежит более новый снимок того же хоста. */
  put(id: string, file: Uint8Array, revision?: SaveRevision): Promise<boolean | void>
  delete(id: string): Promise<void>
}

/** Ревизии одного хоста упорядочены. Новый хост или редактор начинает собственную серию записей. */
const compareRevision = (stored: SaveRevision | undefined, incoming: SaveRevision | undefined) =>
  stored && incoming && stored.host === incoming.host ? stored.sequence - incoming.sequence : -1

function memoryFiles(): Files {
  const versions = new Map<string, SaveRevision>()
  const files = new Map<string, Uint8Array>()
  return {
    get: async (id) => files.get(id) ?? null,
    put: async (id, file, revision) => {
      const difference = compareRevision(versions.get(id), revision)
      if (difference >= 0) return difference === 0
      files.set(id, file)
      if (revision) versions.set(id, revision)
      else versions.delete(id)
    },
    delete: async (id) => { files.delete(id); versions.delete(id) },
  }
}

function indexedFiles(): Files {
  const STORE = 'saves'
  let opened: Promise<IDBDatabase> | null = null
  const open = () =>
    (opened ??= new Promise((resolve, reject) => {
      const request = indexedDB.open('kharos', 1)
      request.onupgradeneeded = () => request.result.createObjectStore(STORE)
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => {
        opened = null
        reject(request.error)
      }
    }))
  const run = async <T>(mode: IDBTransactionMode, act: (store: IDBObjectStore) => () => T): Promise<T> => {
    const db = await open()
    return new Promise((resolve, reject) => {
      const transaction = db.transaction(STORE, mode)
      const result = act(transaction.objectStore(STORE))
      transaction.oncomplete = () => resolve(result())
      transaction.onabort = () => reject(transaction.error ?? new Error(t('errors.saveFailed')))
    })
  }
  // Байты по-прежнему лежат по id. Составной ключ метаданных не пересекается со строковыми ключами файлов.
  const versionKey = (id: string) => [id, 'revision']
  return {
    get: (id) => run('readonly', (store) => {
      const request = store.get(id)
      return () => (request.result as Uint8Array | undefined) ?? null
    }),
    put: (id, file, revision) => run('readwrite', (store) => {
      const previous = store.get(versionKey(id))
      let accepted = false
      previous.onsuccess = () => {
        // Пока открывалась база, другая вкладка могла начать или закончить удаление.
        try {
          if (!writableSlot(id)) return
        } catch {
          store.transaction.abort()
          return
        }
        const difference = compareRevision(previous.result, revision)
        if (difference > 0) return
        accepted = true
        // Байты той же ревизии уже на диске. Повтор всё ещё может понадобиться индексу меню.
        if (difference === 0) return
        store.put(file, id)
        if (revision) store.put(revision, versionKey(id))
        else store.delete(versionKey(id))
      }
      return () => accepted
    }),
    delete: (id) => run('readwrite', (store) => {
      store.delete(id)
      store.delete(versionKey(id))
      return () => {}
    }),
  }
}

let files: Files | null = null
const store = () => (files ??= typeof indexedDB === 'undefined' && typeof window === 'undefined' ? memoryFiles() : indexedFiles())

/** Тесты подменяют хранилище файлов: каждый начинает с пустого. */
export function resetSaveFiles(replacement: Files = memoryFiles()) {
  files = replacement
}

export const slotHasFile = (slot: SaveSlot) => slot.saved || slot.tick > 0 || slot.updated !== slot.created

const describe = (slot: SaveSlot, save: SimSave, revision?: SaveRevision): SaveSlot => ({ ...slot, saved: true, revision, updated: Date.now(), tick: save.tick, size: save.size, height: save.height, seed: save.generator.seed })

function slotsInIndex(): SaveSlot[] {
  const raw = localStorage.getItem(INDEX_KEY)
  if (raw === null) return []
  const slots: unknown = JSON.parse(raw)
  if (!Array.isArray(slots) || !slots.every((slot) => slot && typeof slot.id === 'string')) throw new Error(t('errors.saveCorrupted'))
  return slots
}

const writableSlot = (id: string) => slotsInIndex().some(slot => slot.id === id && !slot.deleting)

/** Слоты читаемых версий от последнего сыгранного к давнему. */
export function listSaves(): SaveSlot[] {
  try {
    return slotsInIndex().filter((slot) => !has(jsonSlotKey(slot.id))).sort((a, b) => b.updated - a.updated)
  } catch {
    // Меню остаётся доступным. Попытка записать в недоступный или повреждённый индекс сообщит об ошибке.
    return []
  }
}

const storeIndex = (slots: SaveSlot[]) => {
  if (!write(INDEX_KEY, slots)) throw new Error(t('errors.saveFailed'))
}

/** Записи по слотам идут по очереди: иначе ранняя, дольше сжимавшаяся, могла бы лечь поверх поздней. */
const writing = new Map<string, Promise<void>>()

/** Мир слота id, поднятый до этой версии игры; null — новый слот без файла. Ошибка чтения останавливает запуск и сохраняет исходный файл. */
export async function loadSave(id: string): Promise<SimSave | null> {
  // Сперва — незаконченная запись этого слота: иначе прочли бы мир, который она вот-вот заменит.
  await writing.get(id)
  const file = await store().get(id)
  const slot = slotsInIndex().find((other) => other.id === id)
  if (slot?.deleting) throw new Error(t('errors.saveRemoving'))
  if (file) return (await decodeSave(file)).save
  if (slot && slotHasFile(slot)) throw new Error(t('errors.saveCorrupted'))
  return null
}

/** Новый пустой слот: мир в него положит первая присланная воркером запись. */
export function createSlot(name: string, size: number, seed: number, weather?: Partial<WeatherOptions>, generator?: Partial<GeneratorConfig>, height?: number): SaveSlot {
  const now = Date.now()
  const slot: SaveSlot = { id: crypto.randomUUID(), name, created: now, updated: now, tick: 0, size, ...(height && height !== size && { height }), seed, ...(weather && { weather }), ...(generator && { generator }) }
  storeIndex([...slotsInIndex(), slot])
  return slot
}

/** Кладёт мир в слот id. Слот, удалённый, пока в нём играли, не воскресает. */
export function storeSave(id: string, save: SimSave, revision?: SaveRevision): Promise<void> {
  const next = (writing.get(id) ?? Promise.resolve()).catch(() => {}).then(async () => {
    if (!writableSlot(id)) return
    const file = await encodeSave(save)
    if (!writableSlot(id)) return
    if (await store().put(id, file, revision) === false) return
    // Пока IndexedDB завершала транзакцию, игрок мог переименовать или удалить слот.
    const slots = slotsInIndex()
    const current = slots.find((slot) => slot.id === id)
    if (current && !current.deleting && compareRevision(current.revision, revision) < 0) {
      storeIndex(slots.map((slot) => slot === current ? describe(slot, save, revision) : slot))
    }
  }).finally(() => {
    if (writing.get(id) === next) writing.delete(id)
  })
  writing.set(id, next)
  return next
}

export function renameSave(id: string, name: string) {
  storeIndex(slotsInIndex().map((slot) => (slot.id === id ? { ...slot, name } : slot)))
}

/** Маркер в индексе останавливает автозаписи из других вкладок до окончания удаления файла. */
export async function deleteSave(id: string) {
  const slots = slotsInIndex()
  const original = slots.find(slot => slot.id === id)
  if (!original) return
  if (!original.deleting) storeIndex(slots.map(slot => slot.id === id ? { ...slot, deleting: true } : slot))
  try {
    await store().delete(id)
  } catch (reason) {
    // Файл уцелел. Возвращаем доступ к слоту, сохраняя все параллельные правки индекса.
    const current = slotsInIndex()
    if (!original.deleting && current.some(slot => slot.id === id && slot.deleting)) {
      storeIndex(current.map(slot => {
        if (slot.id !== id) return slot
        const { deleting: _, ...rest } = slot
        return rest
      }))
    }
    throw reason
  }
  // Если индекс временно недоступен, маркер переживёт перезагрузку и позволит повторить удаление.
  try {
    localStorage.removeItem(cameraKey(id))
  } catch {
    throw new Error(t('errors.saveFailed'))
  }
  storeIndex(slotsInIndex().filter(slot => slot.id !== id))
}

/** Файл для переноса сохранения в другой браузер: тот же двоичный мир, и в нём раздел с названием слота. */
export async function exportSave(id: string): Promise<Uint8Array | null> {
  const slot = listSaves().find((slot) => slot.id === id)
  const save = await loadSave(id)
  return slot && save ? encodeSave(save, { NAME: slot.name }) : null
}

/** Кладёт файл сохранения в новый слот. Бросает ошибку, если файл не сохранение или не читается. */
export async function importSave(file: Uint8Array): Promise<SaveSlot> {
  const { save, sections } = await decodeSave(file)
  const name = readJson<unknown>(sections.get('NAME'))
  const slot = createSlot(typeof name === 'string' && name ? name : t('menu.importedName'), save.size, save.generator.seed, undefined, undefined, save.height)
  try {
    await storeSave(slot.id, save)
  } catch (reason) {
    await deleteSave(slot.id)
    throw reason
  }
  return listSaves().find((other) => other.id === slot.id) ?? slot
}

/** Куда смотрела камера: центр экрана в тайлах и масштаб. */
interface CameraSave {
  x: number
  y: number
  zoom: number
}

/** Сохранённое место камеры в слоте id или null, если его нет или оно испорчено. */
export function loadCamera(id: string): CameraSave | null {
  const saved = read<Partial<CameraSave>>(cameraKey(id))
  if (!saved || ![saved.x, saved.y, saved.zoom].every((value) => typeof value === 'number' && Number.isFinite(value))) return null
  return saved as CameraSave
}

export function storeCamera(id: string, { x, y, zoom }: CameraSave) {
  try {
    if (writableSlot(id)) write(cameraKey(id), { x, y, zoom })
  } catch {
    // Камера необязательна для игры. Недоступный индекс не подтверждает, что слот ещё существует.
  }
}
