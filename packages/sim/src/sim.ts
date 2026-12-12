import { Loop, RowPlan, World, type System } from '@kharos/engine/ecs'
import { areaOf, createLand, loadLand } from '@kharos/engine/terrain'
import { createOccupancy } from './base/buildings'
import { watchFlights } from './logistics/passengers'
import { createInbox } from './orders/inbox'
import { DEFAULT_RULES, type Rules } from './rules'
import { restoreWorld, snapshotter, type SimSave } from './snapshot'
import { boundsOf, copyOptions, TICKS_PER_SECOND, type Sim, type SimOptions } from './state'
import { tickSystems, type SimHooks } from './tick'
import { createDeposits } from './terrain/deposits'
import { createPaving } from './terrain/paved'
import { createTraces } from './terrain/traces'
import { createBuildMemory } from './vision/buildMemory'
import { createVision } from './vision/field'
import { createLandMemory } from './vision/landMemory'
import { createPaveMemory } from './vision/paveMemory'

/** Создаёт симуляцию: новую или, если передано сохранение, продолжает его. */
export function createSim(source: SimOptions | SimSave, hooks: SimHooks = {}): Sim {
  const rules: Rules = { ...DEFAULT_RULES, ...source.rules }
  const options = copyOptions(source, rules)
  const bounds = boundsOf(options.size, options.height)

  const world = new World()
  watchFlights(world)
  const inbox = createInbox()
  const plan = hooks.rows && new RowPlan(hooks.rows)
  const snapshots = snapshotter()
  // Часы цикла нужны при создании мира. Системы подключаем, когда доступны все его службы.
  const update: System[] = []
  const loop = new Loop({ world, tickRate: TICKS_PER_SECOND, tick: 'tick' in source ? source.tick : 0, update })
  const paveMemory = createPaveMemory('paveMemory' in source ? source.paveMemory : undefined)
  const sim: Sim = {
    options,
    bounds,
    world,
    land: 'land' in source ? loadLand(options.generator, source.land) : createLand(options.generator, areaOf(bounds)),
    landMemory: createLandMemory('landMemory' in source ? source.landMemory : undefined),
    deposits: createDeposits('deposits' in source ? source.deposits : undefined),
    occupancy: createOccupancy(world),
    paving: createPaving(world, paveMemory.forVision),
    paveMemory,
    buildMemory: createBuildMemory('buildMemory' in source ? source.buildMemory : undefined),
    vision: createVision(world, bounds, () => loop.time.tick, options.fog !== false),
    traces: createTraces(world, () => loop.time.tick, loop.time.step, hooks.tracePhase),
    rules,
    online: null,
    time: loop.time,
    send: inbox.send,
    discardCommands: inbox.discard,
    advance(seconds) {
      sim.events.length = 0
      return loop.advance(seconds)
    },
    events: [],
    save: () => snapshots.save(sim),
    saveForFile: () => snapshots.saveForFile(sim),
    destroy() {
      plan?.close()
      sim.occupancy.destroy()
      sim.paving.destroy()
      world.clear()
    },
  }

  update.push(...tickSystems(sim, () => inbox.flush(sim), hooks, plan))
  if ('world' in source) restoreWorld(sim, source)
  return sim
}
