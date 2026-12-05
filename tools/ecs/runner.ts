import { createWorkers } from './parallel'
import { kernelBinary } from './compiler'
import { createWasm } from './wasm'
import { Motion, advanceRange } from './system'
import { OWNERS, emptyUnit, type Fixture } from './scenario'
import { activeStorage, columnStorage, ecsStorage, objectStorage, type Storage } from './storage'
import { createFrame, prepare } from './tick'

export const layouts = ['ecs', 'ecs-batch', 'objects-for-of', 'objects-for', 'columns', 'columns-selective', 'active-list', 'partitioned',
  'shared-inline', 'shared-message', 'shared-atomic', 'batch-inline', 'batch-atomic', 'wasm-inline', 'wasm-atomic'] as const
export type Layout = typeof layouts[number]
export const usesWorkers = (layout: Layout) => layout === 'shared-message' || layout.endsWith('-atomic')
export const usesWasm = (layout: Layout) => layout === 'wasm-inline' || layout === 'wasm-atomic'
export const phases = ['orders', 'prepare', 'compute', 'commit'] as const
export type Phase = typeof phases[number]

export async function createRunner(fixture: Fixture, layout: Layout, workerCount = 2, binary?: ArrayBuffer) {
  const { units, scenario } = fixture
  const size = units.length
  if (usesWorkers(layout) && (!Number.isSafeInteger(workerCount) || workerCount < 1 || (size > 0 && workerCount > size))) {
    throw new Error('Число воркеров должно быть положительным и помещаться в непустую таблицу')
  }
  const shared = layout === 'shared-inline' || layout === 'batch-inline' || usesWorkers(layout)
  const wasm = usesWasm(layout) ? createWasm(size, scenario, binary ?? await kernelBinary()) : undefined
  const frame = wasm?.frame ?? createFrame(size, scenario, shared)
  let storage: Storage
  let pool: Awaited<ReturnType<typeof createWorkers>> | undefined
  switch (layout) {
    case 'ecs':
    case 'ecs-batch':
      storage = ecsStorage(units, layout === 'ecs-batch')
      break
    case 'objects-for-of':
    case 'objects-for':
      storage = objectStorage(units, layout === 'objects-for')
      break
    case 'active-list':
    case 'partitioned':
      storage = activeStorage(units, layout === 'partitioned')
      break
    case 'columns':
    case 'columns-selective':
    case 'shared-inline':
    case 'batch-inline':
    case 'batch-atomic':
    case 'wasm-inline':
    case 'wasm-atomic':
    case 'shared-message':
    case 'shared-atomic': {
      const data = columnStorage(units, wasm?.columns ?? shared, layout === 'columns-selective')
      storage = data
      if (usesWorkers(layout)) {
        pool = await createWorkers(data.columns, frame, workerCount, layout === 'shared-message' ? 'message' : 'atomic',
          wasm?.shard ?? (layout === 'batch-atomic' ? 'batch' : 'scan'))
      } else if (wasm) {
        storage.advance = wasm.advance
      } else if (layout === 'batch-inline') {
        const row = new Motion()
        storage.advance = () => advanceRange(row, data.columns, frame, 0, size)
      }
      break
    }
  }
  const state = emptyUnit()
  const delivered = new Float64Array(OWNERS)
  return {
    size,
    read: storage.read,
    delivered,
    async step(tick: number) {
      const start = performance.now()
      storage.apply(fixture.orders[tick])
      const ordered = performance.now()
      prepare(frame, size, storage.read, state)
      const prepared = performance.now()
      const active = pool ? await pool.advance() : storage.advance(frame)
      const computed = performance.now()
      const arrivals = frame.arrivals
      if (arrivals) for (let id = 0; id < size; id++) delivered[id % OWNERS] += arrivals[id]
      const finished = performance.now()
      return {
        active, total: finished - start,
        orders: ordered - start, prepare: prepared - ordered, compute: computed - prepared, commit: finished - computed,
      }
    },
    async close() { await pool?.close() },
  }
}
