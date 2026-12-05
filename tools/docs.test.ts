import { expect, test } from 'bun:test'
import { existsSync } from 'node:fs'
import { dirname, relative, resolve } from 'node:path'

const root = resolve(import.meta.dir, '..')
const guides = [
  'readme.md', 'packages/sim/src/data/README.md',
  ...new Bun.Glob('docs/**/*.md').scanSync(root),
  '.audit/refactoring/VERIFICATION.md',
]

test('локальные ссылки в документации ведут к существующим файлам', async () => {
  const missing: string[] = []
  for (const guide of guides) {
    const file = resolve(root, guide)
    const source = await Bun.file(file).text()
    for (const [, path] of source.matchAll(/\]\(([^)#\s]+)(?:#[^)]*)?\)/g)) {
      if (/^[a-z]+:/i.test(path)) continue
      const target = resolve(dirname(file), decodeURIComponent(path))
      if (!existsSync(target)) missing.push(`${guide} → ${relative(root, target)}`)
    }
  }
  expect(missing).toEqual([])
})
