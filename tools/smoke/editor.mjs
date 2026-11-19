// Проверка сохранения во время правки, повторного открытия и отказа в записи списка слотов.
import assert from 'node:assert/strict'

export async function editor(page) {
  const ui = id => page.locator(`[data-ui-id="${id}"]`)
  await ui('loading:proceed').tap()
  await ui('menu:saves').tap()
  await ui('menu:saves:new').tap()
  await ui('menu:world:edit').tap()
  await ui('editor:save').waitFor()
  await page.getByRole('button', { name: '+', exact: true }).tap()
  // Задерживаем только чтение сжатого снимка. Пока снимок A готовится к записи, вводим правку B.
  await page.evaluate(() => {
    const original = Response.prototype.arrayBuffer
    Response.prototype.arrayBuffer = async function () {
      Response.prototype.arrayBuffer = original
      const bytes = await original.call(this)
      await new Promise(resolve => { window.releaseSnapshot = resolve })
      return bytes
    }
  })
  await ui('editor:save').tap()
  await page.waitForFunction(() => typeof window.releaseSnapshot === 'function')
  await page.waitForFunction(() => document.querySelector('[data-ui-id="editor:save"]')?.getAttribute('aria-disabled') === 'true')
  await ui('editor:credits').fill('173')
  await ui('editor:credits').press('Enter')
  await page.evaluate(() => window.releaseSnapshot())
  await page.waitForFunction(() => document.querySelector('[data-ui-id="editor:save"]')?.getAttribute('aria-disabled') === 'false')
  assert.match(await ui('editor:save').innerText(), /•/, 'Правка, сделанная во время записи, должна оставаться несохранённой')
  await ui('editor:exit').tap()
  await ui('editor:exit').filter({ hasText: /\?/ }).waitFor()
  await ui('editor:save').tap()
  await page.waitForFunction(() => !document.querySelector('[data-ui-id="editor:save"]')?.textContent.includes('•'))
  await ui('editor:exit').tap()
  await ui('menu:saves').tap()
  const id = await page.evaluate(() => JSON.parse(localStorage.getItem('kharos.saves'))[0].id)
  await ui(`save:${id}:editor`).tap()
  // В редакторе может быть выбран нейтральный игрок. Нужен первый созданный.
  await ui('editor:player:1').tap()
  assert.equal(await ui('editor:credits').inputValue(), '173')
  await ui('editor:exit').tap()
  await ui('menu:saves').tap()

  // Проверяем только временный профиль данного сценария.
  await page.evaluate(() => {
    const set = Storage.prototype.setItem
    window.restoreIndexWrites = () => { Storage.prototype.setItem = set }
    Storage.prototype.setItem = function (key, value) {
      if (key === 'kharos.saves') throw new DOMException('Тест записи индекса', 'QuotaExceededError')
      return set.call(this, key, value)
    }
  })
  await ui(`save:${id}:rename`).tap()
  await ui(`save:${id}:name`).fill('renamed')
  await ui(`save:${id}:name`).press('Enter')
  await ui('menu:saves').getByText(/could not save|save failed|failed to save/i).waitFor()
  await ui(`save:${id}:remove`).tap()
  await ui(`save:${id}:sure`).tap()
  assert.ok(await ui(`save:${id}:play`).isVisible())
  const [slot] = await page.evaluate(() => JSON.parse(localStorage.getItem('kharos.saves')))
  assert.equal(slot.id, id)
  assert.notEqual(slot.name, 'renamed')
  // Запрос удаления проходит, но IndexedDB откатывает транзакцию до фиксации.
  await page.evaluate(id => {
    window.restoreIndexWrites()
    const original = IDBObjectStore.prototype.delete
    IDBObjectStore.prototype.delete = function (key) {
      const request = original.call(this, key)
      if (this.name === 'saves' && key === id) request.addEventListener('success', () => {
        IDBObjectStore.prototype.delete = original
        this.transaction.abort()
        window.abortedSlot = id
      })
      return request
    }
    localStorage.setItem(`kharos.camera.${id}`, JSON.stringify({ x: 2, y: 1, zoom: 10 }))
  }, id)
  await ui(`save:${id}:sure`).tap()
  await page.waitForFunction(id => window.abortedSlot === id && !JSON.parse(localStorage.getItem('kharos.saves')).find(slot => slot.id === id)?.deleting, id)
  assert.ok(await page.evaluate(id => !!localStorage.getItem(`kharos.camera.${id}`), id))
  await ui(`save:${id}:editor`).tap()
  await ui('editor:player:1').tap()
  assert.equal(await ui('editor:credits').inputValue(), '173')
  await ui('editor:exit').tap()
  await ui('menu:saves').tap()
  // Первая запись нового слота успешна, затем индекс недоступен и при записи метаданных, и при откате.
  await page.evaluate(() => {
    window.restoreIndexWrites()
    const set = Storage.prototype.setItem
    let created = false
    Storage.prototype.setItem = function (key, value) {
      if (key === 'kharos.saves') {
        if (created) throw new DOMException('Тест записи индекса', 'QuotaExceededError')
        created = true
      }
      return set.call(this, key, value)
    }
  })
  await ui('menu:saves:new').tap()
  await ui('menu:world:edit').tap()
  await ui('menu:world').getByText(/could not save/i).waitFor()
  await ui('menu:world:back').tap()
  await ui(`save:${id}:play`).waitFor()
  await page.evaluate(() => window.restoreIndexWrites())
  await ui(`save:${id}:remove`).tap()
  await ui(`save:${id}:sure`).tap()
  await ui(`save:${id}:play`).waitFor({ state: 'detached' })
  const deleted = await page.evaluate(async id => {
    const db = await new Promise((resolve, reject) => {
      const open = indexedDB.open('kharos', 1)
      open.onsuccess = () => resolve(open.result)
      open.onerror = () => reject(open.error)
    })
    try {
      const request = db.transaction('saves').objectStore('saves').get(id)
      const bytes = await new Promise((resolve, reject) => {
        request.onsuccess = () => resolve(request.result)
        request.onerror = () => reject(request.error)
      })
      return bytes === undefined && localStorage.getItem(`kharos.camera.${id}`) === null
    } finally { db.close() }
  }, id)
  assert.ok(deleted)
}
