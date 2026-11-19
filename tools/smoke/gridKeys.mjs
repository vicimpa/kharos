// Проверяет назначение клавиши в штатном меню и обработку этой клавиши настоящим HUD партии.
import assert from 'node:assert/strict'

export async function gridKeys(page) {
  const ui = id => page.locator(`[data-ui-id="${id}"]`)
  await ui('loading:proceed').click()
  await ui('menu:settings').click()
  await ui('settings:gridKeys').click()
  // Развёртывание MCV стоит в левой нижней ячейке. Назначаем ей свободную Q.
  await ui('settings:key:8').click()
  await ui('settings:bind:0').click()
  await ui('settings:key:8').filter({ hasText: /^Q$/ }).waitFor()
  await page.reload()
  await ui('loading:proceed').click()
  assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('kharos.prefs')).gridKeys[8]), 'KeyQ')
  await ui('menu:new').click()
  await ui('menu:new:seed').fill('177')
  await ui('menu:new:seed').press('Enter')
  await ui('menu:new:size:0').click()
  await ui('menu:new:start').click()
  await ui('steps').waitFor()
  await page.mouse.click(640, 425)
  await ui('cell:8').filter({ hasText: /Deploy/ }).waitFor()
  assert.match(await ui('cell:8').innerText(), /Q/)
  await page.keyboard.press('b')
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
  assert.equal(await ui('mode:cancel').count(), 0)
  await page.keyboard.press('q')
  await ui('mode:cancel').waitFor()
  await page.mouse.click(640, 400)
  await page.waitForFunction(() => document.querySelector('[data-ui-id="steps"]')?.textContent.includes('1/12'))
}
