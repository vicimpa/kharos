// Проверяет реальные события Chromium на игровом виджете без WebGL и запуска хоста.
// bun tools/smoke/minimap.mjs (браузер: bunx playwright-core install chromium)
import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'

const modules = await Bun.build({
  entrypoints: ['packages/client/src/gui/ui.ts', 'packages/client/src/gui/bar.ts'],
  target: 'browser', format: 'esm',
})
if (!modules.success) throw new AggregateError(modules.logs, 'Не удалось собрать виджет')
const assets = new Map()
for (const module of modules.outputs) assets.set(module.path.split('/').pop(), await module.text())
const style = await Bun.file('packages/client/src/style.css').text()
const browser = await chromium.launch({ executablePath: process.env.CHROME })
try {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })
  const errors = []
  page.on('pageerror', reason => errors.push(reason.message))
  await page.route('http://kharos.test/**', async route => {
    const name = new URL(route.request().url()).pathname.slice(1)
    if (!name) return route.fulfill({ contentType: 'text/html', body: '<meta name="viewport" content="width=device-width, initial-scale=1"><div id="root"></div>' })
    if (assets.has(name)) return route.fulfill({ contentType: 'text/javascript', body: assets.get(name) })
    return route.fulfill({ status: 204 })
  })
  await page.goto('http://kharos.test/')
  await page.addStyleTag({ content: style })
  await page.evaluate(async () => {
    const { createGui } = await import('/ui.js')
    const { minimapView } = await import('/bar.js')
    const events = []
    const actions = {
      minimap: { draw() {}, tileAt: (u, v) => ({ x: u, y: v }) },
      lookAt: (x, y) => events.push(['camera', x, y]),
      moveSelected: (x, y, queue) => events.push(['move', x, y, queue]),
      send: command => events.push([command.type]),
    }
    const gui = createGui(document.querySelector('#root'), render)
    function render() {
      gui.frame(390, 844, ui => {
        minimapView(ui, 120, actions, { touchPing: false, touchQueue: true })
        ui.box({ anchor: { left: 140, top: 0 } }, () => {
          if (ui.button('action', { width: 100, height: 44 }, () => ui.text('Действие'))) events.push(['primary'])
          if (ui.clicked('action')?.button === 2) events.push(['detail'])
        })
      })
    }
    render()
    const frame = () => { if (gui.touched) render(); requestAnimationFrame(frame) }
    requestAnimationFrame(frame)
    window.takeEvents = () => events.splice(0)
  })
  const read = () => page.evaluate(() => window.takeEvents())
  const map = page.locator('[data-ui-id="minimap"]')
  const rect = await map.boundingBox()
  assert.ok(rect)
  const point = (id, x, y) => ({ id, x: rect.x + x, y: rect.y + y })
  const a = point(1, 60, 60)
  const b = point(2, 80, 60)
  const cdp = await page.context().newCDPSession(page)
  const send = (type, touchPoints) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints })
  const hold = () => page.waitForTimeout(600)
  await page.touchscreen.tap(a.x, a.y)
  assert.deepEqual(await read(), [['camera', 0.5, 0.5]])
  await send('touchStart', [a])
  await hold()
  assert.deepEqual(await read(), [])
  await send('touchEnd', [])
  assert.deepEqual(await read(), [['move', 0.5, 0.5, true]])
  await send('touchStart', [a])
  await hold()
  await send('touchMove', [point(1, 90, 85)])
  await page.evaluate(() => new Promise(requestAnimationFrame))
  await send('touchEnd', [])
  const drag = await read()
  assert.ok(drag.length > 0 && drag.every(([kind]) => kind === 'camera'))
  await send('touchStart', [a])
  await send('touchStart', [a, b])
  await hold()
  await send('touchEnd', [])
  assert.deepEqual(await read(), [])
  await page.keyboard.down('Shift')
  await page.mouse.click(a.x, a.y, { button: 'right' })
  await page.keyboard.up('Shift')
  assert.deepEqual(await read(), [['move', 0.5, 0.5, true]])
  const action = page.locator('[data-ui-id="action"]')
  await action.click({ button: 'right' })
  assert.deepEqual(await read(), [['detail']])
  await action.focus()
  await page.keyboard.press('Shift+F10')
  assert.deepEqual(await read(), [['detail']])
  await page.keyboard.press('ContextMenu')
  assert.deepEqual(await read(), [['detail']])
  await page.keyboard.press('Enter')
  assert.deepEqual(await read(), [['primary']])
  assert.deepEqual(errors, [])
  console.log('Пройдены жесты мини-карты, Shift+ПКМ, карточка по ПКМ, Shift+F10 и клавише меню, основное действие по Enter.')
} finally {
  await browser.close()
}
