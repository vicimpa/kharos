import { renameSync, writeFileSync } from 'node:fs'
import type { HostSave } from '@kharos/host'
import { encodeSave, jsonSection, readJson, type Sections } from '@kharos/protocol/save'

/** Записи одного мира выполняются по порядку. Ошибку получает вызывающий, следующая запись может повториться. */
export function createWorldWriter(path: string, extras?: Sections) {
  let pending = Promise.resolve()
  const sections = new Map(extras)
  const previous = readJson<Record<string, unknown>>(sections.get('HOST'))
  return ({ sim, ...players }: HostSave) => {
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
