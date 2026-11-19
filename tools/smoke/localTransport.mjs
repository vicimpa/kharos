// Проверка жизненного цикла вне WebGL. Реальными остаются воркеры браузера, сообщения и снимки симуляции.
import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { chromium } from 'playwright-core'
import { createServer } from 'vite'

const server = await createServer({
  root: 'apps/web', server: { host: '127.0.0.1', port: 0 }, logLevel: 'error',
  plugins: [{
    name: 'transport-fixtures',
    configureServer(server) {
      server.middlewares.use('/transport-fixture', (req, res) => {
        res.setHeader('Content-Type', 'text/javascript')
        res.end(req.url.startsWith('/failure') ? 'throw new Error("test worker startup")' : '')
      })
    },
  }],
})
let browser
try {
  await server.listen()
  browser = await chromium.launch({ executablePath: process.env.CHROME })
  const url = `http://127.0.0.1:${server.httpServer.address().port}`
  for (const mode of ['shared', 'dedicated', 'inProcess']) {
    const page = await browser.newPage()
    // У страницы только среда origin для загрузки модулей. Главный экран игры запускает свои фоновые сцены.
    await page.route(url + '/transport', route => route.fulfill({ contentType: 'text/html', body: '<title>Kharos</title>' }))
    await page.goto(url + '/transport')
    const errors = []
    page.on('pageerror', reason => errors.push(reason.message))
    const result = await bounded(page.evaluate(async ({ root, mode }) => {
      if (mode !== 'shared') window.SharedWorker = undefined
      if (mode === 'inProcess') window.Worker = undefined
      const { openLocalTransport } = await import(`/@fs${root}/packages/host/src/port.ts`)
      const { DEFAULT_SETTINGS: defaults } = await import(`/@fs${root}/packages/shared/src/settings.ts`)
      const slot = 'transport-' + crypto.randomUUID()
      const active = new Set()
      const nativeSet = window.setInterval.bind(window)
      const nativeClear = window.clearInterval.bind(window)
      if (mode === 'inProcess') {
        window.setInterval = (...args) => { const id = nativeSet(...args); active.add(id); return id }
        window.clearInterval = id => { active.delete(id); nativeClear(id) }
      }
      function join() {
        const welcome = Promise.withResolvers()
        const saved = Promise.withResolvers()
        const { port } = openLocalTransport(slot, detail => welcome.reject(new Error(detail || mode)))
        port.onmessage = ({ data }) => {
          if (typeof data === 'string' && JSON.parse(data).type === 'welcome') welcome.resolve()
          if (data?.type === 'saved') saved.resolve(data.save)
        }
        port.postMessage({ type: 'start', options: { generator: defaults.generator, size: 96 }, mode: 'play', battle: defaults.battle, save: null })
        return { port, welcome: welcome.promise, saved: saved.promise }
      }
      const first = join()
      await first.welcome
      const second = mode === 'shared' ? join() : undefined
      if (second) await second.welcome
      first.port.postMessage({ type: 'leave' })
      const snapshot = await first.saved
      if (second) {
        await new Promise(resolve => setTimeout(resolve, 200))
        second.port.postMessage({ type: 'leave' })
      }
      return { size: snapshot.size, first: snapshot.tick, second: second ? (await second.saved).tick : null, intervals: active.size }
    }, { root: resolve('.'), mode }), mode)
    assert.equal(result.size, 96)
    if (mode === 'inProcess') assert.equal(result.intervals, 0)
    if (mode === 'shared') assert.ok(result.second > result.first)
    if (mode === 'dedicated') await noWorkers(page)
    assert.deepEqual(errors, [])
    console.log(`OK local transport ${mode}`, result)
    await page.close()
  }
  {
    const page = await browser.newPage()
    await page.route(url + '/transport', route => route.fulfill({ contentType: 'text/html', body: '<title>Kharos</title>' }))
    await page.goto(url + '/transport')
    const credits = await bounded(page.evaluate(async root => {
      const { connectLocal } = await import(`/@fs${root}/packages/client/src/net/connect.ts`)
      const { createSlot, storeSave, loadSave } = await import(`/@fs${root}/packages/client/src/game/storage.ts`)
      const { DEFAULT_SETTINGS } = await import(`/@fs${root}/packages/shared/src/settings.ts`)
      const { createSim } = await import(`/@fs${root}/packages/sim-ts/src/sim.ts`)
      const { addCredits, creditsOf } = await import(`/@fs${root}/packages/sim-ts/src/economy.ts`)
      let port
      window.SharedWorker = class extends SharedWorker {
        constructor(...args) { super(...args); port = this.port }
      }
      const slot = createSlot('BFCache', 96, 177)
      let full = false
      const game = await connectLocal({ options: { size: 96, generator: DEFAULT_SETTINGS.generator }, mode: 'play', battle: DEFAULT_SETTINGS.battle, save: null },
        (save, revision) => {
          if (full) throw new DOMException('Диск заполнен', 'QuotaExceededError')
          return storeSave(slot.id, save, revision)
        }, slot.id)
      await game.local.save()
      // Воспроизводим порядок реального BFCache: сообщения воркера ждут, пока редактор пишет в IndexedDB.
      const receive = port.onmessage.bind(port)
      const pending = []
      const checkpoint = Promise.withResolvers()
      port.onmessage = event => {
        pending.push(event)
        if (event.data?.type === 'saved') checkpoint.resolve()
      }
      const writing = game.local.save().then(() => null, reason => reason.name)
      window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }))
      await checkpoint.promise
      const world = createSim(await loadSave(slot.id))
      addCredits(world, 7, 173)
      const edited = world.save()
      await storeSave(slot.id, edited)
      port.postMessage({ type: 'reload', save: edited })
      window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }))
      for (const event of pending.splice(0)) receive(event)
      const balances = [creditsOf(createSim(await loadSave(slot.id)), 7)]
      full = true
      port.onmessage = receive
      for (const event of pending.splice(0)) receive(event)
      const error = await writing
      full = false
      await game.local.save()
      balances.push(creditsOf(createSim(await loadSave(slot.id)), 7))
      game.sim.destroy()
      return { balances, error }
    }, resolve('.')), 'сохранение замороженной вкладки')
    assert.deepEqual(credits, { balances: [173, 173], error: 'QuotaExceededError' }, 'Баланс на диске цел, незавершённая запись сообщает об отказе и допускает повтор')
    console.log('OK delayed checkpoint after editor', credits)
    await page.close()
  }
  for (const mode of ['failure', 'sharedFailure', 'messageError', 'timeout', 'abort']) {
    const page = await browser.newPage()
    await page.route(url + '/transport', route => route.fulfill({ contentType: 'text/html', body: '<title>Kharos</title>' }))
    await page.goto(url + '/transport')
    if (mode === 'timeout') await page.clock.install()
    const waiting = page.evaluate(async ({ root, mode }) => {
      const { connectLocal } = await import(`/@fs${root}/packages/client/src/net/connect.ts`)
      const { DEFAULT_SETTINGS } = await import(`/@fs${root}/packages/shared/src/settings.ts`)
      const { loadLang } = await import(`/@fs${root}/packages/i18n/src/index.ts`)
      await loadLang('ru')
      let worker
      const script = mode === 'sharedFailure' || mode === 'failure' ? 'failure' : 'silent'
      if (mode === 'sharedFailure') {
        window.SharedWorker = class extends SharedWorker {
          constructor(_, options) { super('/transport-fixture/' + script, options) }
        }
      } else {
        window.SharedWorker = undefined
        window.Worker = class extends Worker {
          constructor(_, options) { super('/transport-fixture/' + script, options); worker = this }
        }
      }
      const signal = new AbortController()
      const start = connectLocal({
        options: { generator: DEFAULT_SETTINGS.generator, size: 96 },
        mode: 'play', battle: DEFAULT_SETTINGS.battle, save: null,
      }, () => {}, 'fault-' + mode, undefined, signal.signal)
      window.testConnecting = true
      if (mode === 'abort') signal.abort()
      if (mode === 'messageError') worker.dispatchEvent(new MessageEvent('messageerror'))
      try {
        await start
        return null
      } catch (reason) { return { name: reason.name, message: reason.message } }
    }, { root: resolve('.'), mode })
    if (mode === 'timeout') {
      await page.waitForFunction(() => window.testConnecting, undefined, { timeout: 5000 })
      await page.clock.fastForward(61_000)
    }
    const failure = await bounded(waiting, mode)
    assert.ok(failure?.message)
    if (mode === 'abort') assert.equal(failure.name, 'AbortError')
    if (mode === 'timeout') assert.match(failure.message, /60/)
    if (mode !== 'sharedFailure') await noWorkers(page)
    console.log(`OK local transport ${mode}`, failure.name)
    await page.close()
  }
} finally {
  await browser?.close()
  await server.close()
}

async function noWorkers(page) {
  const until = Date.now() + 2000
  while (page.workers().length && Date.now() < until) await new Promise(resolve => setTimeout(resolve, 20))
  assert.equal(page.workers().length, 0)
}

async function bounded(promise, mode) {
  let timer
  try {
    return await Promise.race([promise, new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('Локальный транспорт не завершил проверку ' + mode)), 25_000)
    })])
  } finally { clearTimeout(timer) }
}
