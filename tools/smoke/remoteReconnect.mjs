// Реальный сервер Bun, две личности в отдельных профилях Chromium и две вкладки первого игрока.
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createConnection, createServer as createTcpServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { chromium } from 'playwright-core'
import { createServer } from 'vite'

const dir = await mkdtemp(join(tmpdir(), 'kharos-reconnect-'))
const web = await createServer({ root: 'apps/web', server: { host: '127.0.0.1', port: 0 }, logLevel: 'error',
  plugins: [{ name: 'reconnect-page', configureServer(server) {
    server.middlewares.use('/reconnect', (_req, res) => { res.setHeader('content-type', 'text/html'); res.end('<title>Kharos</title>') })
  } }],
})
let browser, server, proxy
const links = new Set()
try {
  const settings = join(dir, 'settings.json')
  await writeFile(settings, JSON.stringify({ size: 128, port: 0, password: 'game', admin: 'editor', generator: { seed: 47 } }))
  server = Bun.spawn([process.execPath, resolve('apps/server/main.ts')], { cwd: dir, env: { ...process.env, PORT: '', SETTINGS: settings, SAVE: join(dir, 'world.kharos') }, stdin: 'pipe', stdout: 'pipe', stderr: 'inherit' })
  const endpoint = Promise.withResolvers()
  async function readLog() {
    let log = ''
    for await (const chunk of server.stdout) {
      log += new TextDecoder().decode(chunk)
      const port = /Kharos слушает ws:\/\/localhost:(\d+)/.exec(log)?.[1]
      if (port) endpoint.resolve('ws://127.0.0.1:' + port)
    }
    endpoint.reject(new Error('Сервер остановлен до подключения'))
  }
  void readLog()
  const gamePort = Number(new URL(await endpoint.promise).port)
  proxy = createTcpServer(client => {
    const upstream = createConnection(gamePort, '127.0.0.1')
    links.add(client)
    client.on('close', () => { links.delete(client); upstream.destroy() })
    upstream.on('close', () => client.destroy())
    for (const stream of [client, upstream]) stream.on('error', () => stream.destroy())
    client.pipe(upstream).pipe(client)
  })
  await new Promise(resolve => proxy.listen(0, '127.0.0.1', resolve))
  const address = 'ws://127.0.0.1:' + proxy.address().port
  await web.listen()
  const url = `http://127.0.0.1:${web.httpServer.address().port}/reconnect`
  browser = await chromium.launch({ executablePath: process.env.CHROME })
  const primary = await browser.newContext(), guest = await browser.newContext()
  const tab = async context => {
    const page = await context.newPage()
    await page.goto(url)
    await page.evaluate(async ({ root, address }) => {
      const { connect, PasswordRequired } = await import(`/@fs${root}/packages/client/src/net/connect.ts`)
      const { Owner, Unit } = await import(`/@fs${root}/packages/sim-ts/src/components.ts`)
      const { loadLang } = await import(`/@fs${root}/packages/i18n/src/index.ts`)
      await loadLang('ru')
      window.WebSocket = class extends WebSocket {
        constructor(...args) {
          super(...args)
          window.socketsOpened = (window.socketsOpened ?? 0) + 1
          this.addEventListener('message', ({ data }) => {
            if (window.cancelWelcome && typeof data === 'string' && JSON.parse(data).type === 'welcome') setTimeout(() => window.cancelWelcome?.abort(), 0)
          })
        }
      }
      window.login = async ({ name, lag = 0, password = 'game', slash = false, cancel = false }) => {
        const controller = new AbortController()
        if (cancel === 'before') controller.abort()
        else if (cancel) window.cancelWelcome = controller
        try {
          const session = await connect(address + (slash ? '/' : ''), lag, name, password, controller.signal)
          window.session = session
          window.units = () => {
            session.sim.advance(0)
            const own = []
            for (const [id, , owner] of session.sim.world.query(Unit, Owner)) if (owner.player === session.player) own.push(id)
            return own.sort((a, b) => a - b)
          }
          return session.player
        } catch (reason) {
          return reason instanceof PasswordRequired ? 'password' : reason.name === 'AbortError' ? reason.name : reason.message
        } finally { window.cancelWelcome = null }
      }
    }, { root: resolve('.'), address })
    return page
  }
  const wait = (page, predicate, arg) => page.waitForFunction(predicate, arg, { timeout: 5000 })
  const login = (page, options) => page.evaluate(options => window.login(options), options)
  const bob = await tab(guest), alice = await tab(primary)
  const bobId = await login(bob, { name: 'Борис' })
  const aliceId = await login(alice, { name: 'Алиса' })
  assert.equal(typeof bobId, 'number', String(bobId))
  assert.notEqual(aliceId, bobId)
  await wait(alice, () => window.units().length > 0)
  const units = await alice.evaluate(() => window.units())
  assert.equal(new Set(units).size, 6, 'У игрока шесть различных стартовых юнитов')
  const second = await tab(primary)
  assert.equal(await login(second, { name: 'Алиса' }), aliceId)
  await second.close()
  const box = { left: 3, top: 4, right: 12, bottom: 13 }
  await bob.evaluate(box => window.session.sim.view(box), box)
  await alice.evaluate(() => window.session.sim.say('/admin editor'))
  await wait(alice, () => window.session.sim.admin)
  const edit = async on => {
    await Bun.sleep(550)
    await alice.evaluate(() => window.session.sim.say('/editor'))
    await wait(alice, on => window.session.sim.editor === on, on)
  }
  await edit(true)
  await wait(alice, () => window.session.sim.views.length === 1)
  await edit(false)
  await edit(true)
  const repeatedView = await wait(alice, () => window.session.sim.views.length === 1).then(() => true, () => false)
  const online = () => bob.evaluate(id => window.session.sim.players.find(p => p.player === id)?.online, aliceId)
  assert.equal(await online(), true)
  // Сервер закрывает сокет через обычную операторскую команду. Та же идентичность входит снова.
  server.stdin.write('kick Алиса\n')
  await wait(bob, id => window.session.sim.players.some(p => p.player === id && !p.online), aliceId)
  await wait(alice, () => { try { window.session.sim.advance(0); return false } catch { return true } })
  assert.equal(await login(alice, { name: 'Алиса' }), aliceId)
  await wait(bob, id => window.session.sim.players.some(p => p.player === id && p.online), aliceId)
  await wait(alice, () => window.units().length > 0)
  assert.deepEqual(await alice.evaluate(() => window.units()), units)
  assert.equal(await alice.evaluate(() => window.session.sim.admin || window.session.sim.editor), false)
  // Рвём TCP без сообщения refused или закрывающего кадра WebSocket.
  const returning = [...links].at(-1)
  returning.destroy()
  await wait(bob, id => window.session.sim.players.some(p => p.player === id && !p.online), aliceId)
  await wait(alice, () => { try { window.session.sim.advance(0); return false } catch { return true } })
  assert.equal(await login(alice, { name: 'Алиса', password: '' }), aliceId)
  await wait(alice, () => window.units().length > 0)
  assert.deepEqual(await alice.evaluate(() => window.units()), units)
  // Так хранились адреса до нормализации, если игрок набрал только хост и порт.
  await alice.evaluate(address => {
    for (const key of ['kharos.ids', 'kharos.passwords']) {
      const entries = JSON.parse(localStorage.getItem(key))
      if (entries[address + '/']) { entries[address] = entries[address + '/']; delete entries[address + '/'] }
      localStorage.setItem(key, JSON.stringify(entries))
    }
  }, address)
  const alternate = await tab(primary)
  const slash = await login(alternate, { name: 'Алиса', slash: true, password: '' })
  await alternate.close()
  const probing = await browser.newContext()
  const probes = await tab(probing)
  // В старом профиле могли уже существовать две разные записи, одну из них надо исправить отдельно.
  await probes.evaluate(address => localStorage.setItem('kharos.passwords', JSON.stringify({ [address]: 'wrong', [address + '/']: 'game' })), address)
  const refused = await login(probes, { name: 'Гость', lag: 80, password: '' })
  assert.deepEqual(await probes.evaluate(() => JSON.parse(localStorage.getItem('kharos.passwords'))), { [address + '/']: 'game' })
  assert.equal(await login(probes, { name: 'Гость', lag: 80, cancel: true }), 'AbortError')
  await probes.waitForTimeout(140)
  const count = await probes.evaluate(() => window.socketsOpened)
  assert.equal(await login(probes, { name: 'Гость', cancel: 'before' }), 'AbortError')
  assert.equal(await probes.evaluate(() => window.socketsOpened), count)
  const remembersCancelled = await probes.evaluate(() => localStorage.getItem('kharos.ids') !== null)
  const report = { aliceId, bobId, units: units.length, slash, refused, remembersCancelled, repeatedView }
  console.log('Сетевые подключения', report)
  assert.deepEqual({ slash, refused, remembersCancelled, repeatedView }, { slash: aliceId, refused: 'password', remembersCancelled: false, repeatedView: true })
} finally {
  await browser?.close()
  for (const link of links) link.destroy()
  if (proxy) await new Promise(resolve => proxy.close(resolve))
  if (server) { server.stdin.write('stop\n'); await server.exited }
  await web.close()
  await rm(dir, { recursive: true, force: true })
}
