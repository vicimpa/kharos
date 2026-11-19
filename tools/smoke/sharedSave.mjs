// Два документа пишут в настоящую IndexedDB. Профиль временный и переживает перезапуск Chromium.
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { chromium } from 'playwright-core'
import { createServer } from 'vite'

const profile = await mkdtemp(join(tmpdir(), 'kharos-shared-save-'))
const server = await createServer({ root: 'apps/web', server: { host: '127.0.0.1', port: 0 }, logLevel: 'error' })
let context
try {
  await server.listen()
  const url = `http://127.0.0.1:${server.httpServer.address().port}/shared-save`
  const launch = async () => {
    context = await chromium.launchPersistentContext(profile, { executablePath: process.env.CHROME })
    await context.route(url, route => route.fulfill({ contentType: 'text/html', body: '<title>Kharos</title>' }))
  }
  const joinSlot = async id => {
    const page = await context.newPage()
    await page.goto(url)
    const slot = await page.evaluate(async ({ root, id }) => {
      const storage = await import(`/@fs${root}/packages/client/src/game/storage.ts`)
      const { openLocalTransport } = await import(`/@fs${root}/packages/host/src/port.ts`)
      const { DEFAULT_SETTINGS } = await import(`/@fs${root}/packages/shared/src/settings.ts`)
      const slot = id || storage.createSlot('Общий слот', 96, 7).id
      const save = await storage.loadSave(slot)
      function waitForReply() {
        const reply = Promise.withResolvers()
        const timer = setTimeout(() => reply.reject(new Error('Хост не ответил на запрос снимка или входа')), 15_000)
        return { ...reply, promise: reply.promise.finally(() => clearTimeout(timer)) }
      }
      const welcome = waitForReply()
      let pending, held
      const { port } = openLocalTransport('kharos-play-' + slot, reason => (pending ?? welcome).reject(new Error(reason)))
      port.onmessage = ({ data }) => {
        if (typeof data === 'string' && JSON.parse(data).type === 'welcome') welcome.resolve()
        if (data?.requested) { held = data; pending.resolve(data); pending = undefined }
      }
      const version = notice => ({ tick: notice.save.tick, revision: notice.revision })
      window.saveProbe = {
        async request(tick) {
          if (tick !== undefined) port.postMessage({ type: 'reload', save: { ...held.save, tick } })
          pending = waitForReply()
          port.postMessage({ type: 'save' })
          return version(await pending.promise)
        },
        write: () => storage.storeSave(slot, held.save, held.revision),
        remove: () => storage.deleteSave(slot),
        load: () => storage.loadSave(slot),
        entry: () => storage.listSaves().find(item => item.id === slot),
        async read() {
          const bytes = await storage.loadSave(slot)
          const entry = storage.listSaves().find(item => item.id === slot)
          return { tick: bytes?.tick, indexTick: entry.tick, revision: entry.revision }
        },
      }
      port.postMessage({ type: 'start', options: { generator: { ...DEFAULT_SETTINGS.generator, seed: 7 }, size: 96 }, mode: 'play', battle: DEFAULT_SETTINGS.battle, save })
      await welcome.promise
      return slot
    }, { root: resolve('.'), id })
    return { page, slot }
  }
  const snapshot = (page, tick) => page.evaluate(tick => window.saveProbe.request(tick), tick)
  const write = page => page.evaluate(() => window.saveProbe.write())
  const read = page => page.evaluate(() => window.saveProbe.read())
  const check = async (page, expected) => assert.deepEqual(await read(page), { ...expected, indexTick: expected.tick })

  await launch()
  const { page: a, slot } = await joinSlot()
  const { page: b } = await joinSlot(slot)
  const early = await snapshot(a)
  await snapshot(b)
  const newer = await snapshot(b, 400)
  assert.equal(early.revision.host, newer.revision.host)
  assert.ok(newer.tick >= 400 && newer.revision.sequence > early.revision.sequence)
  // После записи файла и отказа localStorage повтор той же ревизии должен восстановить индекс.
  await b.evaluate(() => {
    const original = Storage.prototype.setItem
    Storage.prototype.setItem = function (key, value) {
      if (key === 'kharos.saves') throw new DOMException('Заполнен индекс', 'QuotaExceededError')
      return original.call(this, key, value)
    }
    window.restoreIndex = () => { Storage.prototype.setItem = original }
  })
  await assert.rejects(write(b))
  const partial = await read(a)
  assert.equal(partial.tick, newer.tick)
  assert.notEqual(partial.indexTick, newer.tick)
  await b.evaluate(() => window.restoreIndex())
  await write(b)
  await write(a)
  await check(a, newer)
  await check(b, newer)

  const rewind = await snapshot(b, 2)
  assert.ok(rewind.tick < newer.tick && rewind.revision.sequence > newer.revision.sequence)
  await write(b)
  await check(a, rewind)
  await context.close()

  await launch()
  const { page: reopened } = await joinSlot(slot)
  await check(reopened, rewind)
  const fresh = await snapshot(reopened)
  assert.notEqual(fresh.revision.host, rewind.revision.host)
  assert.ok(fresh.revision.sequence < rewind.revision.sequence && fresh.tick > rewind.tick)
  await write(reopened)
  await check(reopened, fresh)
  // В одной вкладке сжимается снимок. Вторая успевает удалить файл, но не может завершить правку индекса.
  const { page: other } = await joinSlot(slot)
  await snapshot(other)
  await other.evaluate(() => {
    const original = Response.prototype.arrayBuffer
    Response.prototype.arrayBuffer = async function () {
      Response.prototype.arrayBuffer = original
      const bytes = await original.call(this)
      await new Promise(resolve => { window.resumeWrite = resolve })
      return bytes
    }
  })
  const delayed = write(other)
  await other.waitForFunction(() => typeof window.resumeWrite === 'function')
  await reopened.evaluate(slot => {
    const original = Storage.prototype.setItem
    Storage.prototype.setItem = function (key, value) {
      if (key === 'kharos.saves' && !JSON.parse(value).some(item => item.id === slot)) {
        Storage.prototype.setItem = original
        throw new DOMException('Индекс временно недоступен', 'QuotaExceededError')
      }
      return original.call(this, key, value)
    }
  }, slot)
  await assert.rejects(reopened.evaluate(() => window.saveProbe.remove()))
  assert.equal((await other.evaluate(() => window.saveProbe.entry())).deleting, true)
  await other.evaluate(() => window.resumeWrite())
  await delayed
  await assert.rejects(other.evaluate(() => window.saveProbe.load()))
  await reopened.reload()
  await reopened.evaluate(async ({ root, slot }) => {
    const { deleteSave, listSaves } = await import(`/@fs${root}/packages/client/src/game/storage.ts`)
    if (!listSaves().find(item => item.id === slot)?.deleting) throw new Error('Потерян маркер удаления')
    await deleteSave(slot)
  }, { root: resolve('.'), slot })
  await write(other)
  assert.equal(await other.evaluate(() => window.saveProbe.entry()), undefined)
  assert.equal(await other.evaluate(() => window.saveProbe.load()), null)
  console.log('OK IndexedDB, два документа и два запуска Chromium', [early, newer, rewind, fresh].map(({ tick, revision }) => ({ tick, sequence: revision.sequence })))
} finally {
  await context?.close()
  await server.close()
  await rm(profile, { recursive: true, force: true })
}
