import { expect, test } from 'bun:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

async function violations(files: Record<string, string>) {
  const root = await mkdtemp(join(tmpdir(), 'kharos-boundaries-'))
  try {
    for (const [file, source] of Object.entries(files)) await Bun.write(join(root, file), source)
    const result = Bun.spawnSync([process.execPath, join(import.meta.dir, 'checkBoundaries.ts')], { cwd: root })
    expect(result.exitCode).toBe(1)
    return result.stderr.toString()
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

test('границы учитывают объявленную зависимость и точку входа воркера Vite', async () => {
  const errors = await violations({
    'packages/engine/package.json': JSON.stringify({ name: '@kharos/engine', dependencies: { '@kharos/web': '*' } }),
    'packages/engine/job.ts': 'export const ready = true',
    'apps/web/package.json': JSON.stringify({ name: '@kharos/web' }),
    'apps/web/main.ts': [
      "new Worker(new URL('../../packages/engine/job.ts', import.meta.url))",
      "new URL('../../assets/atlas.png', import.meta.url)",
    ].join('\n'),
  })
  expect(errors).toContain('packages/engine/package.json → @kharos/web')
  expect(errors).toContain('apps/web/main.ts → ../../packages/engine/job.ts')
  expect(errors).not.toContain('atlas.png')
})

test('цикл между пакетами виден по манифестам даже без исполняемых импортов', async () => {
  const errors = await violations({
    'packages/one/package.json': JSON.stringify({ name: '@kharos/one', dependencies: { '@kharos/two': 'workspace:*' } }),
    'packages/two/package.json': JSON.stringify({ name: '@kharos/two', dependencies: { '@kharos/one': 'workspace:*' } }),
  })
  expect(errors).toMatch(/Цикл: .*package\.json → .*package\.json → .*package\.json/)
})

test('перенос файла не оставляет недействующий публичный вход пакета', async () => {
  const errors = await violations({
    'packages/sim/package.json': JSON.stringify({
      name: '@kharos/sim',
      exports: { '.': './src/index.ts', './orders': './src/orders.ts', './data/*': './src/data/*.ts' },
    }),
    'packages/sim/src/index.ts': 'export const ready = true',
    'packages/sim/src/data/units.ts': 'export const units = []',
    'packages/sim/src/orders/follow.ts': 'export function follow() {}',
  })
  expect(errors).toContain('@kharos/sim/orders → ./src/orders.ts')
  expect(errors).not.toContain('index.ts')
  expect(errors).not.toContain('data/*')
})

test('клиент использует только объявленные зависимости и обходится без модулей сервера', async () => {
  const errors = await violations({
    'apps/web/package.json': JSON.stringify({ name: '@kharos/web', dependencies: { '@scope/lib': '*' } }),
    'apps/web/main.ts': "import type { X } from 'other/types'; import '@scope/lib/sub'; import('node:fs')",
  })
  expect(errors).toContain('apps/web/main.ts → other/types')
  expect(errors).toContain('apps/web/main.ts → node:fs')
  expect(errors).not.toContain('@scope/lib')
})

test('после переноса проверяются типы, конкретные пути шаблона и файлы воркеров', async () => {
  const errors = await violations({
    'packages/sim/package.json': JSON.stringify({ name: '@kharos/sim', exports: { './data/*': './src/data/*.ts' } }),
    'packages/sim/src/data/units.ts': 'export type Unit = number',
    'packages/sim/src/data/terrain/tiles.ts': 'export type Tile = number',
    'packages/sim/src/private.ts': 'export type Internal = number',
    'apps/web/package.json': JSON.stringify({ name: '@kharos/web', dependencies: { '@kharos/sim': '*' } }),
    'apps/web/main.ts': [
      "import type { Unit } from '@kharos/sim/data/units'",
      "import type { Tile } from '@kharos/sim/data/terrain/tiles'",
      "import type { Lost } from '@kharos/sim/data/missing'",
      "import type { Internal } from '@kharos/sim/src/private'",
      "new Worker(new URL('./removed.ts', import.meta.url))",
      "import './gone'",
    ].join('\n'),
  })
  expect(errors).not.toContain('data/units')
  expect(errors).not.toContain('terrain/tiles')
  expect(errors).toContain('apps/web/main.ts → @kharos/sim/data/missing')
  expect(errors).toContain('apps/web/main.ts → @kharos/sim/src/private')
  expect(errors).toContain('apps/web/main.ts → ./removed.ts')
  expect(errors).toContain('apps/web/main.ts → ./gone')
})
