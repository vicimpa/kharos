// Проверяет собранную игру вводом браузера. Каждый сценарий получает новый профиль и хранилище.
// Перед запуском: bun run build. Первый раз: bunx playwright-core install chromium.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdir } from 'node:fs/promises'
import { chromium } from 'playwright-core'
import { preview } from 'vite'
import { editor } from './editor.mjs'
import { gridKeys } from './gridKeys.mjs'
import { controlFocus } from './controlFocus.mjs'
import { language } from './language.mjs'

const output = '.cache/smoke/gameplay'
const ui = (page, id) => page.locator(`[data-ui-id="${id}"]`)
const server = await preview({ root: process.env.KHAROS_WEB_ROOT ?? 'apps/web', preview: { host: '127.0.0.1', port: 0 }, logLevel: 'error' })
const url = `http://127.0.0.1:${server.httpServer.address().port}`
let browser
try {
  await mkdir(output, { recursive: true })
  // Сценарий с двумя вкладками проверяет настоящий перевод фокуса в полном Chromium.
  browser = await chromium.launch({ channel: 'chromium', executablePath: process.env.CHROME, args: ['--enable-unsafe-swiftshader'] })
  if (process.argv.includes('--profile')) {
    for (let run = 0; run < 3; run++) await profile()
  }
  else if (process.argv.includes('--battle-profile')) await profile('battle')
  else if (process.argv.includes('--memory')) await memoryProfile()
  else {
    const runs = [
      ['salvage', { width: 1280, height: 800 }, false, salvage, 'ru-RU'],
      ['field', { width: 1280, height: 800 }, false, fieldService, 'ru-RU'],
      ['network', { width: 1280, height: 800 }, false, network, 'ru-RU'],
      ['shuttle', { width: 1280, height: 800 }, false, shuttle, 'ru-RU'],
      ['aviation', { width: 1280, height: 800 }, false, aviation, 'ru-RU'],
      ['landing', { width: 1280, height: 800 }, false, landing, 'ru-RU'],
      ['freight', { width: 1280, height: 800 }, false, freight, 'ru-RU'],
      ['delivery', { width: 1280, height: 800 }, false, delivery, 'ru-RU'],
      ['auto-sale', { width: 1280, height: 800 }, false, autoSale, 'ru-RU'],
      ['production', { width: 1280, height: 800 }, false, production],
      ['desktop', { width: 1280, height: 800 }, false, desktop],
      ['mobile', { width: 390, height: 844 }, true, mobile],
      ['ru-mobile', { width: 390, height: 844 }, true, russianMobile, 'ru-RU'],
      ['research-hud', { width: 1280, height: 800 }, false, researchHud, 'ru-RU'],
      ['hybrid', { width: 1024, height: 768 }, true, hybrid],
      ['control-focus', { width: 1024, height: 768 }, true, page => controlFocus(page, newGame)],
      ['gridkeys', { width: 1280, height: 800 }, false, gridKeys],
      ['language', { width: 1280, height: 800 }, false, language],
      ['editor', { width: 390, height: 844 }, true, editor],
    ]
    const flags = process.argv.slice(2)
    for (const flag of flags) {
      if (!runs.some(([name]) => flag === '--' + name)) throw new Error('Неизвестный сценарий: ' + flag)
    }
    for (const [name, viewport, touch, run, locale] of runs) {
      if (!flags.length || flags.includes('--' + name)) await scenario(name, viewport, touch, run, locale)
    }
  }
} finally {
  await browser?.close()
  await server.close()
}

async function scenario(name, viewport, touch, run, locale = 'en-US') {
  const context = await browser.newContext({ viewport, hasTouch: touch, isMobile: touch, deviceScaleFactor: touch ? 2 : 1, locale })
  const errors = []
  const listen = page => {
    page.on('pageerror', error => errors.push(error.message))
    page.on('console', message => { if (message.type() === 'error') errors.push(message.text()) })
  }
  context.on('page', listen)
  context.setDefaultTimeout(45000)
  const page = await context.newPage()
  try {
    await page.goto(url)
    await run(page, listen)
    assert.deepEqual(errors, [], 'Ошибки браузера')
    console.log(`OK ${name}`)
  } catch (reason) {
    await page.screenshot({ path: `${output}/${name}-failure.png` })
    console.error(await page.locator('body').innerText(), errors)
    throw reason
  } finally { await page.context().close() }
}

async function newGame(page, touch = false) {
  const press = async id => touch ? ui(page, id).tap() : ui(page, id).click()
  await press('loading:proceed')
  await press('menu:new')
  await ui(page, 'menu:new:seed').fill('177')
  await ui(page, 'menu:new:seed').press('Enter')
  await press('menu:new:size:0')
  await press('menu:new:start')
  await ui(page, 'steps').waitFor()
  assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('kharos.saves'))[0].seed), 177)
  // После раскладки верхней панели карта начинается под строками её кнопок.
  if (touch) await page.waitForFunction(() => {
    const tools = document.querySelector('[data-ui-id="touch:tools"]')
    const map = document.querySelector('[data-ui-id="map-panel"]')
    return tools && map && map.getBoundingClientRect().top >= tools.getBoundingClientRect().bottom
  })
  const field = await page.locator('#root > canvas').boundingBox()
  const map = await ui(page, 'map-panel').boundingBox()
  return { x: Math.round(field.x + field.width / 2), y: Math.round((map.y + field.y + field.height) / 2) }
}

async function loadSave(page, fixture, name) {
  const buffer = execFileSync('bun', [fixture])
  await ui(page, 'loading:proceed').click()
  await ui(page, 'menu:saves').click()
  const chooser = page.waitForEvent('filechooser')
  await ui(page, 'menu:saves:load').click()
  await (await chooser).setFiles({ name: 'test.kharos', mimeType: 'application/octet-stream', buffer })
  await page.getByText(name, { exact: true }).waitFor()
  const id = await page.evaluate(() => JSON.parse(localStorage.getItem('kharos.saves'))[0].id)
  await ui(page, `save:${id}:play`).click()
  await ui(page, 'menu').waitFor()
}

async function salvage(page) {
  await loadSave(page, 'tools/smoke/salvageSave.ts', 'Сбор металла')
  const panel = ui(page, 'selection')
  await page.mouse.click(480, 427)
  await page.getByRole('button', { name: 'Собрать груз', exact: true }).click({ timeout: 5000 })
  await page.mouse.move(640, 400)
  await page.waitForFunction(() => /Точек сбора — 3\. Первые обломки исчезнут через [0-9]+ с\./.test(document.body.innerText.replace(/\s+/g, ' ')), null, { timeout: 5000 })
  await page.screenshot({ path: `${output}/salvage-preview.png` })
  await page.mouse.click(640, 400)
  await panel.getByText(/Собирает груз/).first().waitFor({ timeout: 3000 })
  await page.waitForFunction(() => /\b15 из 25/.test(document.querySelector('[data-ui-id="selection"]')?.innerText.replace(/\s+/g, ' ')), null, { timeout: 12000 })
  await page.screenshot({ path: `${output}/salvage-loaded.png` })
  await page.waitForFunction(() => document.querySelector('[data-ui-id="selection"]')?.innerText.replace(/\s+/g, ' ').includes('Работа: сам'), null, { timeout: 12000 })
}

async function fieldService(page) {
  await loadSave(page, 'tools/smoke/fieldSave.ts', 'Выездная бригада')
  const panel = ui(page, 'selection')
  await page.mouse.click(496, 400)
  const parked = panel.getByText(/На стоянке 1\/1/)
  await parked.waitFor({ timeout: 5000 })
  const before = await panel.innerText()
  assert.match(before, /Аккумуляторы/)
  assert.match(before, /керосин/i)
  await page.getByRole('button', { name: 'Аккумуляторы', exact: true }).click({ timeout: 3000 })
  await panel.getByText(/вручную/).first().waitFor({ timeout: 3000 })
  await page.screenshot({ path: `${output}/field-parked.png` })
  await page.mouse.click(880, 425)
  const recall = page.getByRole('button', { name: 'Пополнить', exact: true })
  await recall.waitFor({ timeout: 5000 })
  await page.screenshot({ path: `${output}/field-recall.png` })
  await recall.click()
  await page.mouse.move(620, 370)
  await panel.getByText(/Обслуживание/).first().waitFor({ timeout: 5000 })
  await page.screenshot({ path: `${output}/field-service.png` })
  await panel.getByText(/100%/).first().waitFor({ timeout: 15000 })
  await page.mouse.click(496, 400)
  await parked.waitFor({ timeout: 5000 })
  assert.match(await panel.innerText(), /3[.]\d\/6/)
  await page.mouse.click(640, 233)
  await page.getByRole('button', { name: 'Обслуживать', exact: true }).click({ timeout: 5000 })
  await page.mouse.click(496, 425)
  await page.getByText(/Выбрано 1\/16/).waitFor({ timeout: 3000 })
  await page.keyboard.press('Enter')
  await panel.getByText(/Авиамастерская/).first().waitFor({ timeout: 5000 })
  await page.screenshot({ path: `${output}/field-convoy.png` })
  await page.mouse.click(496, 425)
  await parked.waitFor({ timeout: 3000 })
  await page.mouse.click(350, 240, { button: 'right' })
  await panel.getByText(/На стоянке 0\/1/).waitFor({ timeout: 3000 })
  await parked.waitFor({ timeout: 6000 })
}

async function network(page) {
  await loadSave(page, 'tools/smoke/networkSave.ts', 'Сеть складов')
  const pick = async (x, y, label, name) => {
    await page.mouse.click(x, y)
    await ui(page, 'selection').getByText(label, { exact: true }).waitFor({ timeout: 5000 })
    await page.mouse.move(260, 145)
    await page.waitForTimeout(300)
    await page.screenshot({ path: `${output}/network-${name}.png` })
  }
  await pick(560, 325, 'Склад металла', 'store')
  await pick(760, 325, 'Электростанция', 'isolated')
  await pick(480, 385, 'Труба', 'pipe')
}

async function shuttle(page) {
  await loadSave(page, 'tools/smoke/shuttleSave.ts', 'Рейс челнока')
  const shot = name => page.screenshot({ path: `${output}/shuttle-${name}.png` })
  const press = name => page.getByRole('button', { name, exact: true }).click({ timeout: 5000 })
  await page.waitForTimeout(2300)
  await shot('waiting')
  await page.mouse.click(640, 425)
  await press('Продажа')
  // Отмечаем реальный запуск одноразовых буферов Web Audio, сохраняя воспроизведение и панораму.
  await page.evaluate(() => {
    window.shuttleAudio = []
    const start = AudioBufferSourceNode.prototype.start
    AudioBufferSourceNode.prototype.start = function (...args) {
      start.apply(this, args)
      if (!this.loop && this.buffer) window.shuttleAudio.push({ at: performance.now(), ms: Math.round(this.buffer.duration * 1000) })
    }
  })
  await press('Отправить')
  await page.mouse.click(419, 373)
  await page.mouse.move(90, 155)
  const frame = async (ms, delay, name) => {
    await page.waitForFunction(([ms, delay]) => window.shuttleAudio.some(sound =>
      sound.ms === ms && performance.now() - sound.at >= delay), [ms, delay], { timeout: 4500 })
    await shot(name)
  }
  await frame(1250, 360, 'entry')
  await frame(2400, 500, 'approach')
  await frame(2400, 1820, 'brake')
  await frame(880, 550, 'load')
  await frame(1080, 510, 'rise')
  await frame(1520, 820, 'boost')
  await frame(1000, 100, 'exit')
  await frame(1000, 790, 'trail')
  await frame(1000, 2450, 'empty')
  const sounds = await page.evaluate(() => window.shuttleAudio)
  const expected = [1250, 2400, 740, 880, 1080, 1520, 1000]
  const flight = sounds.slice(sounds.findIndex(sound => sound.ms === expected[0])).filter(sound => expected.includes(sound.ms))
  assert.deepEqual(flight.map(sound => sound.ms), expected)
  console.log('Звуки челнока, мс от вызова', flight.map(sound => Math.round(sound.at - flight[0].at)))
}

async function aviation(page) {
  await loadSave(page, 'tools/smoke/aviationSave.ts', 'Обслуживание')
  await page.mouse.click(640, 425)
  const panel = ui(page, 'selection')
  await panel.getByText(/Аккумуляторы/).first().waitFor({ timeout: 5000 })
  for (let i = 0; i < 7; i++) {
    await page.screenshot({ path: `${output}/aviation-${i}.png` })
    await page.waitForTimeout(380)
  }
  await panel.getByText(/Возврат|Обслуживание/).first().waitFor({ timeout: 12000 })
  await page.screenshot({ path: `${output}/aviation-return.png` })
  await panel.getByText(/100%/).first().waitFor({ timeout: 18000 })
  await page.screenshot({ path: `${output}/aviation-charged.png` })
}

async function landing(page) {
  await loadSave(page, 'tools/smoke/landingSave.ts', 'Ночная посадка')
  await page.mouse.move(420, 270)
  await page.mouse.down()
  await page.mouse.move(490, 530, { steps: 6 })
  await page.mouse.up()
  const button = name => page.getByRole('button', { name, exact: true })
  await button('Приземлиться').waitFor({ timeout: 5000 })
  const flying = await page.screenshot({ path: `${output}/flying.png` })
  await button('Приземлиться').click()
  await page.mouse.move(750, 375)
  await ui(page, 'selection').getByText(/На земле/).first().waitFor({ timeout: 8000 })
  const landed = await page.screenshot({ path: `${output}/landed.png` })
  // Сравниваем один и тот же песок за машиной и стеной. Ночной фон и камера неподвижны.
  const behind = image => page.evaluate(async data => {
    const bitmap = await createImageBitmap(await (await fetch('data:image/png;base64,' + data)).blob())
    const ctx = new OffscreenCanvas(bitmap.width, bitmap.height).getContext('2d')
    ctx.drawImage(bitmap, 0, 0)
    return [347, 507].map(y => {
      const strip = ctx.getImageData(543, y - 4, 10, 8).data
      let light = 0
      for (let i = 0; i < strip.length; i += 4) light += strip[i] + strip[i + 1]
      return light / 80
    })
  }, image.toString('base64'))
  const high = await behind(flying)
  const low = await behind(landed)
  for (const i of [0, 1]) assert.ok(high[i] > low[i] + 8, `Свет за преградой ${i} в полёте ${high[i]}, на земле ${low[i]}`)
  await button('Взлететь').click()
  await button('Приземлиться').waitFor({ timeout: 6000 })
}

async function freight(page) {
  await loadSave(page, 'tools/smoke/freightSave.ts', 'Сбор руды')
  const press = name => page.getByRole('button', { name, exact: true }).click({ timeout: 5000 })
  const check = text => ui(page, 'selection').getByText(text).waitFor({ timeout: 5000 })
  await page.mouse.click(608, 361)
  await press('Сбор')
  await page.mouse.click(352, 361)
  await ui(page, 'mode:done').click({ timeout: 3000 })
  await check(/Шахта ×1/)
  await press('Поставка')
  await page.mouse.click(960, 361)
  await check(/Вся руда →/)
  await press('Поставка')
  await press('Оставить +10')
  await check(/Оставлять 10/)
  await page.screenshot({ path: `${output}/freight.png` })
  await page.mouse.move(660, 480)
  await page.mouse.down()
  await page.mouse.move(858, 575, { steps: 8 })
  await page.mouse.up()
  await check(/Юнитов 2 .*40/)
  await press('Перевозка')
  await press('Перевезти')
  await page.mouse.click(330, 470)
  await check(/На борту 2/)
  await page.screenshot({ path: `${output}/airlift.png` })
  await check(/Юнитов 2 .*40/)
}

async function delivery(page) {
  await loadSave(page, 'tools/smoke/deliverySave.ts', 'Подвоз')
  await page.mouse.click(640, 425)
  for (const name of ['Заказ', 'Металл', 'Всё']) {
    await page.getByRole('button', { name, exact: true }).click({ timeout: 5000 })
  }
  await ui(page, 'selection').getByText(/К доставке.*30/).waitFor({ timeout: 5000 })
  await page.screenshot({ path: `${output}/delivery.png` })
}

async function autoSale(page) {
  await loadSave(page, 'tools/smoke/autoSaleSave.ts', 'Космопорт')
  const selectPort = () => page.mouse.click(640, 425)
  const press = name => page.getByRole('button', { name, exact: true }).click({ timeout: 5000 })
  await selectPort()
  await page.getByRole('button', { name: 'Продажа', exact: true }).waitFor({ timeout: 5000 })
  assert.equal(await ui(page, 'cell:1').count(), 0)
  assert.equal(await ui(page, 'cell:7').count(), 0)
  assert.doesNotMatch(await page.locator('body').innerText(), /бирж|автопродаж|избыток|уровень/iu)
  await page.screenshot({ path: `${output}/auto-sale-before-research.png` })
  await ui(page, 'tech').click()
  const topic = ui(page, 'tech:exchange')
  await topic.getByText('Автопродажа', { exact: true }).waitFor()
  await topic.hover()
  await page.waitForFunction(() => document.body.innerText.replace(/\s+/g, ' ').includes('Компоненты нужны и лаборатории, и строителю.'))
  await page.screenshot({ path: `${output}/auto-sale-research.png` })
  await topic.click()
  await ui(page, 'tech:queued:exchange').waitFor({ timeout: 5000 })
  await ui(page, 'tech:close').click()
  await ui(page, 'tech:exchange').waitFor({ state: 'hidden' })
  assert.equal(await ui(page, 'cell:1').count(), 0)
  const locked = page.getByRole('button', { name: 'Нужна биржа', exact: true })
  await locked.waitFor({ timeout: 15000 })
  assert.equal(await locked.getAttribute('aria-disabled'), 'true')
  await page.screenshot({ path: `${output}/auto-sale-locked.png` })
  // В этой партии изучена переработка металла, кремния и харита, но заводов ещё нет.
  await page.mouse.click(672, 235)
  await press('Склады')
  await page.getByRole('button', { name: 'Склад металла', exact: true }).waitFor({ timeout: 5000 })
  assert.deepEqual(await ui(page, 'commands').getByRole('button').evaluateAll(buttons =>
    buttons.map(button => button.getAttribute('aria-label'))), ['Склад металла', 'Склад кремния', 'Сейф харита', 'Назад'])
  await page.screenshot({ path: `${output}/stores-before-plants.png` })
  await press('Назад')
  // Строитель над портом ставит биржу на свободном участке у трубы.
  await press('Хозяйство')
  await press('Биржа')
  await page.mouse.click(734, 330)
  await page.keyboard.press('Escape')
  await selectPort()
  await page.getByRole('button', { name: 'Избыток', exact: true }).waitFor({ timeout: 25000 })
  await press('Избыток')
  await press('Металл')
  await page.getByRole('button', { name: 'Оставлять 50', exact: true }).waitFor()
  await page.mouse.move(600, 400)
  await page.screenshot({ path: `${output}/auto-sale-input.png` })
  await press('Оставлять 50')
  const rule = ui(page, 'selection').getByText('Автопродажа · Металл · оставлять 50')
  await rule.waitFor({ timeout: 5000 })
  const flight = ui(page, 'selection').getByText(/Корабль в пути.*×25/)
  await flight.waitFor({ timeout: 10000 })
  await page.mouse.move(600, 400)
  await page.screenshot({ path: `${output}/auto-sale.png` })
  await page.mouse.click(720, 315)
  await ui(page, 'selection').getByText('Космопорты в сети · настроено 1 из 1').waitFor({ timeout: 5000 })
  await page.screenshot({ path: `${output}/auto-sale-exchange.png` })
  await press('Выключить')
  await selectPort()
  const paused = ui(page, 'selection').getByText('Пауза · Металл · оставлять 50')
  await paused.waitFor({ timeout: 5000 })
  assert.ok(await flight.isVisible())
  await page.screenshot({ path: `${output}/auto-sale-paused.png` })
  await press('Избыток')
  await ui(page, 'cell:9').getByText('Выключить', { exact: true }).click({ timeout: 5000 })
  await paused.waitFor({ state: 'hidden', timeout: 5000 })
  assert.ok(await flight.isVisible())
}

async function researchHud(page) {
  await loadSave(page, 'tools/smoke/researchHudSave.ts', 'Исследования')
  const button = ui(page, 'tech')
  for (const width of [1280, 320, 600]) {
    await page.setViewportSize({ width, height: 800 })
    await button.getByText('Компоненты', { exact: true }).waitFor()
    await button.getByText('26%', { exact: true }).waitFor()
    await button.getByText('R', { exact: true }).waitFor({ state: width >= 600 ? 'visible' : 'hidden' })
    const left = await ui(page, 'top:left').boundingBox()
    const right = await ui(page, 'top:right').boundingBox()
    assert.ok(left.x + left.width < right.x && right.x + right.width <= width)
    const gap = (left.x + left.width + right.x) / 2
    assert.ok(await page.evaluate(x => document.elementFromPoint(x, 20) === document.querySelector('#root > canvas'), gap))
  }
  await button.click()
  await ui(page, 'tech:earthworks').click({ modifiers: ['Shift'] })
  await ui(page, 'tech:close').click()
  await button.getByText('Землеройные работы', { exact: true }).waitFor()
  await page.setViewportSize({ width: 240, height: 800 })
  await button.getByText(/^З.*…$/).waitFor()
  await button.getByText('0%', { exact: true }).waitFor()
  await page.setViewportSize({ width: 1280, height: 800 })
  await button.getByText('Землеройные работы', { exact: true }).waitFor()
}

async function production(page) {
  await loadSave(page, 'tools/smoke/productionExitSave.ts', 'Closed exits')
  await page.mouse.click(640, 400)
  const warning = ui(page, 'selection').getByText('Unit ready. Clear an exit beside this building.')
  await warning.waitFor()
  assert.ok(await warning.evaluate(element => {
    const box = element.getBoundingClientRect()
    const clip = element.closest('.kharos-ui-scroll').getBoundingClientRect()
    const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)
    return box.top >= clip.top && box.bottom <= clip.bottom && !!hit?.closest('[data-ui-id="selection"]')
  }), 'Игрок видит причину сразу после выбора, без прокрутки карточки')
  await page.getByRole('button', { name: 'Cancel order', exact: true }).click()
  await warning.waitFor({ state: 'hidden' })
  await ui(page, 'queue:0').waitFor({ state: 'hidden' })
}

async function desktop(page, listen) {
  await newGame(page)
  // Камера начинает в центре стартового MCV. Сначала рамка и контекстный приказ сопровождению.
  await page.mouse.move(545, 320)
  await page.mouse.down()
  await page.mouse.move(735, 383, { steps: 5 })
  await page.mouse.up()
  await ui(page, 'selection').waitFor()
  await page.keyboard.press('Control+1')
  await page.mouse.click(830, 420, { button: 'right' })
  await page.mouse.click(640, 425)
  await page.getByRole('button', { name: 'Deploy', exact: true }).waitFor()
  await page.keyboard.press('1')
  await page.getByRole('button', { name: 'Deploy', exact: true }).waitFor({ state: 'hidden' })
  await page.mouse.click(640, 425)
  await page.getByRole('button', { name: 'Deploy', exact: true }).click()
  await page.mouse.click(640, 400)
  await page.waitForFunction(() => document.querySelector('[data-ui-id="steps"]')?.textContent.includes('1/12'))
  await page.mouse.click(640, 425)
  await page.getByRole('button', { name: 'Builder', exact: true }).click()
  await page.waitForFunction(() => document.querySelector('[data-ui-id="steps"]')?.textContent.includes('2/12'))
  await page.screenshot({ path: `${output}/desktop.png` })
  await ui(page, 'menu').click()
  await page.keyboard.press('r')
  await ui(page, 'pause:resume').click()
  await ui(page, 'pause:resume').waitFor({ state: 'hidden' })
  assert.equal(await ui(page, 'tech:window').count(), 0)
  await ui(page, 'menu').click()
  // Настоящая транзакция успешно выполнила put, но отменена до commit.
  await page.evaluate(() => {
    const put = IDBObjectStore.prototype.put
    window.restoreSaveWrites = () => { IDBObjectStore.prototype.put = put }
    IDBObjectStore.prototype.put = function (...args) {
      const request = put.apply(this, args)
      if (this.name === 'saves' && typeof args[1] === 'string') request.addEventListener('success', () => this.transaction.abort())
      return request
    }
  })
  await ui(page, 'pause:exit').click()
  await page.getByText('Could not save the game', { exact: true }).waitFor()
  await page.evaluate(() => window.restoreSaveWrites())
  await ui(page, 'pause:exit').click()
  await ui(page, 'menu:main').waitFor()
  const slot = await page.evaluate(() => JSON.parse(localStorage.getItem('kharos.saves'))[0])
  assert.ok(slot.tick > 0)
  assert.equal(slot.seed, 177)
  // Новый контекст импортирует только хранилища. Живой SharedWorker исходного мира недоступен.
  const cold = await browser.newContext({ viewport: page.viewportSize(), locale: 'en-US', storageState: await page.context().storageState({ indexedDB: true }) })
  cold.on('page', listen)
  const resumed = await cold.newPage()
  await resumed.goto(url)
  await ui(resumed, 'loading:proceed').click()
  await ui(resumed, 'menu:resume').click()
  await resumed.waitForFunction(() => document.querySelector('[data-ui-id="steps"]')?.textContent.includes('2/12'))
  await ui(resumed, 'menu').click()
  await ui(resumed, 'pause:surrender').click()
  await ui(resumed, 'pause:surrender').click()
  await ui(resumed, 'play:defeat:again').click()
  await resumed.waitForFunction(() => document.querySelector('[data-ui-id="steps"]')?.textContent.includes('0/12'))
  await cold.close()
  // Портим только тестовую копию и проверяем, что продолжение не запускает автосохранение нового мира.
  await page.evaluate(id => new Promise((resolve, reject) => {
    const open = indexedDB.open('kharos')
    open.onsuccess = () => {
      const db = open.result
      const tx = db.transaction('saves', 'readwrite')
      tx.objectStore('saves').put(new Uint8Array([0]), id)
      tx.oncomplete = () => { db.close(); resolve() }
      tx.onabort = () => reject(tx.error)
    }
    open.onerror = () => reject(open.error)
  }), slot.id)
  await ui(page, 'menu:resume').click()
  await ui(page, 'play:reload').waitFor()
  await page.getByText('This is not a save file', { exact: true }).waitFor()
}

async function hybrid(page) {
  const start = await newGame(page, true)
  await page.touchscreen.tap(start.x, start.y)
  await ui(page, 'touch:clear').waitFor()
  await page.mouse.click(start.x, start.y)
  await ui(page, 'touch:clear').waitFor({ state: 'hidden' })
  await page.keyboard.press('Control+2')
  await ui(page, 'group:2').waitFor()
  await ui(page, 'menu').tap()
  await ui(page, 'pause:resume').tap()
  await ui(page, 'touch:tools').waitFor()
  await page.screenshot({ path: `${output}/hybrid.png` })
  await page.getByRole('button', { name: 'Deploy', exact: true }).tap()
  // На зерне 177 под MCV есть площадка, немного южнее — уступ. Визир и доступность кнопки следуют за местностью.
  const place = ui(page, 'mode:place')
  await place.waitFor()
  assert.equal(await place.getAttribute('aria-disabled'), 'false')
  const cdp = await page.context().newCDPSession(page)
  const pan = (type, y) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: y === undefined ? [] : [{ x: 510, y, id: 1 }] })
  await pan('touchStart', 410)
  await pan('touchMove', 314)
  await page.waitForFunction(() => document.querySelector('[data-ui-id="mode:place"]')?.getAttribute('aria-disabled') === 'true')
  await pan('touchMove', 410)
  await page.waitForFunction(() => document.querySelector('[data-ui-id="mode:place"]')?.getAttribute('aria-disabled') === 'false')
  // Палец остановился на площадке перед отпусканием, так что броска камеры нет.
  await page.waitForTimeout(300)
  await pan('touchEnd')
  await place.tap()
  await page.waitForFunction(() => document.querySelector('[data-ui-id="steps"]')?.textContent.includes('1/12'))
}

async function mobile(page) {
  const start = await newGame(page, true)
  await page.touchscreen.tap(start.x, start.y)
  await ui(page, 'touch:clear').waitFor()
  const cdp = await page.context().newCDPSession(page)
  const gesture = (type, points) => cdp.send('Input.dispatchTouchEvent', {
    type, touchPoints: points.map(([x, y], i) => ({ x, y, id: i + 1 })),
  })
  await gesture('touchStart', [[140, 320], [250, 320]])
  await gesture('touchMove', [[105, 320], [285, 320]])
  await gesture('touchEnd', [])
  await ui(page, 'touch:clear').waitFor()
  await ui(page, 'touch:groups').tap()
  await ui(page, 'group:1').tap()
  await ui(page, 'touch:groups').tap()
  await ui(page, 'touch:clear').tap()
  await ui(page, 'touch:groups').tap()
  await ui(page, 'group:1').tap()
  await ui(page, 'touch:clear').waitFor()
  await ui(page, 'touch:groups').tap()
  await page.screenshot({ path: `${output}/phone.png` })
  await page.setViewportSize({ width: 844, height: 390 })
  await ui(page, 'menu').tap()
  await ui(page, 'pause:resume').tap()
  await ui(page, 'pause:resume').waitFor({ state: 'hidden' })
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false)
  await page.screenshot({ path: `${output}/landscape.png` })
}

async function russianMobile(page) {
  const start = await newGame(page, true)
  assert.equal(await page.locator('html').getAttribute('lang'), 'ru')
  await page.touchscreen.tap(start.x, start.y)
  await page.getByRole('button', { name: 'Развернуть', exact: true }).tap()
  // Визир в середине поля над кнопкой размещения. Штаб появится на этом месте.
  await ui(page, 'mode').waitFor()
  const map = await ui(page, 'map-panel').boundingBox()
  const mode = await ui(page, 'mode').boundingBox()
  const baseY = Math.round((map.y + mode.y) / 2)
  await ui(page, 'mode:place').tap()
  await page.waitForFunction(() => document.querySelector('[data-ui-id="steps"]')?.textContent.includes('1/12'))
  await page.touchscreen.tap(start.x, baseY)
  await page.getByRole('button', { name: 'Строитель', exact: true }).tap()
  await page.waitForFunction(() => document.querySelector('[data-ui-id="steps"]')?.textContent.includes('2/12'))
  await ui(page, 'selection').getByText('Коснитесь карты, чтобы задать точку сбора.').waitFor()
  await page.touchscreen.tap(60, 390)
  await page.waitForFunction(() => {
    const text = document.querySelector('[data-ui-id="selection"]')?.innerText.replace(/\s+/g, ' ')
    return text?.includes('Готовые юниты идут к флагу. Коснитесь карты, чтобы перенести его.')
  })
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false)
  await page.screenshot({ path: `${output}/ru-mobile.png` })
}

// Интервал rAF включает ожидание кадра. Счётчик вызовов WebGL учитывает только вызовы игры.
async function profile(mode = 'sandbox') {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, locale: 'en-US' })
  try {
    await page.addInitScript(() => {
      let count = 0
      for (const name of ['drawArrays', 'drawElements', 'drawArraysInstanced', 'drawElementsInstanced']) {
        const original = WebGL2RenderingContext.prototype[name]
        WebGL2RenderingContext.prototype[name] = function (...args) { count++; return original.apply(this, args) }
      }
      window.readDraws = () => count
    })
    await page.goto(url + '/?' + mode)
    await ui(page, 'loading:proceed').click({ timeout: 60000 })
    await ui(page, 'menu').waitFor()
    const cdp = await page.context().newCDPSession(page)
    await cdp.send('Performance.enable')
    const metrics = async () => Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map(({name,value}) => [name,value]))
    // Даём стартовому снимку и атласам попасть в кадр перед выборкой.
    await page.waitForTimeout(2000)
    const before = await metrics()
    const frames = await page.evaluate(() => new Promise(resolve => {
      const gl = document.querySelector('#root > canvas').getContext('webgl2')
      const ext = gl.getExtension('WEBGL_debug_renderer_info')
      const gpu = ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER)
      const ms = []
      const draws = []
      let last = 0
      let previous = window.readDraws()
      const frame = now => {
        const current = window.readDraws()
        if (last) { ms.push(now - last); draws.push(current - previous) }
        previous = current
        last = now
        if (draws.length === 100) {
          ms.sort((a,b) => a-b)
          draws.sort((a,b) => a-b)
          resolve({ samples: draws.length, gpu, frameP50: ms[50], frameP95: ms[95], drawsP50: draws[50], drawsP95: draws[95] })
        } else requestAnimationFrame(frame)
      }
      requestAnimationFrame(frame)
    }))
    const after = await metrics()
    console.log(JSON.stringify({ mode, ...frames, taskSeconds: after.TaskDuration-before.TaskDuration, scriptSeconds: after.ScriptDuration-before.ScriptDuration, heapStart: before.JSHeapUsedSize, heapEnd: after.JSHeapUsedSize }))
  } finally { await page.context().close() }
}

// Отдельный проход, чтобы профилировщик аллокаций не влиял на замер частоты кадров.
async function memoryProfile() {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, locale: 'en-US' })
  try {
    await page.goto(url + '/?sandbox')
    await ui(page, 'loading:proceed').click({ timeout: 60000 })
    await ui(page, 'menu').waitFor()
    await page.waitForTimeout(2000)
    const cdp = await page.context().newCDPSession(page)
    const events = []
    cdp.on('Tracing.dataCollected', ({ value }) => {
      for (const event of value) {
        if (event.ph === 'X' && ['MinorGC', 'MajorGC'].includes(event.name)) events.push(event)
      }
    })
    await cdp.send('HeapProfiler.startSampling', {
      samplingInterval: 32768, includeObjectsCollectedByMajorGC: true, includeObjectsCollectedByMinorGC: true,
    })
    await cdp.send('Tracing.start', { categories: 'devtools.timeline', transferMode: 'ReportEvents' })
    const start = performance.now()
    await page.waitForTimeout(8000)
    const { profile } = await cdp.send('HeapProfiler.stopSampling')
    const elapsedSec = (performance.now() - start) / 1000
    const finished = new Promise(resolve => cdp.once('Tracing.tracingComplete', resolve))
    await cdp.send('Tracing.end')
    await finished
    const countBytes = node => node.selfSize + node.children.reduce((sum, child) => sum + countBytes(child), 0)
    const sampledBytes = countBytes(profile.head)
    const gc = Object.fromEntries(['MinorGC', 'MajorGC'].map(name => {
      const spans = events.filter(event => event.name === name)
      return [name, { count: spans.length, totalMs: spans.reduce((sum, event) => sum + event.dur / 1000, 0) }]
    }))
    console.log(JSON.stringify({ elapsedSec, sampledBytes, mibPerSecond: sampledBytes / 1048576 / elapsedSec, gc }))
  } finally { await page.context().close() }
}
