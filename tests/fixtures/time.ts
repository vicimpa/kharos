import { type Sim, TICKS_PER_SECOND } from '@kharos/sim'

export const TICK = 1 / TICKS_PER_SECOND

/** Один вызов на тик, чтобы ограничение тиков в кадре не отбрасывало время. */
export function ticks(sim: Sim, count: number) {
  for (let i = 0; i < count; i++) sim.advance(sim.time.step)
}

export function seconds(sim: Sim, duration: number) {
  ticks(sim, Math.round(duration / sim.time.step))
}

export function until(sim: Sim, done: () => boolean, limit = 120) {
  const ticks = Math.round(limit / sim.time.step)
  for (let i = 0; i < ticks; i++) {
    if (done()) return
    sim.advance(sim.time.step)
  }
  if (!done()) throw new Error(`Условие не выполнено за ${limit} с, тик ${sim.time.tick}`)
}

export function seeded(seed = 7) {
  return () => (seed = (seed * 16807) % 2147483647) / 2147483647
}
