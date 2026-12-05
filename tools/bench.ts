/**
 * Скорость симуляции на разных рантаймах: один и тот же бандл гоняется под Bun и Node.
 * bun build tools/bench.ts --target=node --outfile=<файл>.mjs, потом bun <файл>.mjs и node <файл>.mjs.
 * Замеры: экономика тестовой базы 5 минут и бой двух армий по N юнитов минуту. С флагом --verify выдаёт хеши мира и карты.
 */
import { createHash } from 'node:crypto'
import { DEFAULT_CONFIG } from '@kharos/engine/terrain'
import { type Sim, createSim } from '@kharos/sim'
import { spawnSandbox } from '@kharos/sim/scenarios'
import { marchOpposingArmies } from './load/opposingArmies'

const args = process.argv.slice(2)
const verify = args.includes('--verify')
const unitsPerSide = Number(args.find(arg => arg !== '--verify') ?? 400)
if (!Number.isSafeInteger(unitsPerSide) || unitsPerSide < 1) throw new Error('Укажите целое положительное число юнитов на сторону')
const options = { generator: DEFAULT_CONFIG, size: 1024 }

/** Отдельный прогон без замера времени. Сохранение собирает ленивые чанки и влияет на последующие тики. */
function checkpoints(sim: Sim, ticks: number) {
  const hashes: Record<number, string> = {}
  for (let tick = 1; tick <= ticks; tick++) {
    sim.advance(sim.time.step)
    if (tick % 100 !== 0 && tick !== ticks) continue
    const { world, land } = sim.save()
    hashes[tick] = createHash('sha256').update(JSON.stringify(world)).update(land).digest('hex')
  }
  return { ticks, hashes }
}

function measure(sim: Sim, ticks: number) {
  const times: number[] = []
  for (let i = 0; i < ticks; i++) {
    const t = performance.now()
    sim.advance(sim.time.step)
    times.push(performance.now() - t)
  }
  const total = times.reduce((a, b) => a + b, 0)
  times.sort((a, b) => a - b)
  return { ticks, total: Math.round(total), mean: +(total / ticks).toFixed(3), p95: +times[Math.floor(ticks * 0.95)].toFixed(3) }
}

function run(sim: Sim, seconds: number) {
  const ticks = Math.round(seconds / sim.time.step)
  try {
    return verify ? checkpoints(sim, ticks) : measure(sim, ticks)
  } finally {
    sim.destroy()
  }
}

const economy = createSim(options)
if (!spawnSandbox(economy, 1)) throw new Error('Сандбокс не встал')
const eco = run(economy, 60 * 5)

const battle = createSim({ ...options, rules: { techTree: false } })
marchOpposingArmies(battle, unitsPerSide)
const fight = run(battle, 60)

const runtime = typeof (globalThis as { Bun?: unknown }).Bun === 'object' ? 'bun' : 'node'
console.log(JSON.stringify({ runtime, seed: options.generator.seed, size: options.size, unitsPerSide, economy: eco, battle: fight }))
