// Настоящий файл старой версии проходит через редактор браузера, выделенный сервер и обычную команду save.
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { chromium } from 'playwright-core'
import { createServer } from 'vite'
import { decodeSave, readJson } from '@kharos/protocol/save'

const dir = await mkdtemp(join(tmpdir(), 'kharos-file-'))
const file = join(dir, 'world.kharos')
const source = Buffer.from(await readFile('packages/tests/fixtures/legacy-v22.b64', 'utf8'), 'base64')
const original = await decodeSave(source)
const http = await createServer({ root: 'apps/web', server: { host: '127.0.0.1', port: 0 }, logLevel: 'error' })
let browser, server
try {
  await http.listen()
  browser = await chromium.launch({ executablePath: process.env.CHROME, args: ['--enable-unsafe-swiftshader'] })
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } })
  const ui = id => page.locator(`[data-ui-id="${id}"]`)
  await page.goto(`http://127.0.0.1:${http.httpServer.address().port}`)
  await ui('loading:proceed').click()
  await ui('menu:saves').click()
  const chooser = page.waitForEvent('filechooser')
  await ui('menu:saves:edit').click()
  await (await chooser).setFiles({ name: 'legacy.kharos', mimeType: 'application/octet-stream', buffer: source })
  await ui('editor:player:1').click()
  assert.equal(await ui('editor:credits').inputValue(), '1600')
  await ui('editor:credits').fill('1771')
  await ui('editor:credits').press('Enter')
  const download = page.waitForEvent('download', { timeout: 6000 })
  await ui('editor:save').click()
  await (await download).saveAs(file)
  const edited = await decodeSave(await readFile(file))
  const player = edited.save.world.entities.map(([, data]) => data.Player).find(p => p?.id === 1)
  assert.equal(player.credits, 1771)
  for (const tag of ['LAND', 'NAME', 'HOST', 'NOTE']) assert.deepEqual(edited.sections.get(tag), original.sections.get(tag), tag)
  await browser.close()
  browser = undefined

  const config = join(dir, 'settings.json')
  await writeFile(config, JSON.stringify({ port: 0, size: 128, generator: { seed: 9 } }))
  server = Bun.spawn([process.execPath, resolve('apps/server/main.ts')], { cwd: dir, env: { ...process.env, PORT: '', SETTINGS: config, SAVE: file }, stdin: 'pipe', stdout: 'pipe', stderr: 'inherit' })
  let log = ''
  const readLog = (async () => { for await (const chunk of server.stdout) log += new TextDecoder().decode(chunk) })()
  async function waitFor(mark) {
    const end = Date.now() + 8000
    while (!log.includes(mark) && Date.now() < end && server.exitCode === null) await Bun.sleep(20)
    assert.ok(log.includes(mark), log)
  }
  await waitFor('Kharos слушает')
  assert.ok(log.includes('мир загружен из'))
  server.stdin.write('credits 1 1991\nsave\n')
  await waitFor('Мир сохранён в')
  const stored = await decodeSave(await readFile(file))
  assert.equal(stored.save.world.entities.map(([, data]) => data.Player).find(p => p?.id === 1).credits, 1991)
  assert.equal(stored.save.height, 48)
  for (const tag of ['LAND', 'NAME', 'NOTE']) assert.deepEqual(stored.sections.get(tag), original.sections.get(tag), tag)
  assert.deepEqual(readJson(stored.sections.get('HOST')), readJson(original.sections.get('HOST')))
  console.log('OK KHRS 22 → редактор → сервер, 96×48, земля, кредиты, HOST, NAME, бинарный раздел')
  await stopServer()
  await readLog
} finally {
  await browser?.close()
  if (server && server.exitCode === null) await stopServer()
  await http.close()
  await rm(dir, { recursive: true, force: true })
}
async function stopServer() { server.stdin.write('stop\n'); assert.equal(await server.exited, 0) }
