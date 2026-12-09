import type { Time } from '../loop'
import { FAILED, rowKernel, type RowJob, type RowTask } from './task'

export interface RowWorker {
  /** Если модуль ещё загружается, координатор выполняет проход сам. */
  readonly ready?: boolean
  postMessage(job: RowJob): void
  terminate(): void
}

export interface WorkerPoolOptions {
  count: number
  spawn(): RowWorker
  minRows?: number
  timeoutMs?: number
  onError?(error: unknown): void
}

/** Объектный и упакованный проходы позволяют измерять отдельно цену переноса снимка. */
export type RowExecution = 'objects' | 'packed' | WorkerPoolOptions

interface Slot {
  worker?: RowWorker
  status: Int32Array
  input: Float64Array
  output: Float64Array
}

function reserve(data: Float64Array, size: number, shared: boolean) {
  if (data.length >= size) return data
  const capacity = Math.max(size, data.length * 2)
  return shared ? new Float64Array(new SharedArrayBuffer(capacity * Float64Array.BYTES_PER_ELEMENT)) : new Float64Array(capacity)
}

/** Один срок ожидания на весь проход, в том числе при ложном пробуждении. */
function waitFor(job: RowJob, deadline: number) {
  const { status, epoch } = job
  for (;;) {
    const value = Atomics.load(status, 0)
    if (value === epoch) return
    if (value === FAILED) throw new Error('Ошибка вычисления ' + job.name)
    const remaining = deadline - Date.now()
    if (remaining <= 0 || Atomics.wait(status, 0, value, remaining) === 'timed-out') {
      throw new Error('Нет подтверждения ' + job.name + ' на тике ' + job.tick)
    }
  }
}

/** Синхронная граница фазы. Ожидание доступно серверу и локальному хосту в воркере. */
export class RowPlan {
  private readonly slots: Slot[] = []
  private epoch = 0
  private active = false
  private disabled = false
  private readonly pool?: WorkerPoolOptions

  constructor(private readonly mode: RowExecution) {
    if (typeof mode !== 'object') return
    if (!Number.isSafeInteger(mode.count) || mode.count < 1 || mode.count > 64 ||
        !Number.isSafeInteger(mode.minRows ?? 1) || (mode.minRows ?? 1) < 1 ||
        !Number.isFinite(mode.timeoutMs ?? 1000) || (mode.timeoutMs ?? 1000) <= 0) {
      throw new Error('Некорректные параметры пула')
    }
    this.pool = mode
    this.disabled = typeof SharedArrayBuffer === 'undefined'
  }

  /** Дешёвые проходы могут оставить расчёт прямо в обходе мира. */
  accepts(count: number) {
    return !this.disabled && count >= (this.pool?.minRows ?? 1)
  }

  private slot(index: number, inputs: number, outputs: number) {
    const shared = !!this.pool
    const slot = this.slots[index] ??= {
      status: shared ? new Int32Array(new SharedArrayBuffer(4)) : new Int32Array(1),
      input: new Float64Array(0), output: new Float64Array(0),
      worker: this.pool?.spawn(),
    }
    slot.input = reserve(slot.input, inputs, shared)
    slot.output = reserve(slot.output, outputs, shared)
    return slot
  }

  /** Координатор получает целую фазу ровно один раз, включая повтор после ошибки вычисления. */
  run<I extends Record<string, number>, O extends Record<string, number>>(
    task: RowTask<I, O>, time: Pick<Time, 'tick' | 'step'>, rows: readonly I[], once: (results: readonly O[]) => void,
  ) {
    if (this.active) throw new Error('Вложенный запуск плана')
    this.active = true
    try {
      once(this.compute(task, time, rows))
    } finally {
      this.active = false
    }
  }

  private compute<I extends Record<string, number>, O extends Record<string, number>>(
    task: RowTask<I, O>, time: Pick<Time, 'tick' | 'step'>, rows: readonly I[],
  ): O[] {
    const local = () => rows.map(row => task.tick(row, time.step, time.tick))
    if (this.mode === 'objects' || !this.accepts(rows.length)) return local()
    const kernel = rowKernel(task)
    const jobs: RowJob[] = []
    let ready = true
    try {
      if (this.epoch === 0x7fffffff) this.release()
      const epoch = ++this.epoch
      const count = Math.min(this.pool?.count ?? 1, rows.length)
      for (let i = 0; i < count; i++) {
        const start = Math.floor(rows.length * i / count)
        const size = Math.floor(rows.length * (i + 1) / count) - start
        const inputs = size * kernel.input.width
        const outputs = size * kernel.output.width
        const slot = this.slot(i, inputs, outputs)
        if (slot.worker?.ready === false) ready = false
        const input = slot.input.subarray(0, inputs)
        if (ready) for (let j = 0; j < size; j++) kernel.input.put(input, j, rows[start + j])
        jobs.push({
          name: task.name, dt: time.step, tick: time.tick, epoch, count: size, status: slot.status,
          input, output: slot.output.subarray(0, outputs),
        })
      }
      if (ready) {
        if (this.pool) this.dispatch(jobs, this.pool)
        else kernel.batch(jobs[0])
      }
    } catch (error) {
      if (!this.pool) throw error
      this.close()
      this.pool.onError?.(error)
      ready = false
    }
    if (!ready) return local()
    const results: O[] = []
    for (const job of jobs) for (let i = 0; i < job.count; i++) results.push(kernel.output.get(job.output, i))
    return results
  }

  private dispatch(jobs: RowJob[], pool: WorkerPoolOptions) {
    const deadline = Date.now() + (pool.timeoutMs ?? 1000)
    for (const [i, job] of jobs.entries()) {
      Atomics.store(job.status, 0, -job.epoch)
      this.slots[i].worker!.postMessage(job)
    }
    for (const job of jobs) waitFor(job, deadline)
  }

  private release() {
    for (const slot of this.slots) slot.worker?.terminate()
    this.slots.length = 0
    this.epoch = 0
  }

  close() {
    this.disabled = true
    this.release()
  }
}
