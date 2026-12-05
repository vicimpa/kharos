/// <reference lib="es2024.sharedmemory" />

import { Worker } from 'node:worker_threads'
import type { Columns } from './columns'
import type { TickFrame } from './tick'
import type { WasmShard } from './wasm'

export const EPOCH = 0
export const DONE = 1
export const COUNTS = 2
const TIMEOUT = 10_000

export type Barrier = 'message' | 'atomic'

export interface Shard {
  backend: 'scan' | 'batch' | WasmShard
  barrier: Barrier
  columns: Columns
  frame: TickFrame
  from: number
  to: number
  index: number
  control: Int32Array<SharedArrayBuffer>
}

export async function createWorkers(columns: Columns, frame: TickFrame, count: number, barrier: Barrier,
  backend: 'scan' | 'batch' | (() => WasmShard) = 'scan') {
  const control = new Int32Array(new SharedArrayBuffer(4 * (COUNTS + count)))
  const workers: Worker[] = []
  let failure: Error | undefined
  let closing = false
  let active = false
  let reply: ((count: number) => void) | undefined
  let rejectTick: ((error: Error) => void) | undefined

  const fail = (error: Error) => {
    if (failure) return
    failure = error
    rejectTick?.(error)
    Atomics.store(control, DONE, -1)
    Atomics.notify(control, DONE)
  }
  const close = async () => {
    closing = true
    if (active) fail(new Error('Воркеры остановлены во время тика'))
    Atomics.store(control, EPOCH, -1)
    Atomics.notify(control, EPOCH, count)
    await Promise.all(workers.map(worker => worker.terminate()))
  }

  try {
    const ready = Array.from({ length: count }, async (_, index) => {
      const size = columns.x.length
      const shard: Shard = {
        backend: typeof backend === 'function' ? backend() : backend,
        barrier, columns, frame, from: Math.floor(size * index / count), to: Math.floor(size * (index + 1) / count), index, control,
      }
      const worker = new Worker(new URL('./worker.ts', import.meta.url), { workerData: shard })
      workers.push(worker)
      return new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`Воркер ${index} не запустился`)), TIMEOUT)
        worker.on('message', (message: 'ready' | 'done') => {
          if (message === 'ready') {
            clearTimeout(timer)
            resolve()
          } else reply?.(Atomics.load(control, COUNTS + index))
        })
        worker.on('error', (error: Error) => {
          clearTimeout(timer)
          reject(error)
          fail(error)
        })
        worker.on('exit', code => {
          clearTimeout(timer)
          if (closing) return
          const error = new Error(`Воркер ${index} завершился с кодом ${code}`)
          reject(error)
          fail(error)
        })
      })
    })
    await Promise.all(ready)
    if (failure) throw failure
  } catch (error) {
    await close()
    throw error
  }

  const messages = () => new Promise<number>((resolve, reject) => {
    let pending = count
    let total = 0
    reply = value => {
      total += value
      if (--pending === 0) resolve(total)
    }
    rejectTick = reject
    const epoch = Atomics.add(control, EPOCH, 1) + 1
    for (const worker of workers) worker.postMessage(epoch)
  })

  const atomic = async () => {
    Atomics.store(control, DONE, 0)
    Atomics.add(control, EPOCH, 1)
    Atomics.notify(control, EPOCH, count)
    const limit = performance.now() + TIMEOUT
    for (let done = Atomics.load(control, DONE); done !== count; done = Atomics.load(control, DONE)) {
      if (failure) throw failure
      if (done > count) throw new Error('Воркеры подтвердили один тик повторно')
      const remaining = limit - performance.now()
      if (remaining <= 0) throw new Error('Воркеры не подтвердили завершение тика')
      const wait = Atomics.waitAsync(control, DONE, done, remaining)
      if (wait.async) await wait.value
    }
    let total = 0
    for (let index = 0; index < count; index++) total += Atomics.load(control, COUNTS + index)
    return total
  }

  return {
    async advance() {
      if (failure) throw failure
      if (closing || active) throw new Error('Воркеры уже выполняют тик или остановлены')
      active = true
      const timer = barrier === 'message' ? setTimeout(() => fail(new Error('Воркеры не подтвердили завершение тика')), TIMEOUT) : undefined
      try {
        return await (barrier === 'atomic' ? atomic() : messages())
      } catch (error) {
        fail(error instanceof Error ? error : new Error(String(error)))
        throw error
      } finally {
        clearTimeout(timer)
        reply = rejectTick = undefined
        active = false
      }
    },
    close,
  }
}
