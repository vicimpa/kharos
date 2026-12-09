/** Сравниваем целую фазу с подготовкой и применением на одних и тех же креплениях. */
import assert from 'node:assert/strict'
import { DEFAULT_CONFIG } from '@kharos/engine/terrain'
import { serverWorkers } from '@kharos/server/workers'
import { createSim, type SimHooks } from '@kharos/sim'
import { Position, Turret, Unit } from '@kharos/sim/components'
import { spawnUnit } from '@kharos/sim/units'

const count = Number(process.argv[2] ?? 1500)
const ticks = Number(process.argv[3] ?? 360)
const warmup = 50
if (![count, ticks].every(v => Number.isSafeInteger(v) && v > 0)) throw new Error('Укажите число носителей и тиков')
const modes = ['direct', 'objects', 'packed', 1, 2, 4, 8, 12] as const
const hashes = new Map<number, string>()
for (const mode of modes) {
  let failure: unknown
  const rows: SimHooks['rows'] = typeof mode === 'number' ? { ...serverWorkers(mode), onError(error) { failure = error } } :
    mode === 'direct' ? undefined : mode
  const sim = createSim({ generator: { ...DEFAULT_CONFIG, blank: true }, size: 1024 }, {
    rows, systems: list => list.filter(([name]) => name === 'followCarriers'),
  })
  try {
    const units = Array.from({ length: count }, (_, i) => {
      const entity = spawnUnit(sim, 'carrier', 1, (i % 100) * 4 - 200, Math.floor(i / 100) * 4 - 200)
      return { unit: sim.world.get(entity, Unit)!, position: sim.world.get(entity, Position)! }
    })
    const times: number[] = []
    for (let tick = 0; tick < ticks + warmup; tick++) {
      for (let i = 0; i < units.length; i++) {
        const { unit, position } = units[i]
        unit.facing = (tick + i) * 0.015
        position.x += 0.03
      }
      const start = performance.now()
      sim.advance(sim.time.step)
      const ms = performance.now() - start
      if (failure) throw failure
      if (tick >= warmup) times.push(ms)
      if (tick === warmup || tick === ticks + warmup - 1) {
        const hash = Bun.CryptoHasher.hash('sha256', JSON.stringify(sim.save().world), 'hex')
        if (mode === 'direct') hashes.set(tick, hash)
        else assert.equal(hash, hashes.get(tick))
      }
    }
    times.sort((a, b) => a - b)
    const at = (p: number) => +times[Math.floor((times.length - 1) * p)].toFixed(4)
    console.log(JSON.stringify({ mode, mounts: sim.world.count(Turret), ticks, p50: at(0.5), p95: at(0.95), p99: at(0.99) }))
  } finally { sim.destroy() }
}
