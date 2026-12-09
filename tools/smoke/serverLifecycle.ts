/** Два сетевых игрока, потеря каталога сохранений, повтор остановки и возвращение в сохранённый мир. */
import assert from 'node:assert/strict'
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { decodeServer, PROTOCOL_VERSION, type ServerMessage } from '@kharos/session/protocol'
import { decodeSave } from '@kharos/session/save'

const countArg = process.argv.find(arg => arg.startsWith('--autosave='))
const autosaves = countArg ? Number(countArg.slice('--autosave='.length)) : Number(process.argv.includes('--autosave'))
if (countArg && (!Number.isSafeInteger(autosaves) || autosaves < 1)) {
  throw new Error('Для --autosave=N укажите целое число N больше нуля')
}

const dir = mkdtempSync(join(tmpdir(), 'kharos-server-smoke-'))
const settings = join(dir, 'settings.json')
const save = join(dir, 'world', 'save.kharos')
const timer = process.argv.includes('--interval') ? 'interval' : undefined
writeFileSync(settings, JSON.stringify({ size: 128, port: 0, timer, generator: { seed: 47 } }))
const children: ChildProcessWithoutNullStreams[] = []
const sockets: WebSocket[] = []
let log = ''

async function until<T>(check: () => T | undefined, what: string, timeout = 10_000): Promise<T> {
  const end = performance.now() + timeout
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
  const afterFailure = a.messages.length
  // В пути ещё может быть кадр последнего шага перед остановкой.
  await until(() => a.messages.slice(afterFailure).filter(m => m.type === 'delta')[1], 'возобновление тиков после ошибки')
  mkdirSync(join(dir, 'world'))
  first.server.stdin.write('stop\n')
  await until(() => first.server.exitCode ?? undefined, 'штатная остановка')
  assert.equal(first.server.exitCode, 0)
  const { save: stored } = await decodeSave(readFileSync(save))
  assert.ok(stored.tick > 0)
  assert.ok(!stored.world.entities.some(([id]) => id === unit))
  let previousWrite = statSync(save).mtimeMs
  const next = await start()
  const back = await connect(next.port, 'первый', a.welcome.id)
  assert.equal(back.welcome.player, a.welcome.player)
  assert.ok(back.messages.some(m => m.type === 'delta' && m.tick >= stored.tick))
  assert.ok(back.messages.some(m => m.type === 'players' && m.players.some(p => p.player === b.welcome.player && !p.online)))
  const initial = back.messages.find(m => m.type === 'delta')!
  const nextUnit = initial.set.find(([, data]) => 'Unit' in data && (data.Owner as { player: number })?.player === back.welcome.player)?.[0]
  assert.ok(nextUnit !== undefined)
  let previousTick = initial.tick
  for (let i = 1; i <= autosaves; i++) {
    previousWrite = await until(() => {
      const written = statSync(save).mtimeMs
      return written === previousWrite ? undefined : written
    }, `периодическая запись мира №${i}`, 45_000)
    const { save: periodic } = await decodeSave(readFileSync(save))
    assert.ok(periodic.tick > previousTick)
    assert.ok(periodic.world.entities.some(([id]) => id === nextUnit))
    assert.ok(!periodic.world.entities.some(([id]) => id === unit))
    console.log(`OK autosave ${i}/${autosaves}: тик ${previousTick} → ${periodic.tick}`)
    previousTick = periodic.tick
  }
  // Эхо подтверждает, что сервер уже принял предыдущий приказ того же WebSocket.
  function orderBefore(socket: WebSocket, id: number, command: 'save' | 'stop') {
    const text = `приказ принят до ${command}`
    let ordered = false
    socket.addEventListener('message', function receive({ data }) {
      const message = decodeServer(data)
      if (!ordered && message.type === 'delta') {
        ordered = true
        socket.send(JSON.stringify({ type: 'command', command: { type: 'scuttle', units: [id] } }))
        socket.send(JSON.stringify({ type: 'chat', text }))
      }
      if (message.type === 'chat' && message.lines.some(line => line.text === text)) {
        socket.removeEventListener('message', receive)
        next.server.stdin.write(command + '\n')
      }
    })
  }
  orderBefore(back.socket, nextUnit, 'save')
  await until(() => log.includes('Мир сохранён в') || undefined, 'ручной контрольный снимок')
  const checkpoint = await decodeSave(readFileSync(save))
  assert.ok(checkpoint.save.tick > previousTick)
  assert.ok(!checkpoint.save.world.entities.some(([id]) => id === nextUnit), 'Ручной снимок пропустил уже принятый приказ')
  const other = await connect(next.port, 'второй', b.welcome.id)
  const lastUnit = other.messages.find(m => m.type === 'delta')!.set.find(([, data]) =>
    'Unit' in data && (data.Owner as { player: number })?.player === b.welcome.player)?.[0]
  assert.ok(lastUnit !== undefined)
  assert.ok(checkpoint.save.world.entities.some(([id]) => id === lastUnit))
  orderBefore(other.socket, lastUnit, 'stop')
  await until(() => next.server.exitCode ?? undefined, 'остановка восстановленного сервера')
  assert.equal(next.server.exitCode, 0)
  const final = await decodeSave(readFileSync(save))
  assert.ok(final.save.tick > checkpoint.save.tick)
  assert.ok(!final.save.world.entities.some(([id]) => id === lastUnit), 'При остановке потерян последний принятый приказ')
  console.log(`OK server-lifecycle: 2 игрока, ошибка записи, возобновление, тик ${stored.tick}, вход после перезапуска, приказы перед save и stop`)
} finally {
  for (const socket of sockets) socket.close()
  for (const child of children) if (child.exitCode === null && child.signalCode === null) {
    const exited = new Promise(resolve => child.once('exit', resolve))
    child.kill('SIGKILL')
    await exited
  }
  rmSync(dir, { recursive: true, force: true })
}
