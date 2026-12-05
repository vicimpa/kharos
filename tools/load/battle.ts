/**
 * Нагрузка: две армии по N юнитов сходятся в бою. Печатает время тика с приказом и обычного тика.
 * bun run stress [N] [расстояние]
 */
import { DEFAULT_CONFIG } from '@kharos/engine/terrain'
import { createSim } from '@kharos/sim'
import { Owner, Path, Position, Unit } from '@kharos/sim/components'
import { marchOpposingArmies } from './opposingArmies'

const n = Number(process.argv[2] ?? 500)
/** Расстояние между армиями в тайлах. */
const gap = Number(process.argv[3] ?? 120)
const sim = createSim({ generator: DEFAULT_CONFIG, size: 1024, rules: { techTree: false } })
marchOpposingArmies(sim, n, gap)

const t0 = performance.now()
sim.advance(sim.time.step)
const firstTick = performance.now() - t0
const ticks = 400
const start = performance.now()
let worst = 0
const times: number[] = []
/** Первый замер, в котором никто уже не едет напрямую к цели. */
let directEnd: number | undefined
for (let i = 0; i < ticks; i++) {
  const t = performance.now()
  sim.advance(sim.time.step)
  const d = performance.now() - t
  times.push(d)
  if (directEnd === undefined) {
    let pending = 0
    for (const [, path] of sim.world.query(Path)) if (path.direct) pending++
    if (!pending) directEnd = sim.time.tick
  }
  worst = Math.max(worst, d)
}
const total = performance.now() - start
let alive = 0
for (const _ of sim.world.query(Unit, Owner, Position)) alive++
times.sort((a, b) => a - b)
const direct = directEnd === undefined ? `дольше ${ticks} тиков` : `до тика ${directEnd}`
console.log(`первый тик (приказ)=${firstTick.toFixed(0)}мс p50=${times[times.length >> 1].toFixed(1)} p95=${times[Math.floor(times.length * 0.95)].toFixed(1)} движение напрямую — ${direct}`)
console.log(`N=${n}×2 тиков=${ticks} средний=${(total / ticks).toFixed(2)}мс худший=${worst.toFixed(1)}мс живых=${alive}`)
