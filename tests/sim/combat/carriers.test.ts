import { expect, test } from 'bun:test'
import { DEFAULT_CONFIG } from '@kharos/engine/terrain'
import { serverWorkers } from '@kharos/server/workers'
import { createSim, type Sim, type SimHooks } from '@kharos/sim'
import { placeBuilding } from '@kharos/sim/base'
import { turretsOf } from '@kharos/sim/combat'
import { Position, Turret, Unit } from '@kharos/sim/components'
import { spawnUnit } from '@kharos/sim/units'

function start(hooks: SimHooks) {
  const sim = createSim({ generator: { ...DEFAULT_CONFIG, blank: true }, size: 96 }, hooks)
  const base = placeBuilding(sim.world, 'command', -13, -9, 1)
  const convoy = Array.from({ length: 5 }, (_, i) => spawnUnit(sim, 'carrier', 1, i * 4, 0))
  const turret = turretsOf(sim, convoy[0])[0]
  sim.world.get(turret, Turret)!.angle = 0.83
  sim.world.get(convoy[0], Unit)!.facing = -1.27
  sim.send(1, { type: 'move', units: convoy, x: -12, y: 7 })
  return { sim, base, convoy, turret }
}

function trace(hooks: SimHooks) {
  const { sim, base, convoy, turret } = start(hooks)
  const removed: number[] = []
  const frames = []
  const watch = (world: Sim['world']) => {
    world.observe([Turret], id => () => { removed.push(id) })
  }
  let game = sim
  watch(game.world)
  try {
    for (let tick = 0; tick < 24; tick++) {
      if (tick === 4) game.world.destroy(base)
      if (tick === 7) game.world.destroy(convoy[3])
      if (tick === 9) {
        const save = game.save()
        game.destroy()
        game = createSim(save, hooks)
        watch(game.world)
      }
      if (tick === 12) for (let i = 0; i < 10; i++) spawnUnit(game, 'carrier', 2, i - 5, 6)
      const before = { ...game.world.get(turret, Position)! }
      const angle = game.world.get(turret, Turret)!.angle
      game.advance(game.time.step)
      expect(game.world.get(turret, Turret)).toMatchObject({ prevX: before.x, prevY: before.y, prevAngle: angle })
      frames.push(Bun.hash(JSON.stringify([game.save(), game.events, removed])))
    }
    return frames
  } finally {
    game.destroy()
  }
}

test('по каждому тику совпадают снимки, события и порядок удаления после движения и загрузки', () => {
  const reference = trace({})
  expect(trace({ rows: 'objects' })).toEqual(reference)
  expect(trace({ rows: 'packed' })).toEqual(reference)
  for (const count of [1, 2, 4, 8, 12]) {
    const workers = serverWorkers(count)
    let jobs = 0
    const errors: unknown[] = []
    const frames = trace({ rows: {
      ...workers, minRows: 1, onError: error => errors.push(error),
      spawn() {
        const worker = workers.spawn()
        return {
          postMessage(job) { jobs++; worker.postMessage(job) },
          terminate() { worker.terminate() },
        }
      },
    } })
    expect(errors).toEqual([])
    expect(jobs).toBe(24 * count)
    expect(frames).toEqual(reference)
  }
}, 30000)

test('после остановки настоящего воркера хост завершает тик без частичных координат', () => {
  const workers = serverWorkers(2)
  const errors: unknown[] = []
  let launched = 0
  let stopped = 0
  const frames = trace({ rows: {
    ...workers, timeoutMs: 200, onError: error => errors.push(error),
    spawn() {
      const first = launched++ === 0
      const worker = workers.spawn()
      return {
        postMessage(job) {
          if (first && job.tick === 2) worker.terminate()
          else worker.postMessage(job)
        },
        terminate() {
          worker.terminate()
          stopped++
        },
      }
    },
  } })
  expect(errors).toHaveLength(1)
  expect(String(errors[0])).toContain('тике 2')
  expect(launched).toBe(4)
  expect(stopped).toBe(launched)
  expect(frames).toEqual(trace({}))
})
