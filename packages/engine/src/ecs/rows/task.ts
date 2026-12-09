/** Схема числового снимка. Поля хранятся как f64, состав и порядок заданы при создании задачи. */
type Values = Record<string, number>

/** Независимые строки. Вычислитель не получает мир, ссылки на его компоненты или память соседнего диапазона. */
export interface RowTask<I extends Values, O extends Values> {
  readonly name: string
  readonly input: I
  readonly output: O
  tick(row: Readonly<I>, dt: number, tick: number): O
}

export interface RowJob {
  readonly name: string
  readonly tick: number
  readonly dt: number
  readonly count: number
  readonly epoch: number
  readonly status: Int32Array
  readonly input: Float64Array
  readonly output: Float64Array
}

/** Память снимка отделена от хранилищ ECS. Объект строки всегда принадлежит получателю. */
export class Layout<T extends Values> {
  private readonly keys: string[]
  readonly width: number

  constructor(private readonly defaults: T) {
    this.keys = Object.keys(defaults)
    this.width = this.keys.length
  }

  put(data: Float64Array, index: number, row: T) {
    let offset = index * this.width
    for (const key of this.keys) data[offset++] = row[key]
  }

  get(data: Float64Array, index: number): T {
    const row = { ...this.defaults }
    let offset = index * this.width
    const values: Values = row
    for (const key of this.keys) values[key] = data[offset++]
    return row
  }
}

/** На проводе только рабочая копия одной задачи. Перечень задач задаёт модуль воркера. */
export function rowKernel<I extends Values, O extends Values>(task: RowTask<I, O>) {
  const input = new Layout(task.input)
  const output = new Layout(task.output)

  function batch(job: RowJob) {
    const { count, tick, dt } = job
    if (task.name !== job.name || job.input.length !== count * input.width || job.output.length !== count * output.width) {
      throw new Error('Задание не соответствует схеме ' + task.name)
    }
    for (let i = 0; i < count; i++) {
      output.put(job.output, i, task.tick(input.get(job.input, i), dt, tick))
    }
  }

  function receive(job: RowJob) {
    const { status, epoch } = job
    // Отрицательная эпоха — работа выдана, ноль — взята, положительная — завершена.
    if (Atomics.compareExchange(status, 0, -epoch, 0) !== -epoch) return
    try {
      batch(job)
      Atomics.store(status, 0, epoch)
    } catch {
      Atomics.store(status, 0, FAILED)
    }
    Atomics.notify(status, 0)
  }

  return { input, output, batch, receive }
}

export const FAILED = -2147483648
