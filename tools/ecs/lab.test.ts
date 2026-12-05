import { expect, test } from 'bun:test'
import { fileURLToPath } from 'node:url'
import { createFixture, emptyUnit, scenarios, stateHash, type Fixture } from './scenario'
import { createRunner, layouts } from './runner'

test('представления совпадают после каждого тика, включая смену состава и поступления', async () => {
  for (const scenario of scenarios) {
    const fixture = createFixture(scenario, 129, 25, 117)
    const variants = await Promise.all(layouts.map(layout => createRunner(fixture, layout)))
    try {
      for (let tick = 0; tick < fixture.orders.length; tick++) {
        const expected = await variants[0].step(tick)
        for (const runner of variants.slice(1)) {
          const actual = await runner.step(tick)
          expect(actual.active).toBe(expected.active)
          expect(stateHash(runner)).toBe(stateHash(variants[0]))
        }
      }
      if (scenario === 'logistics') expect(variants[0].delivered.some(value => value > 0)).toBe(true)
    } finally {
      await Promise.all(variants.map(runner => runner.close()))
    }
  }
})

test('воркеры с сообщениями и Atomics совпадают с одиночным проходом на границах диапазонов', async () => {
  for (const scenario of scenarios) {
    const fixture = createFixture(scenario, 97, 17, 7)
    const serial = await createRunner(fixture, 'columns')
    const workers = await Promise.all([
      createRunner(fixture, 'shared-message', 3), createRunner(fixture, 'shared-atomic', 4),
      createRunner(fixture, 'batch-atomic', 3), createRunner(fixture, 'wasm-atomic', 4),
    ])
    try {
      for (let tick = 0; tick < fixture.orders.length; tick++) {
        await serial.step(tick)
        for (const runner of workers) {
          await runner.step(tick)
          expect(stateHash(runner)).toBe(stateHash(serial))
        }
      }
    } finally {
      await Promise.all([serial.close(), ...workers.map(runner => runner.close())])
    }
  }
})

test('двое соседей в разных диапазонах получают одинаковый урон из снимка начала тика', async () => {
  const fighter = (x: number) => ({ ...emptyUnit(), x, y: 25, goalX: x, goalY: 25, health: 10, active: true })
  const fixture: Fixture = { scenario: 'battle', units: [fighter(24.5), fighter(25.5)], orders: [[]] }
  const runner = await createRunner(fixture, 'shared-atomic', 2)
  try {
    expect((await runner.step(0)).active).toBe(2)
    const first = emptyUnit()
    const second = emptyUnit()
    runner.read(0, first)
    runner.read(1, second)
    expect(first.health).toBe(9.975)
    expect(second.health).toBe(9.975)
    expect(first.x).toBeCloseTo(24.485, 12)
    expect(second.x).toBeCloseTo(25.515, 12)
  } finally {
    await runner.close()
  }
})

test('CLI изолирует прогоны и выдаёт сопоставимые JSON-результаты', async () => {
  const path = fileURLToPath(new URL('./bench.ts', import.meta.url))
  const child = Bun.spawn([process.execPath, path, '--scenarios=march', '--entities=0,32', '--layouts=ecs,shared-message,wasm-atomic',
    '--workers=3', '--warmup=2', '--ticks=3', '--trials=2', '--json'], { stdout: 'pipe', stderr: 'inherit' })
  const { rows } = await new Response(child.stdout).json() as { rows: { entities: number; ticks: number; hash: string; workers: number }[] }
  expect(await child.exited).toBe(0)
  expect(rows.map(row => [row.entities, row.ticks, row.workers])).toEqual([
    [0, 6, 0], [0, 6, 3], [0, 6, 3], [32, 6, 0], [32, 6, 3], [32, 6, 3],
  ])
  for (const size of [0, 32]) expect(new Set(rows.filter(row => row.entities === size).map(row => row.hash)).size).toBe(1)
})

test('запоздалое пробуждение не заставляет воркер повторно обработать пустой тик', async () => {
  const fixture = createFixture('march', 0, 1200, 117)
  const runner = await createRunner(fixture, 'shared-atomic', 12)
  try {
    for (let tick = 0; tick < fixture.orders.length; tick++) expect((await runner.step(tick)).active).toBe(0)
  } finally {
    await runner.close()
  }
}, 20_000)
