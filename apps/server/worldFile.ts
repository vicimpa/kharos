import { readFileSync, renameSync, writeFileSync } from 'node:fs'
import type { HostSave } from '@kharos/session/host'
import { decodeSave, encodeSave, extraSections, jsonSection, readJson, type Sections } from '@kharos/session/save'

/** Записи одного мира выполняются по порядку. Ошибку получает вызывающий, следующая запись может повториться. */
export function createWorldWriter(path: string, extras?: Sections) {
  let pending = Promise.resolve()
  const sections = new Map(extras)
  const previous = readJson<Record<string, unknown>>(sections.get('HOST'))
  return ({ sim, ...players }: HostSave | HostSave<string>) => {
    const written = pending.then(async () => {
      const temporary = `${path}.tmp`
      sections.set('HOST', jsonSection({ ...previous, ...players }))
      writeFileSync(temporary, await encodeSave(sim, sections))
      renameSync(temporary, path)
    })
    pending = written.catch(() => {})
    return written
  }
}

export async function loadWorld(path: string): Promise<{ state: HostSave; extras: Sections } | undefined> {
  // Отказ файловой системы не делает файл повреждённым. При нём запуск прерывается до подмены мира.
  let bytes: Uint8Array
  try {
    bytes = readFileSync(path)
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return undefined
    throw error
  }
  try {
    const { save, sections } = await decodeSave(bytes)
    const host = readJson<Omit<HostSave, 'sim'>>(sections.get('HOST')) ?? { players: {}, names: {} }
    return { state: { ...host, sim: save }, extras: extraSections(sections) }
  } catch (error) {
    const aside = `${path}.${Date.now()}.old`
    renameSync(path, aside)
    console.log(`сохранение не читается (${error instanceof Error ? error.message : error}), отложено в ${aside}, мир начинается заново`)
    return undefined
  }
}
