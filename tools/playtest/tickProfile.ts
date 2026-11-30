import type { Sim, SimHooks } from '@kharos/sim/sim'

/** Системы тика и стоимость хоста поверх симуляции. Подключается только в замере. */
export function tickProfile() {
  const systems = new Map<string, number[]>()
  const simulation: number[] = []
  const overhead: number[] = []
  const total: number[] = []
  const slow: { tick: number; hostMs: number; simMs: number; systems: [string, number][] }[] = []
  let simMs = 0
  let step = 0

  const hooks: SimHooks = {
    systems: list => list.map(([name, update]) => {
      const samples: number[] = []
      systems.set(name, samples)
      return [name, (world, time) => {
        const start = performance.now()
        update(world, time)
        samples[step] = performance.now() - start
      }]
    }),
  }
  function attach(sim: Sim) {
    const advance = sim.advance.bind(sim)
    sim.advance = seconds => {
      const start = performance.now()
      const ticks = advance(seconds)
      simMs = performance.now() - start
      return ticks
    }
  }
  function sample(ms: number, tick: number) {
    total.push(ms)
    simulation.push(simMs)
    overhead.push(ms - simMs)
    if (ms > 10) {
      const phases = [...systems].map(([name, samples]): [string, number] => [name, samples[step]])
      phases.sort((a, b) => b[1] - a[1])
      slow.push({ tick, hostMs: ms, simMs, systems: phases.slice(0, 5) })
    }
    step++
  }
  const summary = () => ({
    ticks: step,
    total: describe(total),
    simulation: describe(simulation),
    otherHostWork: describe(overhead),
    systems: [...systems].map(([name, samples]) => ({ name, ...describe(samples) })).sort((a, b) => b.totalMs - a.totalMs),
    slowTicks: slow.sort((a, b) => b.hostMs - a.hostMs).slice(0, 20),
  })
  return { hooks, attach, sample, summary }
}

function describe(samples: number[]) {
  const data = [...samples].sort((a, b) => a - b)
  const at = (q: number) => +(data[Math.floor((data.length - 1) * q)] ?? 0).toFixed(3)
  return { totalMs: Math.round(data.reduce((sum, ms) => sum + ms, 0)), p50: at(0.5), p95: at(0.95), p99: at(0.99), max: at(1) }
}
