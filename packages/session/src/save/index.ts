import { areaOf, savedArea } from '@kharos/engine/terrain'
import { SAVE_VERSION, type SimSave, boundsOf } from '@kharos/sim'
import { t } from '@kharos/i18n/catalog'
import { jsonSection, packSections, readJson, textSection, unpackSections, type Sections } from './sections'

export { deflate, inflate } from '../compression'
export { OLDEST_VERSION, jsonSection, packSections, readJson, unpackSections, type Sections } from './sections'

type Meta = Omit<SimSave, 'version' | 'world' | 'explored' | 'land'>

const WORLD_TAGS = new Set(['META', 'WRLD', 'LAND', 'EXPL'])

/** Метаданные рабочего файла. Короткие секции получают свои байты, чтобы не удерживать всё распакованное тело. */
export function extraSections(sections: Sections): Sections {
  const kept: Sections = new Map()
  for (const [tag, bytes] of sections) if (!WORLD_TAGS.has(tag)) kept.set(tag, bytes.slice())
  return kept
}

/** Кодирует мир. Дополнительные секции можно передать как JSON или как исходные байты прочитанного файла. */
export function encodeSave(save: SimSave | SimSave<string>, extras: Record<string, unknown> | Sections = {}): Promise<Uint8Array> {
  const { version: _, world, explored, land, ...meta } = save
  const sections: Sections = new Map([
    ['META', jsonSection(meta satisfies Meta)],
    ['WRLD', typeof world === 'string' ? textSection(world) : jsonSection(world)],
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

function matchesMap({ size, height = size }: Meta, bytes: Uint8Array) {
  if (!Number.isSafeInteger(size) || size <= 0 || !Number.isSafeInteger(height) || height <= 0) return false
  const actual = savedArea(bytes)
  if (!actual) return false
  const expected = areaOf(boundsOf(size, height))
  return actual.left === expected.left && actual.top === expected.top &&
    actual.width === expected.width && actual.height === expected.height
}

/** Мир из файла и разделы, чтобы вызывающий прочёл свои. Бросает ошибку, если файл не читается. */
export async function decodeSave(file: Uint8Array): Promise<{ save: SimSave; sections: Sections }> {
  const sections = await unpackSections(file)
  const meta = readJson<Meta>(sections.get('META'))
  const world = readJson<SimSave['world']>(sections.get('WRLD'))
  const land = sections.get('LAND')
  if (!meta || !world || !land || !matchesMap(meta, land)) throw new Error(t('errors.saveCorrupted'))
  const explored = readJson<SimSave['explored']>(sections.get('EXPL'))
  // Копия: раздел — вид на тело файла, а карта живёт дольше него.
  return { save: { ...meta, version: SAVE_VERSION, world, ...(explored && { explored }), land: land.slice() }, sections }
}
