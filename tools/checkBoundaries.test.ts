import { expect, test } from 'bun:test'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

test('границы учитывают объявленную зависимость и точку входа воркера Vite', async () => {
  const root = await mkdtemp(join(tmpdir(), 'kharos-boundaries-'))
  const web = join(root, 'apps/web')
  const engine = join(root, 'packages/engine')
  try {
    await mkdir(web, { recursive: true })
    await mkdir(engine, { recursive: true })
    await writeFile(join(engine, 'package.json'), JSON.stringify({ name: '@kharos/engine', dependencies: { '@kharos/web': '*' } }))
    await writeFile(join(engine, 'job.ts'), 'export const ready = true')
    await writeFile(join(web, 'package.json'), JSON.stringify({ name: '@kharos/web' }))
    await writeFile(join(web, 'main.ts'), [
      "new Worker(new URL('../../packages/engine/job.ts', import.meta.url))",
      "new URL('../../assets/atlas.png', import.meta.url)",
    ].join('\n'))
    const result = Bun.spawnSync([process.execPath, join(import.meta.dir, 'checkBoundaries.ts')], { cwd: root })
    expect(result.exitCode).toBe(1)
    const errors = result.stderr.toString()
    expect(errors).toContain('packages/engine/package.json → @kharos/web')
    expect(errors).toContain('apps/web/main.ts → ../../packages/engine/job.ts')
    expect(errors).not.toContain('atlas.png')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('цикл между пакетами виден по манифестам даже без исполняемых импортов', async () => {
  const root = await mkdtemp(join(tmpdir(), 'kharos-boundaries-'))
  try {
    for (const [name, dependency] of [['one', 'two'], ['two', 'one']]) {
      const dir = join(root, 'packages', name)
      await mkdir(dir, { recursive: true })
      await writeFile(join(dir, 'package.json'), JSON.stringify({ name: '@kharos/' + name, dependencies: { ['@kharos/' + dependency]: 'workspace:*' } }))
    }
    const result = Bun.spawnSync([process.execPath, join(import.meta.dir, 'checkBoundaries.ts')], { cwd: root })
    expect(result.exitCode).toBe(1)
    expect(result.stderr.toString()).toMatch(/Цикл: .*package\.json → .*package\.json → .*package\.json/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
