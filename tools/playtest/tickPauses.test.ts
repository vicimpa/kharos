import { expect, test } from 'bun:test'
import { tickPauses } from './tickPauses'

test('стенд по умолчанию отдаёт управление после четвёртого тика, сдвиг не меняет период', () => {
  const pauses = (...args: string[]) => {
    const turns = tickPauses(['--ws', ...args])!
    return Array.from({ length: 10 }, (_, i) => i + 1).filter(turns.due)
  }
  expect(pauses()).toEqual([4, 8])
  expect(pauses('--yield-offset=2')).toEqual([2, 6, 10])
  expect(pauses('--yield-every=3', '--yield-offset=1')).toEqual([1, 4, 7, 10])
  expect(pauses('--yield-every=1')).toHaveLength(10)
  expect(tickPauses([])).toBeUndefined()
})

test('при прямой передаче кадров паузы включаются явным периодом, в том числе со сверкой сообщений', () => {
  expect(tickPauses(['--verify'])).toBeUndefined()
  const turns = tickPauses(['--verify', '--yield-every=4', '--yield-offset=2'])!
  expect([1, 2, 3, 4, 5, 6].filter(turns.due)).toEqual([2, 6])
})

test('для пауз нужен целый период и смещение внутри периода', () => {
  expect(tickPauses(['--ws', '--realtime'])).toBeUndefined()
  expect(() => tickPauses(['--ws', '--realtime', '--yield-every=1'])).toThrow()
  expect(() => tickPauses(['--realtime', '--yield-offset=0'])).toThrow()
  expect(() => tickPauses(['--yield-offset=0'])).toThrow()
  expect(() => tickPauses(['--ws', '--yield-every=2', '--yield-every=3'])).toThrow()
  for (const arg of ['--yield-every', '--yield-every=0', '--yield-every=2.5', '--yield-offset=', '--yield-offset=-1', '--yield-offset=4']) {
    expect(() => tickPauses(['--ws', arg])).toThrow()
  }
})

test('отчёт отделяет старт и приказы, различает паузу и доставку и учитывает все превышения', () => {
  const turns = tickPauses(['--ws'])!
  const sample = (tick: number, hostMs: number, moveOrders = 0, yieldMs?: number) =>
    turns.sample({ tick, hostMs, simMs: hostMs - 3, moveOrders, yieldMs, overBudget: hostMs > 50 })
  sample(1, 85)
  sample(2, 50)
  sample(3, 5)
  sample(4, 6)
  turns.received()
  turns.received()
  sample(5, 54, 0, 7)
  sample(6, 51)
  sample(7, 6)
  sample(8, 6)
  sample(9, 8, 0, 0)
  turns.received()
  sample(10, 52, 200)
  turns.received()
  const report = turns.summary()
  expect(report.afterYield).toMatchObject({
    ticks: 2, overBudget: 1, frames: 2, withFrames: 1, host: { totalMs: 62 }, simulation: { totalMs: 56 },
    otherHostWork: { totalMs: 6 }, yield: { totalMs: 7 },
  })
  expect(report.between).toMatchObject({ ticks: 6, overBudget: 1, frames: 0 })
  expect(report.orders).toMatchObject({ ticks: 1, overBudget: 1, frames: 1 })
  expect(report.tailFrames).toBe(1)
  expect(report.overruns.map(row => row.tick)).toEqual([1, 5, 6, 10])
  expect(report.overruns[1]).toMatchObject({ frames: 2, yieldMs: 7, simMs: 51, hostMs: 54 })
  expect(report.overruns[2].yieldMs).toBeUndefined()
  expect(report.overruns[3].moveOrders).toBe(200)
})

test('после каждого тика можно принимать кадры, превышения сохраняются и за пределами двадцатки', () => {
  const turns = tickPauses(['--ws', '--yield-every=1'])!
  for (let tick = 1; tick <= 25; tick++) {
    if (tick > 1) turns.received()
    turns.sample({ tick, hostMs: 55, simMs: 23, moveOrders: tick === 13 ? 2 : 0, overBudget: true, yieldMs: tick > 1 ? 2 : undefined })
  }
  const report = turns.summary()
  expect(report.overruns).toHaveLength(25)
  expect(report.afterYield).toMatchObject({ ticks: 23, frames: 23, overBudget: 23, yield: { totalMs: 46 } })
  expect(report.orders).toMatchObject({ ticks: 1, frames: 1, yield: { totalMs: 2 } })
  expect(report.between.ticks).toBe(0)
  expect(report.between.yield).toBeUndefined()
})

test('паузы между тиками не добавляют стартовую карту к сообщениям проверяемой партии', () => {
  function run(...args: string[]) {
    const result = Bun.spawnSync([process.execPath, 'tools/playtest/scale.ts', '2', '17', '--verify', '--rounds=1', ...args])
    expect(result.exitCode, result.stderr.toString()).toBe(0)
    return JSON.parse(result.stdout.toString())
  }
  const direct = run()
  const paused = run('--yield-every=3', '--yield-offset=1')
  expect(direct.tickPauses).toBeUndefined()
  expect(paused.tickPauses).toMatchObject({
    afterYield: { ticks: 6, frames: 0 }, between: { ticks: 9 }, orders: { ticks: 1 }, tailFrames: 0,
  })
  expect(paused.hash).toBe(direct.hash)
  expect(paused.bytes).toBe(direct.bytes)
  expect(paused.messages).toBe(direct.messages)
})
