import { describe } from './tickProfile'

interface TimedTick {
  tick: number
  hostMs: number
  simMs: number
  moveOrders: number
  overBudget: boolean
  /** Пауза между предыдущим и этим тиком. Даже нулевая пауза передаёт управление. */
  yieldMs?: number
}

type Sample = TimedTick & { frames: number }

function summarize(rows: Sample[]) {
  const pauses = rows.flatMap(row => row.yieldMs === undefined ? [] : [row.yieldMs])
  return {
    ticks: rows.length,
    overBudget: rows.filter(row => row.overBudget).length,
    frames: rows.reduce((sum, row) => sum + row.frames, 0),
    withFrames: rows.filter(row => row.frames > 0).length,
    host: describe(rows.map(row => row.hostMs)),
    simulation: describe(rows.map(row => row.simMs)),
    otherHostWork: describe(rows.map(row => row.hostMs - row.simMs)),
    yield: pauses.length ? describe(pauses) : undefined,
  }
}

/** На стенде хост и клиенты WebSocket делят цикл событий. Для контроля повторяем паузы без сокетов. */
export function tickPauses(args: readonly string[]) {
  const option = (name: string) => {
    const flags = args.filter(arg => arg === name || arg.startsWith(name + '='))
    if (!flags.length) return
    const value = flags[0].slice(name.length + 1)
    if (flags.length !== 1 || !/^\d+$/.test(value) || !Number.isSafeInteger(Number(value))) {
      throw new Error(`Укажите ${name}=N один раз, где N — целое неотрицательное число`)
    }
    return Number(value)
  }
  const period = option('--yield-every')
  const shift = option('--yield-offset')
  if (args.includes('--realtime')) {
    if (period !== undefined || shift !== undefined) throw new Error('В режиме --realtime паузы задаёт таймер сервера')
    return
  }
  const every = period ?? (args.includes('--ws') ? 4 : undefined)
  if (every === undefined) {
    if (shift !== undefined) throw new Error('Без --ws для смещения нужен период --yield-every=N')
    return
  }
  const offset = shift ?? 0
  if (every < 1 || offset >= every) throw new Error('Требуется 0 ≤ --yield-offset < --yield-every')

  const samples: Sample[] = []
  let frames = 0
  return {
    due: (completed: number) => completed % every === offset,
    received() { frames++ },
    sample(tick: TimedTick) {
      samples.push({ ...tick, frames })
      frames = 0
    },
    summary() {
      // Первый тик включает запуск баз. На волнах приказов стенд дополнительно ждёт приёма команд.
      const regular = samples.slice(1).filter(row => !row.moveOrders)
      return {
        every, offset,
        afterYield: summarize(regular.filter(row => row.yieldMs !== undefined)),
        between: summarize(regular.filter(row => row.yieldMs === undefined)),
        orders: summarize(samples.filter(row => row.moveOrders)),
        overruns: samples.filter(row => row.overBudget),
        tailFrames: frames,
      }
    },
  }
}
