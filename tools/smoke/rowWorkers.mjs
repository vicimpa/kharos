// Проверяет вложенные воркеры настоящего локального хоста. Сравнение идёт внутри одного Chromium.
import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'
import { createServer } from 'vite'

const isolation = { 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp' }
const browser = await chromium.launch({ executablePath: process.env.CHROME })
try {
  for (const isolated of [false, true]) {
    const server = await createServer({
      root: 'apps/web', logLevel: 'error',
      define: { 'import.meta.env.VITE_KHAROS_SIM_WORKERS': '"2"' },
      server: { host: '127.0.0.1', port: 0, headers: isolated ? isolation : {} },
    })
    const page = await browser.newPage()
    try {
      await server.listen()
      const origin = 'http://127.0.0.1:' + server.httpServer.address().port
      const warnings = []
      const workers = []
      let active = 0
      page.on('console', message => { if (message.type() === 'warning') warnings.push(message.text()) })
      page.on('worker', worker => {
        if (!worker.url().includes('rows.worker')) return
        workers.push(worker)
        // Отметка подтверждает доставку работы после загрузки модулей.
        worker.evaluate(() => self.addEventListener('message', () => console.debug('row-job'), { once: true })).catch(() => {})
      })
      page.on('console', message => { if (message.text() === 'row-job') active++ })
      await page.route(origin + '/test', route => route.fulfill({ contentType: 'text/html', headers: isolated ? isolation : {}, body: '<title>Тик</title>' }))
      await page.goto(origin + '/test')
      const result = await page.evaluate(async root => {
        const { DEFAULT_SETTINGS } = await import('/settings.ts')
        const { createSim } = await import(root + '/sim/src/sim.ts')
        const { spawnUnit } = await import(root + '/sim/src/units/index.ts')
        const { createLocalServer } = await import(root + '/session/src/host/local.ts')
        const options = { generator: { ...DEFAULT_SETTINGS.generator, blank: true }, size: 96 }
        const sim = createSim(options)
        for (let i = 0; i < 5; i++) spawnUnit(sim, 'carrier', 1, i * 4, 0)
        const start = { type: 'start', options, mode: 'play', battle: DEFAULT_SETTINGS.battle, save: sim.save() }
        const leave = { type: 'leave' }
        const worker = new Worker('/net/local.worker.ts', { type: 'module' })
        const saved = await new Promise((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error('Не получен снимок хоста')), 10000)
          worker.onerror = event => reject(new Error(event.message))
          worker.onmessage = ({ data }) => {
            if (data?.type === 'saved') {
              clearTimeout(timer)
              resolve(data.save)
            } else if (typeof data === 'string' && JSON.parse(data).type === 'welcome') {
              setTimeout(() => worker.postMessage(leave), 450)
            }
          }
          worker.postMessage(start)
        })
        worker.terminate()
        const local = createLocalServer()
        let reference
        const port = { onmessage: null, postMessage(data) { if (data?.type === 'saved') reference = data.save } }
        local.connect(port)
        port.onmessage({ data: structuredClone(start) })
        for (let i = 1; i < saved.tick; i++) local.advance(sim.time.step)
        port.onmessage({ data: leave })
        const hash = async save => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(save)))))
        return { tick: saved.tick, isolated: self.crossOriginIsolated, actual: await hash(saved), expected: await hash(reference) }
      }, '/@fs' + process.cwd() + '/packages')
      assert.equal(result.isolated, isolated)
      assert.ok(result.tick > 1)
      assert.deepEqual(result.actual, result.expected)
      assert.deepEqual(warnings, [])
      assert.equal(workers.length, isolated ? 2 : 0)
      assert.equal(active, workers.length)
      console.log('OK Chromium', { isolated, workers: workers.length, ticks: result.tick })
    } finally {
      await page.close()
      await server.close()
    }
  }
} finally {
  await browser.close()
}
