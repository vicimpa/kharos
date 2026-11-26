import assert from 'node:assert/strict'

// Ошибка выполнения модуля отклоняет обычный import() и не засоряет консоль сетевой ошибкой Chromium.
const rejectDictionary = route => route.fulfill({ contentType: 'text/javascript', body: 'throw new Error("Словарь недоступен")' })
const pick = (page, name) => page.getByText(name, { exact: true }).click()
const active = page => page.evaluate(() => [document.documentElement.lang, localStorage.getItem('kharos.lang')])

/** Завершаем старую загрузку после применения нового выбора. */
async function lateDictionary(page, pattern, older, newer, newerLang, fail) {
  let release
  const gate = new Promise(resolve => { release = resolve })
  await page.route(pattern, async route => {
    await gate
    if (fail) await rejectDictionary(route)
    else await route.continue()
  }, { times: 1 })
  const [request] = await Promise.all([page.waitForRequest(pattern), pick(page, older)])
  try {
    await pick(page, newer)
    await page.waitForFunction(lang => document.documentElement.lang === lang, newerLang)
  } finally {
    release()
  }
  // Наблюдаем выполнение того же модуля. Его отказ всё ещё должен обработать и запрос приложения.
  const loaded = await page.evaluate(async url => {
    const ok = await import(url).then(() => true, () => false)
    await new Promise(resolve => requestAnimationFrame(resolve))
    return ok
  }, request.url())
  assert.equal(loaded, !fail)
  assert.deepEqual(await active(page), [newerLang, newerLang])
}

export async function language(page) {
  await page.locator('[data-ui-id="loading:proceed"]').click()
  await page.locator('[data-ui-id="menu:settings"]').click()
  await lateDictionary(page, /\/assets\/de-[^/]+\.js$/, 'Deutsch', 'Français', 'fr', false)
  await lateDictionary(page, /\/assets\/es-[^/]+\.js$/, 'Español', 'English', 'en', true)
  assert.equal(await page.getByText('Could not switch to Español.').count(), 0)

  const unavailable = /\/assets\/pt-[^/]+\.js$/
  await page.route(unavailable, rejectDictionary, { times: 1 })
  const error = page.getByText('Could not switch to Português.', { exact: true })
  await pick(page, 'Português')
  await error.waitFor({ timeout: 5000 })
  assert.deepEqual(await active(page), ['en', 'en'])
  await pick(page, 'Français')
  await error.waitFor({ state: 'hidden' })
  await page.waitForFunction(() => document.documentElement.lang === 'fr')
  await page.reload()
  await page.waitForFunction(() => document.documentElement.lang === 'fr')
}
