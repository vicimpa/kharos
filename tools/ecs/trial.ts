import { createRunner, usesWasm, type Layout } from './runner'
import { kernelBinary } from './compiler'
import { createFixture, stateHash, type Scenario } from './scenario'

export interface TrialOptions {
  scenario: Scenario
  entities: number
  layout: Layout
  workers: number
  warmup: number
  ticks: number
  seed: number
}

async function runTrial({ scenario, entities, layout, workers, warmup, ticks, seed }: TrialOptions, binary?: ArrayBuffer) {
  const fixture = createFixture(scenario, entities, warmup + ticks, seed)
  const before = performance.now()
  const runner = await createRunner(fixture, layout, workers, binary)
  const init = performance.now() - before
  try {
    const samples = []
    for (let tick = 0; tick < fixture.orders.length; tick++) {
      const sample = await runner.step(tick)
      if (tick >= warmup) samples.push(sample)
    }
    return { init, samples, hash: stateHash(runner) }
  } finally {
    await runner.close()
  }
}

/** Отдельный процесс для каждого повтора, чтобы JIT и сборщик мусора не наследовали состояние другого варианта. */
export async function isolatedTrial(options: TrialOptions): Promise<Awaited<ReturnType<typeof runTrial>>> {
  const stdin = usesWasm(options.layout) ? new Uint8Array(await kernelBinary()) : 'ignore'
  const child = Bun.spawn([process.execPath, import.meta.path, JSON.stringify(options)], { stdin, stdout: 'pipe', stderr: 'inherit' })
  const output = await new Response(child.stdout).text()
  const exit = await child.exited
  if (exit !== 0) throw new Error(`${options.scenario}/${options.entities}/${options.layout}/${options.workers} завершился с кодом ${exit}`)
  return JSON.parse(output)
}

if (import.meta.main) {
  const options: TrialOptions = JSON.parse(process.argv[2])
  const binary = usesWasm(options.layout) ? await Bun.stdin.arrayBuffer() : undefined
  console.log(JSON.stringify(await runTrial(options, binary)))
}
