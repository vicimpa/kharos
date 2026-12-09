import { SAVE_VERSION, type SimSave } from '@kharos/sim'
import { adoptLabs } from '@kharos/sim/economy'
import { t } from '@kharos/i18n/catalog'
import { deflate, inflate } from '../compression'

/** KHRS, версия uint16 и тело deflate-raw. Каждый раздел хранит ASCII-тег, длину uint32 и данные. Числа little-endian. */
const MAGIC = 'KHRS'
/** Самая старая читаемая версия: 22 — убран харвестер, и прежние миры не переносятся (до 20 был ещё и JSON). */
export const OLDEST_VERSION = 22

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

export const textSection = (text: string) => encoder.encode(text)
export const jsonSection = (value: unknown) => textSection(JSON.stringify(value))
export const readJson = <T>(bytes: Uint8Array | undefined): T | undefined => (bytes ? (JSON.parse(decoder.decode(bytes)) as T) : undefined)

const validTag = (tag: string) => /^[\x20-\x7e]{4}$/.test(tag)

export async function packSections(sections: Sections, version = SAVE_VERSION): Promise<Uint8Array> {
  // Заголовки и данные уходят в компрессор отдельно, чтобы не копировать всю карту.
  const parts: Uint8Array[] = []
  for (const [tag, data] of sections) {
    if (!validTag(tag)) throw new Error(`Тег раздела должен состоять из четырёх печатных символов ASCII: ${tag}`)
    const head = new Uint8Array(8)
    head.set(encoder.encode(tag))
    new DataView(head.buffer).setUint32(4, data.length, true)
    parts.push(head, data)
  }
  const packed = await deflate(parts)
  const file = new Uint8Array(6 + packed.length)
  file.set(encoder.encode(MAGIC))
  new DataView(file.buffer).setUint16(4, version, true)
  file.set(packed, 6)
  return file
}

function readSections(body: Uint8Array): Sections {
  const view = new DataView(body.buffer, body.byteOffset, body.byteLength)
  const sections: Sections = new Map()
  let offset = 0
  while (offset < body.length) {
    const dataStart = offset + 8
    if (dataStart > body.length) throw new Error(t('errors.saveCorrupted'))
    const tag = decoder.decode(body.subarray(offset, offset + 4))
    const dataEnd = dataStart + view.getUint32(offset + 4, true)
    if (!validTag(tag) || sections.has(tag) || dataEnd > body.length) throw new Error(t('errors.saveCorrupted'))
    sections.set(tag, body.subarray(dataStart, dataEnd))
    offset = dataEnd
  }
  return sections
}

export async function unpackSections(file: Uint8Array): Promise<Sections> {
  if (file.length < 6 || decoder.decode(file.subarray(0, 4)) !== MAGIC) throw new Error(t('errors.notSave'))
  let version = new DataView(file.buffer, file.byteOffset, file.byteLength).getUint16(4, true)
  if (version < OLDEST_VERSION) throw new Error(t('errors.saveTooOld'))
  if (version > SAVE_VERSION) throw new Error(t('errors.saveTooNew'))
  const sections = readSections(await inflate(file.subarray(6)))
  for (; version < SAVE_VERSION; version++) {
    const migrate = MIGRATIONS[version]
    if (!migrate) throw new Error(`Нет перехода сохранения с версии ${version}`)
    migrate(sections)
  }
  return sections
}
