/** Два сетевых игрока, потеря каталога сохранений, повтор остановки и возвращение в сохранённый мир. */
import assert from 'node:assert/strict'
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { decodeServer, PROTOCOL_VERSION, type ServerMessage } from '@kharos/session/protocol'
import { decodeSave } from '@kharos/session/save'

const dir = mkdtempSync(join(tmpdir(), 'kharos-server-smoke-'))
const settings = join(dir, 'settings.json')
const save = join(dir, 'world', 'save.kharos')
writeFileSync(settings, JSON.stringify({ size: 128, port: 0, generator: { seed: 47 } }))
const children: ChildProcessWithoutNullStreams[] = []
const sockets: WebSocket[] = []
let log = ''

async function until<T>(check: () => T | undefined, what: string): Promise<T> {
  const end = performance.now() + 10_000
  while (performance.now() < end) {
    const result = check()
    if (result !== undefined) return result
    await Bun.sleep(20)
  }
  throw new Error(`Не дождались: ${what}\n${log}`)
}

async function start() {
  log = ''
  const server = spawn(process.execPath, [new URL('../../apps/server/main.ts', import.meta.url).pathname], {
    cwd: dir, env: { ...process.env, PORT: '', SETTINGS: settings, SAVE: save },
  })
  children.push(server)
  for (const stream of [server.stdout, server.stderr]) stream.on('data', chunk => { log += chunk.toString() })
  const port = await until(() => /Kharos слушает ws:\/\/localhost:(\d+)/.exec(log)?.[1], 'порт сервера')
  return { server, port }
}

async function connect(port: string, name: string, id = '') {
  const query = new URLSearchParams({ name, id, version: String(PROTOCOL_VERSION) })
  const socket = new WebSocket(`ws://127.0.0.1:${port}/?${query}`)
  sockets.push(socket)
  socket.binaryType = 'arraybuffer'
  const messages: ServerMessage[] = []
  socket.onmessage = event => messages.push(decodeServer(event.data))
  const welcome = await until(() => messages.find(m => m.type === 'welcome'), 'вход игрока')
  await until(() => messages.find(m => m.type === 'delta'), 'первый снимок мира')
  return { welcome, socket, messages }
}

try {
  const first = await start()
  const a = await connect(first.port, 'первый')
  const b = await connect(first.port, 'второй')
  assert.notEqual(a.welcome.player, b.welcome.player)
  assert.ok(a.welcome.id && b.welcome.id)
  const news = a.messages.find(m => m.type === 'delta')!
  const unit = news.set.find(([, data]) => 'Unit' in data && (data.Unit as { type: string }).type === 'mcv')?.[0]
  assert.ok(unit !== undefined)
  a.socket.send(JSON.stringify({ type: 'command', command: { type: 'scuttle', units: [unit] } }))
  await until(() => a.messages.find(m => m.type === 'delta' && m.remove.includes(unit)), 'исполнение приказа')
  // Каталог пока отсутствует. Ошибка записи должна оставить оператору живой сервер для повтора.
  first.server.stdin.write('stop\n')
  await until(() => log.includes('мир не сохранён') || undefined, 'ошибка записи')
  assert.equal(first.server.exitCode, null)
  assert.ok(!log.includes('мир сохранён в'))
  mkdirSync(join(dir, 'world'))
  first.server.stdin.write('stop\n')
  await until(() => first.server.exitCode ?? undefined, 'штатная остановка')
  assert.equal(first.server.exitCode, 0)
  const { save: stored } = await decodeSave(readFileSync(save))
  assert.ok(stored.tick > 0)
  assert.ok(!stored.world.entities.some(([id]) => id === unit))
  const next = await start()
  const back = await connect(next.port, 'первый', a.welcome.id)
  assert.equal(back.welcome.player, a.welcome.player)
  assert.ok(back.messages.some(m => m.type === 'delta' && m.tick >= stored.tick))
  assert.ok(back.messages.some(m => m.type === 'players' && m.players.some(p => p.player === b.welcome.player && !p.online)))
  const initial = back.messages.find(m => m.type === 'delta')!
  const nextUnit = initial.set.find(([, data]) => 'Unit' in data && (data.Owner as { player: number })?.player === back.welcome.player)?.[0]
  assert.ok(nextUnit !== undefined)
  let ordered = false
  back.socket.addEventListener('message', ({ data }) => {
    const message = decodeServer(data)
    if (!ordered && message.type === 'delta') {
      ordered = true
      back.socket.send(JSON.stringify({ type: 'command', command: { type: 'scuttle', units: [nextUnit] } }))
      back.socket.send(JSON.stringify({ type: 'chat', text: 'приказ принят до save' }))
    }
    // Эхо чата подтверждает, что сервер уже принял предыдущий приказ того же WebSocket.
    if (message.type === 'chat' && message.lines.some(line => line.text === 'приказ принят до save')) next.server.stdin.write('save\n')
  })
  await until(() => log.includes('Мир сохранён в') || undefined, 'ручной контрольный снимок')
  const checkpoint = await decodeSave(readFileSync(save))
  assert.ok(!checkpoint.save.world.entities.some(([id]) => id === nextUnit), 'Ручной снимок пропустил уже принятый приказ')
  next.server.stdin.write('stop\n')
  await until(() => next.server.exitCode ?? undefined, 'остановка восстановленного сервера')
  assert.equal(next.server.exitCode, 0)
  console.log(`OK server-lifecycle: 2 игрока, приказ, ошибка записи, повтор, тик ${stored.tick}, вход после перезапуска, ручной снимок после принятого приказа`)
} finally {
  for (const socket of sockets) socket.close()
  for (const child of children) if (child.exitCode === null && child.signalCode === null) {
    const exited = new Promise(resolve => child.once('exit', resolve))
    child.kill('SIGKILL')
    await exited
  }
  rmSync(dir, { recursive: true, force: true })
}
