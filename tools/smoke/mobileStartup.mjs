// Проверяет production-страницу, настоящий локальный воркер и реальный WebGL-контекст на мобильном viewport.
// KHAROS_WEB_ROOT задаёт каталог с dist. Без флагов выполняются все сценарии, включая 60-секундный таймаут входа.
import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'
import { preview } from 'vite'

const chosen = new Set(process.argv.slice(2))
const requireCache = chosen.delete('--require-cache')
const runAll = chosen.size === 0
const ui = (page, id) => page.locator(`[data-ui-id="${id}"]`)
let gate
function delayAsset(pattern) {
  let markArrived
  let respond
  const arrived = new Promise(resolve => { markArrived = resolve })
  const response = new Promise(resolve => { respond = resolve })
  gate = { pattern, markArrived, response }
  return {
    async wait() {
      let timeout
      try {
        await Promise.race([arrived, new Promise((_, reject) => {
          timeout = setTimeout(() => reject(new Error(`Нет запроса ${pattern}`)), 15000)
        })])
      } finally { clearTimeout(timeout) }
    },
    release: (status = 200) => respond(status),
  }
}
const server = await preview({
  root: process.env.KHAROS_WEB_ROOT ?? 'apps/web', preview: { host: '127.0.0.1', port: 0 }, logLevel: 'error',
  plugins: [{ name: 'mobile-startup-test', configurePreviewServer(server) {
    server.middlewares.use((request, response, next) => {
      if (request.url === '/away') {
        response.setHeader('content-type', 'text/html')
        return response.end('<!doctype html><title>Away</title>')
      }
      if (!gate?.pattern.test(request.url)) return next()
      const current = gate
      gate = undefined
      current.markArrived()
      current.response.then(status => {
        if (status === 200) return next()
        response.statusCode = status
        response.end()
      })
    })
  } }],
})
const url = `http://127.0.0.1:${server.httpServer.address().port}`
// Headless Shell может заново загрузить документ вместо возврата из кэша истории.
const browser = await chromium.launch({
  executablePath: process.env.CHROME || (requireCache ? chromium.executablePath() : undefined),
  args: ['--enable-unsafe-swiftshader'],
  ignoreDefaultArgs: ['--disable-back-forward-cache'],
})
const language = /\/en-[\w-]+\.js$/
const host = /\/local\.worker-[\w-]+\.js$/

async function scenario(name, run) {
  if (!runAll && !chosen.delete('--' + name)) return
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, locale: 'en-US' })
  const errors = []
  const page = await context.newPage()
  page.on('pageerror', error => errors.push(error.message))
  const trace = []
  await page.exposeFunction('startupNotice', (event, at) => trace.push([event, Math.round(at)]))
  await page.addInitScript(() => {
    window.startupEvents = []
    const report = event => {
      window.startupEvents.push(event)
      void window.startupNotice(event, performance.now())
    }
    addEventListener('pageshow', event => {
      const navigation = performance.getEntriesByType('navigation')[0]
      const reasons = navigation?.notRestoredReasons?.reasons?.map(item => item.reason).join(',')
      report(event.persisted ? 'pageshow cached' : 'pageshow ' + navigation?.type + (reasons ? ' ' + reasons : ''))
    })
    addEventListener('pagehide', event => report(event.persisted ? 'pagehide cached' : 'pagehide'))
    document.addEventListener('webglcontextlost', () => report('webglcontextlost'), true)
    document.addEventListener('webglcontextrestored', () => report('webglcontextrestored'), true)
    if (typeof SharedWorker !== 'undefined') {
      // Наблюдатель реального порта. Пакеты и жизненный цикл Worker остаются у игры.
      window.SharedWorker = class extends SharedWorker {
        constructor(...args) {
          super(...args)
          report('SharedWorker')
          const send = this.port.postMessage.bind(this.port)
          this.port.postMessage = (...args) => {
            if (['start', 'save', 'leave', 'suspend', 'resume'].includes(args[0]?.type)) report(args[0].type)
            if (typeof args[0] === 'string') {
              const packet = JSON.parse(args[0])
              if (packet.command?.type === 'produce') report('produce ' + packet.command.unit)
            }
            return send(...args)
          }
          this.port.addEventListener('message', ({ data }) => {
            if (typeof data === 'string' && JSON.parse(data).type === 'welcome') report('welcome')
            if (data?.type === 'saved') report(data.requested ? 'saved on request' : 'saved')
          })
        }
      }
    }
  })
  page.setDefaultTimeout(45000)
  try {
    await run(page, trace)
    assert.deepEqual(errors, [], 'Необработанные исключения страницы')
    console.log(`OK ${name}`, JSON.stringify(trace))
  } catch (reason) {
    console.error(name, errors, trace, await page.evaluate(() => window.startupEvents), await page.locator('body').innerText())
    throw reason
  } finally { await context.close() }
}

async function start(page) {
  await ui(page, 'loading:proceed').tap()
  await ui(page, 'menu:new').tap()
  await ui(page, 'menu:new:seed').fill('177')
  await ui(page, 'menu:new:seed').press('Enter')
  await ui(page, 'menu:new:size:0').tap()
  await ui(page, 'menu:new:start').tap()
}

const step = (page, number) => page.waitForFunction(number =>
  document.querySelector('[data-ui-id="steps"]')?.textContent.includes(number + '/12'), number)
const savedTick = page => page.evaluate(() => JSON.parse(localStorage.getItem('kharos.saves'))[0].tick)

async function backToGame(page) {
  await page.goBack({ waitUntil: 'commit' })
  const proceed = ui(page, 'loading:proceed')
  await proceed.or(ui(page, 'steps')).first().waitFor()
  if (await proceed.count()) await proceed.tap()
  await ui(page, 'steps').waitFor()
  if (requireCache) {
    await page.waitForFunction(() => {
      const start = window.startupEvents.lastIndexOf('pagehide cached')
      if (start < 0) return false
      const lifecycle = window.startupEvents.slice(start).filter(event => ['suspend', 'pageshow cached', 'resume', 'welcome'].includes(event))
      return lifecycle.join(',') === 'suspend,pageshow cached,resume,welcome'
    }, undefined, { timeout: 5000 })
  }
}

// Первый кадр после возврата может сдвинуть поле при появлении нижней панели. Ищем на поле нужный объект
// по его настоящему действию, снимая прежнее выделение перед каждым новым касанием.
async function selectAtStart(page, command) {
  const action = page.getByRole('button', { name: command, exact: true })
  for (const [x, y] of [[195, 422], [195, 442], [195, 395], [131, 422], [259, 422], [195, 360], [195, 485]]) {
    if (await action.isVisible()) return action
    const clear = ui(page, 'touch:clear')
    if (await clear.isVisible()) await clear.tap()
    await page.touchscreen.tap(x, y)
    try { await action.waitFor({ timeout: 500 }); return action } catch (reason) {
      if (reason.name !== 'TimeoutError') throw reason
    }
  }
  throw new Error(`У стартового отряда не обнаружена команда ${command}`)
}

try {
  await scenario('cold', async page => {
    const pending = delayAsset(language)
    await page.goto(url, { waitUntil: 'commit' })
    await pending.wait()
    await page.getByRole('progressbar').waitFor()
    pending.release(503)
    await page.getByRole('button', { name: 'Try again' }).tap()
    await ui(page, 'loading:proceed').waitFor()
  })
  await scenario('audio-fail', async page => {
    await page.addInitScript(() => {
      if (sessionStorage.getItem('failAudioOnce')) return
      sessionStorage.setItem('failAudioOnce', '1')
      window.AudioBuffer = class extends AudioBuffer {
        constructor() { throw new DOMException('Audio buffer allocation failed', 'NotSupportedError') }
      }
    })
    await page.goto(url)
    await page.getByText('Audio buffer allocation failed', { exact: true }).waitFor()
    await ui(page, 'loading:reload').tap()
    await ui(page, 'loading:proceed').waitFor()
  })
  await scenario('recover', async (page, trace) => {
    await page.goto(url)
    const pending = delayAsset(host)
    await start(page)
    await pending.wait()
    await ui(page, 'play:abort').waitFor()
    pending.release()
    await ui(page, 'steps').waitFor()
    // Вкладка приостанавливается в Chromium и возвращается с тем же JS-миром и портом.
    const cdp = await page.context().newCDPSession(page)
    await cdp.send('Page.setWebLifecycleState', { state: 'frozen' })
    await cdp.send('Page.setWebLifecycleState', { state: 'active' })
    await selectAtStart(page, 'Deploy')
    await page.evaluate(() => {
      const gl = document.querySelector('#root > canvas').getContext('webgl2')
      window.contextLoss = gl.getExtension('WEBGL_lose_context')
      window.contextLoss.loseContext()
    })
    await ui(page, 'play:graphics:menu').waitFor()
    await page.keyboard.press('r')
    assert.equal(await ui(page, 'selection').count(), 0)
    await ui(page, 'play:graphics:menu').tap()
    await ui(page, 'pause:resume').waitFor()
    await page.evaluate(() => window.contextLoss.restoreContext())
    await page.waitForFunction(() => !document.querySelector('#root > canvas').getContext('webgl2').isContextLost())
    await ui(page, 'pause:resume').tap()
    await page.getByRole('button', { name: 'Deploy', exact: true }).tap()
    await ui(page, 'mode:place').tap()
    await page.waitForFunction(() => document.querySelector('[data-ui-id="steps"]')?.textContent.includes('1/12'))
    // Явная запись обеспечивает воспроизводимое состояние при холодном возврате после выгрузки страницы.
    await ui(page, 'menu').tap()
    await ui(page, 'pause:exit').tap()
    await ui(page, 'menu:resume').tap()
    await ui(page, 'steps').waitFor()
    await page.goto(url + '/away')
    await backToGame(page)
    await (await selectAtStart(page, 'Builder')).tap()
    await page.waitForFunction(() => window.startupEvents.includes('produce builder'), undefined, { timeout: 5000 })
    await page.waitForFunction(() => document.querySelector('[data-ui-id="steps"]')?.textContent.includes('2/12'))
    assert.ok(trace.some(([event]) => event === 'welcome'))
    assert.ok(trace.some(([event]) => event === 'webglcontextrestored'))
  })
  await scenario('cached-peer', async page => {
    await page.goto(url)
    await start(page)
    await step(page, 0)
    await (await selectAtStart(page, 'Deploy')).tap()
    await ui(page, 'mode:place').tap()
    await step(page, 1)
    await ui(page, 'menu').tap()
    await ui(page, 'pause:exit').tap()
    await ui(page, 'menu:resume').tap()
    await step(page, 1)
    const other = await page.context().newPage()
    await other.goto(url)
    await ui(other, 'loading:proceed').tap()
    await ui(other, 'menu:resume').tap()
    await step(other, 1)
    await page.goto(url + '/away')
    const before = await savedTick(other)
    await (await selectAtStart(other, 'Builder')).tap()
    await step(other, 2)
    // Активная вкладка обязана записать на диск ещё один полный автоматический снимок, пока первая в истории.
    await other.waitForFunction(before => JSON.parse(localStorage.getItem('kharos.saves'))[0].tick > before, before)
    await ui(other, 'queue:0').waitFor({ state: 'hidden' })
    await backToGame(page)
    await step(page, 2)
    // Приказ с вернувшегося экрана должен дойти до другой вкладки через общий хост.
    await (await selectAtStart(page, 'Builder')).tap()
    await ui(other, 'queue:0').waitFor()
    await ui(page, 'menu').tap()
    await ui(page, 'pause:exit').tap()
    await ui(page, 'menu:main').waitFor()
    assert.ok(await savedTick(page) > before)
  })
  await scenario('renderer-fail', async (page, trace) => {
    await page.goto(url)
    const pending = delayAsset(host)
    await start(page)
    await pending.wait()
    // Первый контекст витрины был доступен. Драйвер отказывает при запросе контекста новой игровой сцены.
    await page.evaluate(() => {
      const original = HTMLCanvasElement.prototype.getContext
      HTMLCanvasElement.prototype.getContext = function (kind, ...args) {
        if (kind === 'webgl2' && this.matches('#root > canvas')) return null
        return original.call(this, kind, ...args)
      }
    })
    pending.release()
    await page.getByText('The browser does not support WebGL 2', { exact: true }).waitFor()
    assert.ok(trace.some(([event]) => event === 'welcome') && trace.some(([event]) => event === 'leave'))
    await ui(page, 'play:menu').tap()
    await ui(page, 'menu:new').waitFor()
  })
  for (const [name, timeout] of [['host-fail', false], ['host-timeout', true]]) {
    await scenario(name, async (page, trace) => {
      await page.goto(url)
      const pending = delayAsset(host)
      await start(page)
      await pending.wait()
      await ui(page, 'play:abort').waitFor()
      if (!timeout) pending.release(503)
      try {
        await ui(page, 'play:reload').waitFor({ timeout: timeout ? 76000 : 10000 })
        await page.evaluate(() => window.startupNotice('host error shown', performance.now()))
        assert.ok(!trace.some(([event]) => event === 'welcome'))
        if (timeout) {
          await page.getByText('The local game did not respond within 60 seconds', { exact: true }).waitFor()
          const at = event => trace.find(([kind]) => kind === event)[1]
          assert.ok(at('host error shown') - at('SharedWorker') >= 59000)
        }
      } finally { pending.release() }
      await ui(page, 'play:menu').tap()
      await ui(page, 'menu:new').waitFor()
    })
  }
  if (chosen.size) throw new Error('Неизвестные сценарии ' + [...chosen].join(', '))
} finally {
  await browser.close()
  await server.close()
}
