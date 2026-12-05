// bun tools/smoke/replicaMotion.mjs [каталог рабочего дерева]
import { createHash } from 'node:crypto'
import { resolve } from 'node:path'

async function load(pkg, entry) {
  const dir = resolve(process.argv[2] ?? '.', 'packages', pkg)
  const manifest = await Bun.file(resolve(dir, 'package.json')).json()
  return import(resolve(dir, manifest.exports['./' + entry]))
}

/** Одна запись движения при обычной отрисовке и при получении четырёх тиков за кадр. */
async function replica() {
  const { createReplica } = await load('session', 'replica')
  const { DEFAULT_CONFIG } = await load('engine', 'terrain')
  const { Position, Unit } = await load('sim', 'components')
  const frames = Array.from({ length: 1200 }, (_, at) => {
    const set = [], motion = []
    const facing = Math.atan2(Math.sin(at / 24), Math.cos(at / 24))
    for (let id = 1; id <= 400; id++) {
      if (!at) set.push([id, { Unit: { type: 'buggy' } }])
      if (!at || id % 4 === at % 4) {
        motion.push(id, id % 40 + Math.sin(at * 0.06) * 3, id % 10 + Math.cos(at * 0.06) * 3, facing, at ? 4 : 1)
      }
    }
    return { type: 'delta', tick: at + 1, set, unset: [], remove: [], motion }
  })
  const result = []
  for (const batch of [1, 4]) {
    const sim = createReplica({ type: 'welcome', player: 1, step: 0.05, options: { size: 128, generator: DEFAULT_CONFIG } }, () => {}, () => {})
    const times = []
    for (let i = 0; i < frames.length; i += batch) {
      const start = performance.now()
      for (let j = i; j < i + batch; j++) sim.receive(frames[j])
      sim.advance(batch * 0.05)
      if (i >= 160) times.push(performance.now() - start)
    }
    const hash = createHash('sha256')
    for (const [id, position, unit] of sim.world.query(Position, Unit)) {
      hash.update(JSON.stringify([id, ...[position.x, position.y, unit.facing].map(n => Math.round(n * 1e6))]))
    }
    sim.destroy()
    times.sort((a, b) => a - b)
    result.push({ batch, mean: times.reduce((a, b) => a + b) / times.length, p95: times[Math.floor(0.95 * times.length)], sha256: hash.digest('hex') })
  }
  return result
}

console.log(JSON.stringify(await replica()))
