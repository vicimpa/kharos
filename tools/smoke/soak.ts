// Полчаса локальной экономики со случайными приказами и тремя загрузками KHRS.
// Повтор при другой частоте кадров должен дать тот же снимок сущностей и тот же баланс.
import { configuredWorkers } from '@kharos/server/workers'
import { DEFAULT_CONFIG } from '@kharos/engine/terrain'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { decodeSave, encodeSave } from '@kharos/session/save'
import { TICKS_PER_SECOND, createSim } from '@kharos/sim'
import { CORE } from '@kharos/sim/base'
import { Building, Inventory, Owner, Position, Unit } from '@kharos/sim/components'
import { creditsOf } from '@kharos/sim/economy'
import { spawnSandbox } from '@kharos/sim/scenarios'

const seconds = 30 * 60
async function exercise(fps: number) {
  const hooks = { rows: configuredWorkers() }
  let sim = createSim({ generator: DEFAULT_CONFIG, size: 512 }, hooks)
  assert.ok(spawnSandbox(sim, 1))
  let seed = 177
  const next = (max: number) => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return Math.floor((seed / 2 ** 32) * max)
  }
  const troops: number[] = []
  for (const [id, unit] of sim.world.query(Unit)) if (['infantry', 'buggy', 'tank'].includes(unit.type)) troops.push(id)
  let commands = 0
  let loads = 0
  let core = 0
  for (const [id, b] of sim.world.query(Building)) if (b.type === CORE) core = id
  assert.ok(core && troops.length >= 2)
  try {
    for (let second = 0; second < seconds; second++) {
      if (second % 7 === 0) {
        const unit = troops[next(troops.length)]
        const x = next(65) - 32
        const y = next(65) - 32
        sim.send(1, next(4) ? { type: 'move', units: [unit], x, y, queue: next(2) === 0 } : { type: 'stop', units: [unit] })
        commands++
      }
      if (second % 157 === 0) {
        sim.send(1, { type: 'produce', producer: core, unit: 'builder' })
        commands++
      }
      for (let frame = 0; frame < fps; frame++) sim.advance(1 / fps)
      if ((second + 1) % 30 === 0) {
        assert.equal(sim.time.tick, (second + 1) * TICKS_PER_SECOND)
        assert.ok(Number.isFinite(creditsOf(sim, 1)) && creditsOf(sim, 1) >= 0)
        for (const [, stock] of sim.world.query(Inventory)) {
          const quantities = Object.values(stock.items)
          assert.ok(quantities.every(n => Number.isFinite(n) && n >= -1e-8))
          assert.ok(quantities.reduce((a, b) => a + b, 0) <= stock.capacity + 1e-6)
        }
        for (const [, pos] of sim.world.query(Position, Unit, Owner)) {
          assert.ok(pos.x >= sim.bounds.left && pos.x < sim.bounds.right && pos.y >= sim.bounds.top && pos.y < sim.bounds.bottom)
        }
      }
      if ((second + 1) % 600 === 0) {
        const saved = sim.save()
        const file = await encodeSave(sim.saveForFile())
        assert.deepEqual(file, await encodeSave(saved))
        const restored = await decodeSave(file)
        assert.deepEqual(restored.save.world, saved.world)
        assert.deepEqual(restored.save.explored, saved.explored)
        sim.destroy()
        sim = createSim(restored.save, hooks)
        loads++
      }
    }
    const checksum = createHash('sha256').update(JSON.stringify(sim.save().world)).digest('hex')
    return { checksum, tick: sim.time.tick, entities: sim.world.size, credits: creditsOf(sim, 1), commands, loads }
  } finally { sim.destroy() }
}
const first = await exercise(30)
const repeat = await exercise(120)
assert.deepEqual(first, repeat)
console.log(JSON.stringify(first))
