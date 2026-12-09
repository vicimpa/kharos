import { expect, test } from 'bun:test'
import { RowPlan, rowKernel, type RowJob, type RowTask } from '@kharos/engine/ecs'

const step: RowTask<{ x: number }, { x: number }> = {
  name: 'step', input: { x: 0 }, output: { x: 0 },
  tick: ({ x }, dt, tick) => ({ x: x + dt * tick }),
}
const time = { tick: 3, step: 0.125 }
const rows = [{ x: 1 }, { x: -0.5 }, { x: 100 }, { x: 0 }, { x: 7 }]
const expected = rows.map(row => step.tick(row, time.step, time.tick).x)

function run(plan: RowPlan) {
  const values: number[] = []
  plan.run(step, time, rows, results => {
    expect(values).toHaveLength(0)
    for (const row of results) values.push(row.x)
  })
  return values
}

test('неравные диапазоны не делят буферы, старое задание не подтверждает новый проход', () => {
  const { receive } = rowKernel(step)
  const previous: RowJob[] = []
  const errors: unknown[] = []
  let created = 0
  let closed = 0
  const plan = new RowPlan({
    count: 2, onError: error => errors.push(error),
    spawn() {
      const slot = created++
      return {
        postMessage(job) {
          if (previous[slot]) receive(previous[slot])
          previous[slot] = job
          receive(job)
        },
        terminate() { closed++ },
      }
    },
  })
  try {
    expect(run(plan)).toEqual(expected)
    expect(previous.map(job => job.count)).toEqual([2, 3])
    expect(previous[0].output.buffer).not.toBe(previous[1].output.buffer)
    expect(previous[0].input.buffer).not.toBe(previous[1].input.buffer)
    let result = 0
    plan.run(step, { ...time, tick: 5 }, [{ x: 9 }], results => { result = results[0].x })
    expect(result).toBe(9.625)
    expect(run(plan)).toEqual(expected)
    expect(errors).toEqual([])
    expect(created).toBe(2)
  } finally {
    plan.close()
    plan.close()
  }
  expect(closed).toBe(2)
})

for (const failure of ['timeout', 'post', 'start', 'kernel'] as const) {
  test('сбой ' + failure + ' отменяет всю порцию, поздняя запись не меняет мир', () => {
    const { receive } = rowKernel(step)
    const errors: unknown[] = []
    let created = 0
    let closed = 0
    let late: RowJob | undefined
    const plan = new RowPlan({
      count: 2, timeoutMs: 5, onError: error => errors.push(error),
      spawn() {
        const first = created++ === 0
        if (!first && failure === 'start') throw new Error('Воркер не запустился')
        return {
          postMessage(job) {
            if (first) {
              receive(job)
              job.output.fill(999)
            } else if (failure === 'post') throw new Error('Воркер остановлен')
            else if (failure === 'kernel') receive({ ...job, name: 'unknown' })
            else late = job
          },
          terminate() { closed++ },
        }
      },
    })
    const values = run(plan)
    if (late) receive(late)
    expect(values).toEqual(expected)
    expect(errors).toHaveLength(1)
    expect(closed).toBe(failure === 'start' ? 1 : 2)
    expect(run(plan)).toEqual(expected)
    expect(created).toBe(2)
  })
}

test('малый проход выполняется на месте, ошибка записи не повторяет уже применённые строки', () => {
  const plan = new RowPlan({ count: 1, minRows: 6, spawn() { throw new Error('Лишний запуск') } })
  let applied = 0
  expect(() => plan.run(step, time, rows, () => {
    applied++
    run(plan)
  })).toThrow('Вложенный запуск')
  expect(applied).toBe(1)
  expect(plan.accepts(6)).toBe(true)
  expect(run(plan)).toEqual(expected)
})

test('до готовности всех участников проход остаётся локальным, затем тот же пул обрабатывает следующие тики', () => {
  const { receive } = rowKernel(step)
  let ready = false
  let created = 0
  let jobs = 0
  const plan = new RowPlan({
    count: 2,
    spawn() {
      const first = created++ === 0
      return {
        get ready() { return first || ready },
        postMessage(job) { jobs++; receive(job) },
        terminate() {},
      }
    },
  })
  expect(run(plan)).toEqual(expected)
  expect(jobs).toBe(0)
  ready = true
  expect(run(plan)).toEqual(expected)
  expect(jobs).toBe(2)
  expect(created).toBe(2)
  plan.close()
})
