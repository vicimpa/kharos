// Проверка общей памяти и записи соседних диапазонов в двух настоящих Web Workers.
import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'
import { kernelBinary } from './compiler.ts'

const binary = await kernelBinary()
const { outputs } = await Bun.build({ entrypoints: [import.meta.resolveSync('./wasm.ts')], target: 'browser' })
const headers = { 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp' }
const server = Bun.serve({
  hostname: '127.0.0.1', port: 0,
  routes: {
    '/': new Response('<!doctype html><title>ECS</title>', { headers: { ...headers, 'Content-Type': 'text/html' } }),
    '/kernel.wasm': new Response(binary),
    '/wasm.js': new Response(outputs[0], { headers: { ...headers, 'Content-Type': 'text/javascript' } }),
    '/worker.js': new Response(`
      import { wasmScan } from './wasm.js'
      onmessage = ({ data: { shard, from, to } }) => postMessage(wasmScan(shard, from, to)())
    `, { headers: { ...headers, 'Content-Type': 'text/javascript' } }),
  },
})
let browser
try {
  browser = await chromium.launch({ executablePath: process.env.CHROME })
  const page = await browser.newPage()
  await page.goto(server.url.href)
  const result = await page.evaluate(async () => {
    if (!crossOriginIsolated) throw new Error('Для проверки нужна изолированная страница')
    const { createWasm } = await import('/wasm.js')
    const world = createWasm(3, 'march', await (await fetch('/kernel.wasm')).arrayBuffer())
    world.columns.active.set([1, 0, 1])
    world.columns.goalX.fill(10)
    const run = (from, to) => new Promise((resolve, reject) => {
      const worker = new Worker('/worker.js', { type: 'module' })
      const timer = setTimeout(() => { worker.terminate(); reject(new Error('Воркер не завершил проход')) }, 10000)
      worker.onmessage = event => { clearTimeout(timer); worker.terminate(); resolve(event.data) }
      worker.onerror = event => { clearTimeout(timer); worker.terminate(); reject(new Error(event.message)) }
      worker.postMessage({ shard: world.shard(), from, to })
    })
    const counts = await Promise.all([run(0, 1), run(1, 3)])
    return { counts, x: [...world.columns.x] }
  })
  assert.deepEqual(result.counts, [1, 1])
  assert.deepEqual(result.x, [10 * (0.18 / 10), 0, 10 * ((0.18 + 2 * 0.017) / 10)])
  console.log(`Chromium ${browser.version()} — общая память, два воркера, три строки: OK`)
} finally {
  try { await browser?.close() } finally { await server.stop(true) }
}
