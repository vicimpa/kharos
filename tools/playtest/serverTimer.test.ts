import { expect, test } from 'bun:test'
import { DEFAULT_CONFIG } from '@kharos/engine/terrain'
import { createSim } from '@kharos/sim'
import { serverTimer } from './serverTimer'

const noQueue = {
  rounds: 0, prepareMs: 0, beforeQueueMs: 0, firstRoundMs: 0, queueMs: 0, encodeMs: 0, sendMs: 0,
  visible: 0, immediate: 0, queued: 0, requiredBytes: 0,
}

test('граница периода может пройти до первого круга, в нём или после, даже если кругов несколько', () => {
  const sim = createSim({ generator: { ...DEFAULT_CONFIG, blank: true }, size: 64 })
  const timer = serverTimer(sim.time, 4, seconds => {
    const advanced = sim.advance(seconds)
    const beforeQueueMs = [51, 50, 46, 45][sim.time.tick - 1]
    return { ...noQueue, advanced, hostMs: 65, simMs: 30, rounds: 2, beforeQueueMs, firstRoundMs: 5, queueMs: 10 }
  })
  try {
    for (let i = 0; i < 4; i++) timer.fire(50)
    const report = timer.summary()
    expect(report.bySteps[0]).toMatchObject({
      calls: 4, overBudget: 4, overBudgetBeforeQueue: 1, overBudgetInFirstRound: 2,
      beforeQueue: { totalMs: 192 }, firstRound: { totalMs: 20 }, queue: { totalMs: 40 },
    })
    expect(report.exceptions[1]).toMatchObject({ beforeQueueMs: 50, firstRoundMs: 5 })
  } finally { sim.destroy() }
})

test('перед догоняющим вызовом отчёт связывает остаток шага, работу предыдущего хоста и паузу', () => {
  const sim = createSim({ generator: { ...DEFAULT_CONFIG, blank: true }, size: 64 })
  const timer = serverTimer(sim.time, 6, seconds => {
    const advanced = sim.advance(seconds)
    if (sim.time.tick === 1) return {
      advanced, hostMs: 60, simMs: 30, rounds: 2, prepareMs: 10, queueMs: 8, encodeMs: 2, sendMs: 1,
      visible: 150, immediate: 3, queued: 120, requiredBytes: 650, beforeQueueMs: 47, firstRoundMs: 5,
    }
    return {
      advanced, hostMs: 92, simMs: 65, rounds: 1, prepareMs: 14, queueMs: 5, encodeMs: 1, sendMs: 1,
      visible: 200, immediate: 5, queued: 170, requiredBytes: 500, beforeQueueMs: 80, firstRoundMs: 5,
    }
  }, 'compensated')
  try {
    timer.fire(90)
    timer.fire(62)
    timer.fire(100)
    expect(timer.fire(100)).toBe(true) // Остался один шаг, хотя по времени хватило бы на два.
    const report = timer.summary()
    expect(report.beforeCatchUp).toMatchObject({
      calls: 2, overBudget: 2, withExtraRounds: 1, secondStepDuringGap: 1,
      overBudgetBeforeQueue: 1, overBudgetInFirstRound: 1, firstRound: { totalMs: 10 },
      visible: { total: 350, p50: 150, max: 200 }, queued: { total: 290, max: 170 }, requiredBytes: { total: 1150, max: 650 },
      immediate: { total: 8, max: 5 },
      remainder: { totalMs: 42, max: 40 }, host: { totalMs: 152 }, simulation: { totalMs: 95 },
      prepare: { totalMs: 24 }, queue: { totalMs: 13 }, encode: { totalMs: 3 }, send: { totalMs: 2 }, gap: { totalMs: 10, max: 8 },
    })
    expect(report.bySteps[1]).toMatchObject({ steps: 2, calls: 2, withExtraRounds: 0, prepare: { totalMs: 28 }, queue: { totalMs: 10 } })
    expect(report.overdue).toMatchObject({ calls: 3, gap: { totalMs: 18, max: 8 } })
  } finally { sim.destroy() }
})

test('ранний таймер, два шага за вызов и обрезка последнего интервала по концу партии', () => {
  const sim = createSim({ generator: { ...DEFAULT_CONFIG, blank: true }, size: 64 })
  const seconds: number[] = []
  const timer = serverTimer(sim.time, 4, elapsed => {
    seconds.push(elapsed)
    const advanced = sim.advance(elapsed)
    return { ...noQueue, advanced, hostMs: 30 * advanced, simMs: 20 * advanced }
  })
  try {
    expect(timer.fire(40)).toBe(false)
    expect(timer.fire(70)).toBe(false)
    expect(timer.fire(65)).toBe(false)
    expect(timer.fire(115)).toBe(true)
    expect(seconds.slice(0, 3)).toEqual([0.04, 0.07, 0.065])
    expect(seconds[3]).toBeCloseTo(0.025)
    expect(sim.time.tick).toBe(4)
    const report = timer.summary()
    expect(report).toMatchObject({
      calls: 4, active: 3, interval: { totalMs: 290 }, late: { totalMs: 100, max: 65 },
      droppedTicks: 0, bySteps: [
        { steps: 0, calls: 1, overBudget: 0 },
        { steps: 1, calls: 2, overBudget: 0, host: { totalMs: 60 } },
        { steps: 2, calls: 1, overBudget: 1, simulation: { totalMs: 40 } },
      ],
    })
    expect(report.exceptions.map(row => row.tick)).toEqual([0, 2, 4])
    expect(report.beforeCatchUp).toMatchObject({ calls: 1, withExtraRounds: 0, remainder: { totalMs: 40 }, gap: { totalMs: 70 } })
    expect(report.overdue).toMatchObject({ calls: 2, gap: { totalMs: 90, max: 85 } })
  } finally { sim.destroy() }
})

test('потерянные из-за предела догоняющих шагов тики не считаются выполненными', () => {
  const sim = createSim({ generator: { ...DEFAULT_CONFIG, blank: true }, size: 64 })
  const timer = serverTimer(sim.time, 10, seconds => ({ ...noQueue, advanced: sim.advance(seconds), hostMs: 75, simMs: 60 }))
  try {
    expect(timer.fire(420)).toBe(false)
    expect(sim.time.tick).toBe(5)
    expect(timer.nextDelay(420)).toBe(30)
    expect(timer.fire(230)).toBe(true)
    expect(timer.summary()).toMatchObject({ calls: 2, droppedTicks: 3, bySteps: [{ steps: 5, calls: 2 }] })
    expect(timer.summary().beforeCatchUp).toMatchObject({ calls: 1, remainder: { totalMs: 20 }, gap: { totalMs: 155 } })
  } finally { sim.destroy() }
})

test('ожидание учитывает опоздание и работу хоста, ранний вызов не сдвигает срок', () => {
  const sim = createSim({ generator: { ...DEFAULT_CONFIG, blank: true }, size: 64 })
  const timer = serverTimer(sim.time, 6, seconds => ({ ...noQueue, advanced: sim.advance(seconds), hostMs: 20, simMs: 15 }), 'compensated')
  try {
    expect(timer.nextDelay(0)).toBe(50)
    timer.fire(63)
    expect(timer.nextDelay(83.4)).toBe(17)
    timer.fire(52)
    expect(timer.nextDelay(135)).toBe(15)
    expect(timer.nextDelay(153)).toBe(0)
    timer.fire(34)
    expect(timer.nextDelay(149)).toBe(1)
    timer.fire(1)
    expect(timer.nextDelay(170)).toBe(30)
    timer.fire(105)
    expect(timer.nextDelay(275)).toBe(25)
    expect(timer.summary()).toMatchObject({
      mode: 'compensated', calls: 5, active: 4, droppedTicks: 0,
      late: { totalMs: 70 }, stepLate: { totalMs: 83, max: 55 },
    })
  } finally { sim.destroy() }
})

test('при старте в середине шага таймер учитывает уже прошедшее время', () => {
  const sim = createSim({ generator: { ...DEFAULT_CONFIG, blank: true }, size: 64 })
  try {
    sim.advance(0.125)
    const timer = serverTimer(sim.time, 5, seconds => ({ ...noQueue, advanced: sim.advance(seconds), hostMs: 2, simMs: 1 }), 'compensated')
    expect(timer.nextDelay(0)).toBe(25)
    timer.fire(30)
    expect(timer.nextDelay(32)).toBe(43)
    expect(timer.summary().stepLate.max).toBe(5)
  } finally { sim.destroy() }
})

test('опоздание на миллисекунду при каждом пробуждении не накапливается за 120 шагов', () => {
  const sim = createSim({ generator: { ...DEFAULT_CONFIG, blank: true }, size: 64 })
  const hostMs = 42
  const timer = serverTimer(sim.time, 120, seconds => ({ ...noQueue, advanced: sim.advance(seconds), hostMs, simMs: 20 }), 'compensated')
  try {
    let last = 0
    for (let tick = 1; tick <= 120; tick++) {
      const work = tick === 1 ? 0 : hostMs
      const interval = work + timer.nextDelay(last + work) + 1
      last += interval
      expect(timer.fire(interval)).toBe(tick === 120)
    }
    expect(timer.summary()).toMatchObject({
      calls: 120, active: 120, droppedTicks: 0, interval: { totalMs: 6001 },
      beforeCatchUp: { calls: 0 }, overdue: { calls: 0 },
      stepLate: { max: 1 }, bySteps: [{ steps: 1, calls: 120 }],
    })
  } finally { sim.destroy() }
})

test('компенсация не включается в ускоренной партии', () => {
  const result = Bun.spawnSync([process.execPath, 'tools/playtest/scale.ts', '1', '1', '--compensate'])
  expect(result.exitCode).not.toBe(0)
  expect(result.stderr.toString()).toContain('--realtime')
})

test('стенд создаёт счета и заданное число пар союзников до первого приказа', () => {
  const run = (...args: string[]) => Bun.spawnSync([process.execPath, 'tools/playtest/scale.ts', '3', '2', '--verify', ...args])
  const report = (...args: string[]) => {
    const child = run(...args)
    expect(child.exitCode, child.stderr.toString()).toBe(0)
    return JSON.parse(child.stdout.toString())
  }
  const original = report()
  const single = report('--alliances=0')
  const pair = report('--alliances=1')
  expect(single.entities).toBe(original.entities + 3)
  expect(pair).toMatchObject({ alliances: 1, entities: single.entities, orders: 3 })
  expect(pair.hash).not.toBe(single.hash)
  expect(pair.messages).not.toBe(single.messages)
  expect(report('--alliances=1')).toMatchObject({ hash: pair.hash, messages: pair.messages })
  for (const flags of [['--alliances=2'], ['--alliances=-1'], ['--alliances='], ['--alliances=1', '--alliances=0']]) {
    expect(run(...flags).exitCode).not.toBe(0)
  }
})

test('сетевой стенд пишет в stdout только отчёт и сверяет кадры при общем обзоре', () => {
  const result = Bun.spawnSync([process.execPath, 'tools/playtest/scale.ts', '2', '4', '--ws', '--alliances=1', '--realtime', '--compensate'])
  expect(result.exitCode, result.stderr.toString()).toBe(0)
  const report = JSON.parse(result.stdout.toString())
  expect(result.stderr.toString()).toContain('+ игрок 1')
  expect(report).toMatchObject({ transport: 'websocket', alliances: 1, ticks: 4, orders: 2 })
  expect(report.received.frames).toBe(2 * report.frames)
  expect(report.received.records).toBe(report.motions)
  expect(report.timer.active).toBe(report.frames)
  for (const group of report.timer.bySteps) {
    expect(group.firstRound.max).toBeLessThanOrEqual(group.queue.max)
    expect(group.overBudgetBeforeQueue + group.overBudgetInFirstRound).toBeLessThanOrEqual(group.overBudget)
    if (group.steps) expect(group.beforeQueue.max).toBeGreaterThan(0)
    else expect(group.firstRound.max).toBe(0)
  }
  expect(report.preparation).toHaveLength(report.frames)
  let tick = 0
  for (const frame of report.preparation) {
    tick += frame.steps
    expect(frame.tick).toBe(tick)
    expect(frame.rounds).toBeGreaterThan(0)
    expect(frame.immediate + frame.queued).toBeLessThanOrEqual(frame.visible)
  }
  expect(tick).toBe(report.ticks)
  for (const key of ['immediate', 'requiredBytes']) {
    const total = report.preparation.reduce((sum: number, row: Record<string, number>) => sum + row[key], 0)
    expect(total).toBeGreaterThan(0)
    expect(total).toBe(report.timer.bySteps.reduce((sum: number, group: Record<string, { total: number }>) => sum + group[key].total, 0))
    expect(total).toBe(report.received.byPlayer.reduce((sum: number, player: Record<string, number>) => sum + player[key], 0))
  }
})

test('в режиме сервера приказы остаются на нужном шаге, а сумма вызовов согласуется с числом тиков', () => {
  const run = (...flags: string[]) => {
    const child = Bun.spawnSync([process.execPath, 'tools/playtest/scale.ts', '2', '15', '--verify', ...flags])
    expect(child.exitCode, child.stderr.toString()).toBe(0)
    return JSON.parse(child.stdout.toString())
  }
  const limited = run('--rounds=1')
  expect(limited.preparation).toHaveLength(15)
  for (const frame of limited.preparation) expect(frame.rounds).toBe(1)
  const fast = run()
  expect(fast.timer).toBeUndefined()
  for (const mode of ['interval', 'compensated']) {
    const timed = mode === 'interval' ? run('--realtime') : run('--realtime', '--compensate')
    expect(timed.timer.mode).toBe(mode)
    expect(timed.tickPauses).toBeUndefined()
    expect(timed.ticks).toBe(15)
    expect(timed.orders).toBe(4)
    expect(timed.hash).toBe(fast.hash)
    expect(timed.groupMoves).toMatchObject([{ tick: 13, orders: 2 }])
    const groups: { steps: number; calls: number; queued: { total: number } }[] = timed.timer.bySteps
    expect(groups.reduce((sum, group) => sum + group.queued.total, 0)).toBe(timed.checked)
    expect(groups.reduce((sum, group) => sum + group.calls, 0)).toBe(timed.timer.calls)
    expect(groups.reduce((sum, group) => sum + group.calls * group.steps, 0)).toBe(timed.ticks)
  }
})
