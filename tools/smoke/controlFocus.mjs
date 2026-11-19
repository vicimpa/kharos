import assert from 'node:assert/strict'

/** Мышь, палец и клавиатура действуют в одной партии. Команды наблюдаем непосредственно на порту хоста. */
export async function controlFocus(page, newGame) {
  const ui = id => page.locator(`[data-ui-id="${id}"]`)
  await page.evaluate(() => {
    window.controlOrders = []
    const send = MessagePort.prototype.postMessage
    MessagePort.prototype.postMessage = function (message, ...rest) {
      if (typeof message === 'string') {
        const command = JSON.parse(message).command
        if (command) window.controlOrders.push(command.type)
      }
      return send.call(this, message, ...rest)
    }
  })
  const start = await newGame(page, true)
  await page.touchscreen.tap(start.x, start.y)
  await ui('cell:8').waitFor()
  await page.keyboard.press('Control+2')
  await ui('touch:groups').tap()
  await ui('group:2').waitFor()
  await ui('touch:groups').tap()

  const cdp = await page.context().newCDPSession(page)
  // Playwright удерживает фокус страницы даже при переключении вкладок. Здесь нужен настоящий blur.
  await cdp.send('Emulation.setFocusEmulationEnabled', { enabled: false })
  const other = await page.context().newPage()
  const otherCdp = await page.context().newCDPSession(other)
  await otherCdp.send('Emulation.setFocusEmulationEnabled', { enabled: false })
  await page.bringToFront()
  await page.waitForFunction(() => document.hasFocus(), undefined, { polling: 50 })
  await page.evaluate(() => {
    window.focusEvents = []
    for (const type of ['blur', 'focus']) window.addEventListener(type, () => window.focusEvents.push(type))
  })
  const menu = await ui('menu').boundingBox()
  await page.mouse.move(menu.x + menu.width / 2, menu.y + menu.height / 2)
  await page.mouse.down()
  await other.bringToFront()
  await page.waitForFunction(() => window.focusEvents.includes('blur'), undefined, { polling: 50 })
  await page.bringToFront()
  await page.waitForFunction(() => window.focusEvents.at(-1) === 'focus', undefined, { polling: 50 })
  await page.mouse.up()
  await page.waitForTimeout(300)
  const staleClick = await ui('pause:resume').isVisible()
  assert.deepEqual(await page.evaluate(() => window.focusEvents.slice(-2)), ['blur', 'focus'])
  await other.close()
  if (!staleClick) {
    await ui('menu').focus()
    await page.keyboard.press('Enter')
  }
  await ui('pause:resume').click()

  await page.touchscreen.tap(start.x, start.y)
  await ui('touch:ping').tap()
  await page.keyboard.press('Escape')
  await page.waitForTimeout(200)
  const keptSelection = await ui('touch:clear').isVisible()
  await page.touchscreen.tap(start.x, start.y)
  await page.keyboard.press('2')
  await ui('cell:8').waitFor()
  const ping = await page.evaluate(() => window.controlOrders.includes('ping'))

  await ui('cell:8').tap()
  await ui('mode:cancel').waitFor()
  assert.equal(await ui('cell:9').count(), 0)
  await page.keyboard.press('n')
  await page.waitForTimeout(250)
  await page.keyboard.press('t')
  await page.waitForTimeout(250)
  const scuttle = await page.evaluate(() => window.controlOrders.includes('scuttle'))
  assert.deepEqual({ staleClick, ping, scuttle, keptSelection }, { staleClick: false, ping: false, scuttle: false, keptSelection: true })
  await page.keyboard.press('Escape')
  await ui('cell:8').waitFor()

  // Наводим действующую базу пальцем, заказываем строителя и выделяем смешанный отряд рамкой мыши.
  await ui('cell:8').tap()
  await ui('mode:place').tap()
  await page.waitForFunction(() => document.querySelector('[data-ui-id="steps"]')?.textContent.includes('1/12'))
  await page.mouse.click(start.x, start.y)
  await page.getByRole('button', { name: 'Builder', exact: true }).click()
  await page.waitForFunction(() => document.querySelector('[data-ui-id="steps"]')?.textContent.includes('2/12'))
  await page.mouse.move(350, 240)
  await page.mouse.down()
  await page.mouse.move(700, 500, { steps: 6 })
  await page.mouse.up()
  await ui('unit:builder').waitFor()
  await page.keyboard.press('Control+3')
  await ui('unit:builder').tap()
  await page.getByRole('button', { name: 'Economy', exact: true }).tap()
  await page.getByRole('button', { name: 'Power Plant', exact: true }).tap()
  await ui('mode:place').waitFor()
  await page.keyboard.press('Escape')
  await ui('mode:place').waitFor({ state: 'hidden' })
  assert.equal(await page.evaluate(() => window.controlOrders.includes('build')), false)
  // Сохранённая ранее группа возвращает отряд целиком, после одного строителя снова доступны плитки состава.
  await page.keyboard.press('3')
  await ui('unit:builder').waitFor()
  assert.ok(await ui('info:units').locator('button').count() > 1)
}
