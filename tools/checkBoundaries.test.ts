import { expect, test } from 'bun:test'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

test('границы учитывают объявленную зависимость и точку входа воркера Vite', async () => {
  const root = await mkdtemp(join(tmpdir(), 'kharos-boundaries-'))
  const web = join(root, 'apps/web')
  const ecs = join(root, 'packages/ecs')
  try {
    await mkdir(web, { recursive: true })
    await mkdir(ecs, { recursive: true })
    await writeFile(join(ecs, 'package.json'), JSON.stringify({ name: '@kharos/ecs', dependencies: { '@kharos/web': '*' } }))
    await writeFile(join(ecs, 'job.ts'), 'export const ready = true')
    await writeFile(join(web, 'package.json'), JSON.stringify({ name: '@kharos/web' }))
    await writeFile(join(web, 'main.ts'), [
      "new Worker(new URL('../../packages/ecs/job.ts', import.meta.url))",
      "new URL('../../assets/atlas.png', import.meta.url)",
    ].join('\n'))
    const result = Bun.spawnSync([process.execPath, join(import.meta.dir, 'checkBoundaries.ts')], { cwd: root })
    expect(result.exitCode).toBe(1)
    const errors = result.stderr.toString()
    expect(errors).toContain('packages/ecs/package.json → @kharos/web')
    expect(errors).toContain('apps/web/main.ts → ../../packages/ecs/job.ts')
    expect(errors).not.toContain('atlas.png')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
