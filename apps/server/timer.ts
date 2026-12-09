import type { Time } from '@kharos/engine/ecs'

export type TimerMode = 'compensated' | 'interval'

/** Одно расписание на непрерывный отрезок работы хоста. Время остановки в партию не входит. */
export function tickSchedule(time: Time) {
  const periodMs = time.step * 1000
  const initialMs = (time.tick + time.alpha) * periodMs
  let droppedTicks = 0

  // Отброшенные циклом шаги уже позади. Ранний вызов без шага не сдвигает срок.
  const deadline = () => (time.tick + droppedTicks + 1) * periodMs - initialMs
  const nextDelay = (elapsedMs: number) => Math.max(0, Math.ceil(deadline() - elapsedMs))

  function advance<T>(seconds: number, run: (seconds: number) => T): T {
    const before = time.tick
    const pending = time.alpha + seconds / time.step
    const result = run(seconds)
    droppedTicks += Math.round(pending - (time.tick - before) - time.alpha)
    return result
  }

  function start(mode: TimerMode, onWake: (intervalMs: number) => void) {
    const startMs = performance.now()
    let last = startMs
    let stopped = false
    let handle: ReturnType<typeof setTimeout>
    const schedule = () => setTimeout(wake, nextDelay(performance.now() - startMs))
    function wake() {
      if (stopped) return
      const now = performance.now()
      const elapsed = now - last
      last = now
      onWake(elapsed)
      if (!stopped && mode === 'compensated') handle = schedule()
    }
    handle = mode === 'compensated' ? schedule() : setInterval(wake, periodMs)
    return () => {
      stopped = true
      if (mode === 'compensated') clearTimeout(handle)
      else clearInterval(handle)
    }
  }

  return { start, advance, deadline, nextDelay, periodMs, get droppedTicks() { return droppedTicks } }
}
