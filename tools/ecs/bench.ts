import { availableParallelism, cpus } from 'node:os'
import { scenarios } from './scenario'
import { layouts, phases, usesWorkers } from './runner'
import { isolatedTrial } from './trial'

type Sample = Awaited<ReturnType<typeof isolatedTrial>>['samples'][number]

const help = `bun tools/ecs/bench.ts [параметры]
  --entities=9200,50000       Число сущностей. Ноль измеряет пустой тик и барьер.
  --scenarios=march,battle,logistics
  --layouts=${layouts.join(',')}
  --workers=1,2,4,8           Число воркеров для вариантов с пулом
  --warmup=40 --ticks=100 --trials=3 --seed=117
  --json                     Полные метрики и SHA-256 в JSON
  --help`

function options(args: string[]) {
  const defaults = {
    entities: '9200,50000', scenarios: scenarios.join(','), layouts: layouts.join(','), workers: '1,2,4,8',
    warmup: '40', ticks: '100', trials: '3', seed: '117',
  }
  let json = false
  const used = new Set<string>()
  for (const arg of args) {
    if (arg === '--json') {
      json = true
      continue
    }
    const [key, value] = arg.slice(2).split('=')
    if (!arg.startsWith('--') || arg.split('=').length !== 2 || !Object.hasOwn(defaults, key) || !value || used.has(key)) {
      throw new Error(`Неизвестный или повторный аргумент ${arg}\n${help}`)
    }
    used.add(key)
    defaults[key as keyof typeof defaults] = value
  }
  const integer = (key: keyof typeof defaults, min: number, value = defaults[key]) => {
    const number = Number(value)
    if (!/^\d+$/.test(value) || !Number.isSafeInteger(number) || number < min) throw new Error(`--${key} ожидает целое число от ${min}`)
    return number
  }
  function list<T extends string | number>(key: keyof typeof defaults, read: (value: string) => T) {
    return [...new Set(defaults[key].split(',').map(read))]
  }
  function named<T extends string>(key: keyof typeof defaults, values: readonly T[]) {
    return list(key, value => {
      const found = values.find(item => item === value)
      if (!found) throw new Error(`Неизвестное значение --${key}=${value}`)
      return found
    })
  }
  const entities = list('entities', value => integer('entities', 0, value))
  const selected = named('layouts', layouts)
  const workers = list('workers', value => integer('workers', 1, value))
  if (selected.some(usesWorkers) &&
      entities.some(size => size > 0 && Math.max(...workers) > size)) {
    throw new Error('В воркерных вариантах число воркеров должно быть не больше числа сущностей')
  }
  return {
    entities, layouts: selected, workers, scenarios: named('scenarios', scenarios),
    warmup: integer('warmup', 0), ticks: integer('ticks', 1), trials: integer('trials', 1), seed: integer('seed', 0), json,
  }
}

const round = (value: number) => +value.toFixed(4)
function summary(values: readonly number[]) {
  const sorted = [...values].sort((a, b) => a - b)
  const at = (fraction: number) => round(sorted[Math.ceil(sorted.length * fraction) - 1])
  return { mean: round(values.reduce((sum, value) => sum + value, 0) / sorted.length), p50: at(0.5), p95: at(0.95), p99: at(0.99), max: round(sorted.at(-1)!) }
}

async function measure(config: ReturnType<typeof options>) {
  const variants = config.layouts.flatMap(layout => (usesWorkers(layout) ? config.workers : [0])
    .map(workers => ({ layout, workers })))
  const results = []
  for (const scenario of config.scenarios) for (const entities of config.entities) {
    if (!config.json || process.stderr.isTTY) console.error(`${scenario} / ${entities} сущностей / ${variants.length} вариантов × ${config.trials} повтора`)
    const samples = variants.map(() => ({ ticks: [] as Sample[], starts: [] as number[], trialP95: [] as number[] }))
    let expected: string | undefined
    for (let trial = 0; trial < config.trials; trial++) for (let offset = 0; offset < variants.length; offset++) {
      const index = (trial + offset) % variants.length
      const { layout, workers } = variants[index]
      const { ticks, starts, trialP95 } = samples[index]
      const { warmup, ticks: length, seed } = config
      const { init, samples: trialTicks, hash } = await isolatedTrial({ scenario, entities, layout, workers, warmup, ticks: length, seed })
      expected ??= hash
      if (hash !== expected) throw new Error(`${scenario}/${entities}/${layout}/${workers}, прогон ${trial + 1}: ${hash} != ${expected}`)
      starts.push(init)
      trialP95.push(summary(trialTicks.map(tick => tick.total)).p95)
      for (const tick of trialTicks) ticks.push(tick)
    }
    for (const [index, { layout, workers }] of variants.entries()) {
      const { ticks, starts, trialP95 } = samples[index]
      const phaseP95 = Object.fromEntries(phases.map(phase => [phase, summary(ticks.map(tick => tick[phase])).p95]))
      results.push({
        scenario, entities, layout, workers, hash: expected!, total: summary(ticks.map(tick => tick.total)), trialP95,
        phaseP95, init: summary(starts), activeMean: round(ticks.reduce((sum, tick) => sum + tick.active, 0) / ticks.length),
        over50ms: ticks.filter(tick => tick.total > 50).length, ticks: ticks.length,
      })
    }
  }
  return results
}

if (import.meta.main) {
  const args = process.argv.slice(2)
  if (args.includes('--help')) console.log(help)
  else {
    const config = options(args)
    const rows = await measure(config)
    const runtime = { bun: Bun.version, platform: process.platform, arch: process.arch, cpu: cpus()[0]?.model, parallelism: availableParallelism() }
    if (config.json) console.log(JSON.stringify({ runtime, config, rows }, null, 2))
    else {
      console.log(`${runtime.cpu}, ${runtime.platform} ${runtime.arch}, Bun ${runtime.bun}`)
      console.table(rows.map(({ scenario, entities, layout, workers, total, phaseP95, over50ms }) => ({
        scenario, entities, layout, workers, ...total, ...phaseP95, over50ms,
      })))
      console.log(`SHA-256 совпал для всех вариантов каждой сцены и размера. ${config.trials} × ${config.ticks} замеренных тиков на вариант.`)
    }
  }
}
