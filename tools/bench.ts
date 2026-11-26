/**
 * Скорость симуляции на разных рантаймах: один и тот же бандл гоняется под Bun и Node.
 * bun build tools/bench.ts --target=node --outfile=<файл>.mjs, потом bun <файл>.mjs и node <файл>.mjs.
 * Замеры: экономика тестовой базы 5 минут и бой двух армий по N юнитов минуту. Печатает строку JSON: время тика в мс.
 */
import { DEFAULT_SETTINGS } from '@kharos/shared/settings'
import { createSim, type Sim } from '@kharos/sim-ts'
import { spawnSandbox } from '@kharos/sim-ts/sandbox'
import { marchOpposingArmies } from './harness/opposingArmies'

const options = { generator: DEFAULT_SETTINGS.generator, size: 1024 }

/** Гоняет ticks тиков и отдаёт среднее и 95-й перцентиль времени тика в мс. */
function run(sim: Sim, seconds: number) {
  const ticks = Math.round(seconds / sim.time.step)
  const times: number[] = []
  for (let i = 0; i < ticks; i++) {
    const t = performance.now()
    sim.advance(sim.time.step)
    times.push(performance.now() - t)
  }
  const total = times.reduce((a, b) => a + b, 0)
  times.sort((a, b) => a - b)
  return { total: Math.round(total), mean: +(total / ticks).toFixed(3), p95: +times[Math.floor(ticks * 0.95)].toFixed(3) }
}

const economy = createSim(options)
if (!spawnSandbox(economy, 1)) throw new Error('Сандбокс не встал')
const eco = run(economy, 60 * 5)

const n = Number(process.argv[2] ?? 400)
const battle = createSim({ ...options, rules: { techTree: false } })
marchOpposingArmies(battle, n)
const fight = run(battle, 60)

const runtime = typeof (globalThis as { Bun?: unknown }).Bun === 'object' ? 'bun' : 'node'
console.log(JSON.stringify({ runtime, economy: eco, battle: fight }))
