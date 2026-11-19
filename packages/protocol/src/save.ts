import { SAVE_VERSION, adoptLabs, type SimSave } from '@kharos/sim-ts'
import { t } from '@kharos/i18n'

/**
 * Двоичный файл сохранения: один формат для браузера, воркера и сервера.
 *
 * Файл: "KHRS" (4 байта), версия формата (uint16), затем тело, сжатое deflate. Тело — разделы подряд:
 * тег (4 байта ASCII), длина (uint32), данные. Незнакомые разделы загрузка пропускает, так что новая версия
 * может добавить раздел, не ломая чтение. Числа — little-endian.
 *
 * Разделы сейчас: META — параметры мира и тик (JSON), WRLD — сущности (JSON-снимок), EXPL — разведанное (JSON),
 * LAND — карта мира (см. saveLand в terrain.ts).
 * Вызывающий может добавить свои (extras) — например, сервер кладёт игроков, а файл экспорта — название слота.
 *
 * Старые файлы поднимаются до текущей версии цепочкой MIGRATIONS: каждая миграция переводит разделы из версии v
 * в v + 1. Самая старая читаемая версия — OLDEST_VERSION: что старше, загрузка отвергает.
 */

const MAGIC = 'KHRS'
/** Самая старая читаемая версия: 22 — убран харвестер, и прежние миры не переносятся (до 20 был ещё и JSON). */
export const OLDEST_VERSION = 22

/** Разделы файла по тегам. */
export type Sections = Map<string, Uint8Array>

/** Перевод разделов из версии v в v + 1, по ключу v. Меняет разделы на месте. */
const MIGRATIONS: Record<number, (sections: Sections) => void> = {
  // Лаборатории вместо техцентра: игроку засчитываются темы того, что у него уже стоит.
  22: (sections) => {
    const world = readJson<SimSave['world']>(sections.get('WRLD'))
    if (!world) return
    adoptLabs(world)
    sections.set('WRLD', jsonSection(world))
  },
}

const encoder = new TextEncoder()
const decoder = new TextDecoder()

export const jsonSection = (value: unknown) => encoder.encode(JSON.stringify(value))
export const readJson = <T>(bytes: Uint8Array | undefined): T | undefined => (bytes ? (JSON.parse(decoder.decode(bytes)) as T) : undefined)

/** Сжатие deflate: тем же, что тело файла, хост сжимает карту для клиентов. */
export const deflate = (bytes: Uint8Array) => pipe(bytes, new CompressionStream('deflate-raw'))
export const inflate = (bytes: Uint8Array) => pipe(bytes, new DecompressionStream('deflate-raw'))

async function pipe(bytes: Uint8Array | Uint8Array[], stream: CompressionStream | DecompressionStream) {
  // Куски уходят в поток по одному, как он их берёт: склеивать их в один массив ради сжатия незачем.
  const parts = Array.isArray(bytes) ? bytes : [bytes]
  let next = 0
  const source = new ReadableStream<Uint8Array<ArrayBuffer>>({
    pull(controller) {
      if (next < parts.length) controller.enqueue(parts[next++] as Uint8Array<ArrayBuffer>)
      else controller.close()
    },
  })
  return new Uint8Array(await new Response(source.pipeThrough(stream)).arrayBuffer())
}

/** Собирает файл из разделов. */
export async function packSections(sections: Sections, version = SAVE_VERSION): Promise<Uint8Array> {
  // Тело не собирается целиком: у большой карты оно в десятки мегабайт, а сохранение идёт каждые полминуты.
  const parts: Uint8Array[] = []
  for (const [tag, data] of sections) {
    if (tag.length !== 4) throw new Error(`Тег раздела должен быть из 4 букв: ${tag}`)
    const head = new Uint8Array(8)
    head.set(encoder.encode(tag))
    new DataView(head.buffer).setUint32(4, data.length, true)
    parts.push(head, data)
  }
  const packed = await pipe(parts, new CompressionStream('deflate-raw'))
  const file = new Uint8Array(6 + packed.length)
  file.set(encoder.encode(MAGIC))
  new DataView(file.buffer).setUint16(4, version, true)
  file.set(packed, 6)
  return file
}

/** Разбирает файл на разделы и поднимает их до текущей версии. Бросает ошибку, если это не сохранение или оно не читается. */
export async function unpackSections(file: Uint8Array): Promise<Sections> {
  if (file.length < 6 || decoder.decode(file.subarray(0, 4)) !== MAGIC) throw new Error(t('errors.notSave'))
  let version = new DataView(file.buffer, file.byteOffset, file.byteLength).getUint16(4, true)
  if (version < OLDEST_VERSION) throw new Error(t('errors.saveTooOld'))
  if (version > SAVE_VERSION) throw new Error(t('errors.saveTooNew'))
  const body = await pipe(file.subarray(6), new DecompressionStream('deflate-raw'))
  const view = new DataView(body.buffer)
  const sections: Sections = new Map()
  for (let at = 0; at < body.length; ) {
    if (at + 8 > body.length) throw new Error(t('errors.saveCorrupted'))
    const tag = decoder.decode(body.subarray(at, at + 4))
    const length = view.getUint32(at + 4, true)
    if (at + 8 + length > body.length) throw new Error(t('errors.saveCorrupted'))
    sections.set(tag, body.subarray(at + 8, at + 8 + length))
    at += 8 + length
  }
  for (; version < SAVE_VERSION; version++) {
    const migrate = MIGRATIONS[version]
    if (!migrate) throw new Error(`Нет перехода сохранения с версии ${version}`)
    migrate(sections)
  }
  return sections
}

type Meta = Omit<SimSave, 'version' | 'world' | 'explored' | 'land'>

const WORLD_TAGS = new Set(['META', 'WRLD', 'LAND', 'EXPL'])

/** Метаданные рабочего файла. Короткие секции получают свои байты, чтобы не удерживать всё распакованное тело. */
export function extraSections(sections: Sections): Sections {
  const kept: Sections = new Map()
  for (const [tag, bytes] of sections) if (!WORLD_TAGS.has(tag)) kept.set(tag, bytes.slice())
  return kept
}

/** Кодирует мир. Дополнительные секции можно передать как JSON или как исходные байты прочитанного файла. */
export function encodeSave(save: SimSave, extras: Record<string, unknown> | Sections = {}): Promise<Uint8Array> {
  const { version: _, world, explored, land, ...meta } = save
  const sections: Sections = new Map([
    ['META', jsonSection(meta satisfies Meta)],
    ['WRLD', jsonSection(world)],
    ['LAND', land],
  ])
  if (explored) sections.set('EXPL', jsonSection(explored))
  if (extras instanceof Map) {
    for (const [tag, bytes] of extras) if (!WORLD_TAGS.has(tag)) sections.set(tag, bytes)
  } else {
    for (const [tag, value] of Object.entries(extras)) if (!WORLD_TAGS.has(tag)) sections.set(tag, jsonSection(value))
  }
  return packSections(sections)
}

/** Мир из файла и разделы, чтобы вызывающий прочёл свои. Бросает ошибку, если файл не читается. */
export async function decodeSave(file: Uint8Array): Promise<{ save: SimSave; sections: Sections }> {
  const sections = await unpackSections(file)
  const meta = readJson<Meta>(sections.get('META'))
  const world = readJson<SimSave['world']>(sections.get('WRLD'))
  const land = sections.get('LAND')
  if (!meta || !world || !land) throw new Error(t('errors.saveCorrupted'))
  const explored = readJson<SimSave['explored']>(sections.get('EXPL'))
  // Копия: раздел — вид на тело файла, а карта живёт дольше него.
  return { save: { version: SAVE_VERSION, ...meta, world, ...(explored && { explored }), land: land.slice() }, sections }
}
