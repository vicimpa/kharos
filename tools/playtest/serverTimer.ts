import type { Time } from '@kharos/engine/ecs'
import { tickSchedule, type TimerMode } from '@kharos/server/timer'
import { describe, distribution, type HostWork } from './tickProfile'

type Call = HostWork & { advanced: number }

/** В обоих режимах хост получает реальное время между началами вызовов. */
export function serverTimer(time: Time, ticks: number, advance: (seconds: number) => Call, mode: TimerMode = 'interval') {
  const clock = tickSchedule(time)
  const { periodMs, nextDelay } = clock
  const calls: (Call & { tick: number; intervalMs: number; lateMs: number; stepLateMs: number; remainderMs: number })[] = []
  let elapsedMs = 0

  function fire(intervalMs: number) {
    elapsedMs += intervalMs
    const stepLateMs = Math.max(0, elapsedMs - clock.deadline())
    // Не переходим границу сценария, даже если на последнем вызове накопилось несколько шагов.
    const remaining = (ticks - time.tick - time.alpha) * time.step
    const seconds = Math.min(intervalMs / 1000, remaining)
    const call = clock.advance(seconds, advance)
    calls.push({
      ...call, tick: time.tick, intervalMs, lateMs: Math.max(0, intervalMs - periodMs), stepLateMs,
      remainderMs: time.alpha * periodMs,
    })
    return time.tick >= ticks
  }

  function run() {
    return new Promise<void>((resolve, reject) => {
      const cancel = clock.start(mode, elapsed => {
        try {
          if (!fire(elapsed)) return
          resolve()
        } catch (error) {
          reject(error)
        }
        cancel()
      })
    })
  }

  function summarizeCalls(rows: Call[]) {
    return {
      calls: rows.length, overBudget: rows.filter(row => row.hostMs > periodMs).length,
      overBudgetBeforeQueue: rows.filter(row => row.beforeQueueMs > periodMs).length,
      overBudgetInFirstRound: rows.filter(row => row.beforeQueueMs <= periodMs && row.beforeQueueMs + row.firstRoundMs > periodMs).length,
      withExtraRounds: rows.filter(row => row.rounds > 1).length,
      visible: distribution(rows.map(row => row.visible)),
      immediate: distribution(rows.map(row => row.immediate)),
      queued: distribution(rows.map(row => row.queued)),
      requiredBytes: distribution(rows.map(row => row.requiredBytes)),
      host: describe(rows.map(row => row.hostMs)),
      simulation: describe(rows.map(row => row.simMs)),
      otherHostWork: describe(rows.map(row => row.hostMs - row.simMs)),
      prepare: describe(rows.map(row => row.prepareMs)),
      beforeQueue: describe(rows.map(row => row.beforeQueueMs)),
      firstRound: describe(rows.map(row => row.firstRoundMs)),
      queue: describe(rows.map(row => row.queueMs)),
      encode: describe(rows.map(row => row.encodeMs)),
      send: describe(rows.map(row => row.sendMs)),
    }
  }

  function summary() {
    const steps = [...new Set(calls.map(call => call.advanced))].sort((a, b) => a - b)
    // Интервал отсчитывается от начала предыдущего вызова. В него входит и работа хоста.
    const before = []
    const overdue: number[] = []
    for (let i = 1; i < calls.length; i++) {
      const previous = calls[i - 1]
      const gapMs = calls[i].intervalMs - previous.hostMs
      if (previous.remainderMs + previous.hostMs >= periodMs) overdue.push(gapMs)
      if (calls[i].advanced > 1) before.push({ ...previous, gapMs })
    }
    return {
      mode, periodMs, calls: calls.length, active: calls.filter(call => call.advanced).length, droppedTicks: clock.droppedTicks,
      interval: describe(calls.map(call => call.intervalMs)),
      late: describe(calls.map(call => call.lateMs)),
      stepLate: describe(calls.map(call => call.stepLateMs)),
      overdue: { calls: overdue.length, gap: describe(overdue) },
      beforeCatchUp: {
        ...summarizeCalls(before),
        secondStepDuringGap: before.filter(row => row.remainderMs + row.hostMs < 2 * periodMs).length,
        remainder: describe(before.map(row => row.remainderMs)),
        gap: describe(before.map(row => row.gapMs)),
      },
      bySteps: steps.map(count => ({ steps: count, ...summarizeCalls(calls.filter(call => call.advanced === count)) })),
      exceptions: calls.filter(call => call.advanced !== 1 || call.hostMs > periodMs || call.lateMs >= periodMs),
    }
  }
  return { fire, nextDelay, run, summary }
}
