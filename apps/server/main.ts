import { createHost, type Caller } from '@kharos/session/host'
import { hostText } from '@kharos/i18n/messages'
import { loadCatalog, t, textOf } from '@kharos/i18n/catalog'
import { createSim } from '@kharos/sim'
import { configuredWorkers } from './workers'
import { createListener } from './listener'
import { readSettings } from './settings'
import { tickSchedule } from './timer'
import { startWithTls } from './tls'
import { createWorldWriter, loadWorld } from './worldFile'

const REPORT_INTERVAL_SECONDS = 5
const SAVE_INTERVAL_SECONDS = 30
// На большой карте подготовка снимка занимает около 30 мс из 50. Первый круг сверки хост выполнит в любом случае.
const SAVE_TICK_SHARE = 0.6

const settings = readSettings(process.env.SETTINGS || 'settings.json')
await loadCatalog(settings.lang)
const port = Number(process.env.PORT) || settings.port
const hostname = process.env.HOST || undefined
const savePath = process.env.SAVE || settings.save
const loaded = await loadWorld(savePath)
const saved = loaded?.state
const writeWorld = createWorldWriter(savePath, loaded?.extras)

// Карта и погода у сохранённого мира свои, а правила — из настроек: их можно менять между запусками.
const { generator, size, fog, weather, rules } = settings
const sim = createSim(saved ? { ...saved.sim, rules } : { generator, size, fog, weather, rules }, {
  rows: configuredWorkers(),
})
const host = createHost(sim, undefined, saved, {
  admin: settings.admin,
  log: (text) => console.log(text),
  names: { player: t('server.player'), server: t('server.name') },
  budget: { bytes: settings.sendRate > 0 ? settings.sendRate * 1024 : undefined },
})
if (saved) console.log(`мир загружен из ${savePath}: тик ${saved.sim.tick}, игроков ${Object.keys(saved.players).length}`)
else console.log(`новый мир ${size}×${size}, seed ${generator.seed}`)

let stopping = false
const listen = createListener(host, port, settings.limits, settings.password, () => stopping, hostname)
const address = await startWithTls(settings.tls, listen)

const saveRequests: Caller[] = []
async function saveWorld(): Promise<boolean> {
  const callers = saveRequests.splice(0)
  try {
    await writeWorld(host.saveForFile())
    for (const caller of callers) caller.reply(hostText('worldSaved', { path: savePath }))
    return true
  } catch (error) {
    console.error(`мир не сохранён: ${error instanceof Error ? error.message : error}`)
    return false
  } finally {
    // Во время партии синхронная сборка после автосохранения задерживает следующий тик.
    // При частых ручных записях и без клиентов ограничиваем память, занятую снимками.
    if (stopping || callers.length > 0 || host.peers === 0) Bun.gc(true)
  }
}

let sinceReport = 0
let sinceSave = 0
let ticks = 0
let busy = 0
function startTimer() {
  const clock = tickSchedule(sim.time)
  return clock.start(settings.timer, intervalMs => clock.advance(intervalMs / 1000, advance))
}

function advance(seconds: number) {
  sinceSave += seconds
  const autosave = sinceSave >= SAVE_INTERVAL_SECONDS
  const now = performance.now()
  const queueDeadline = autosave ? now + sim.time.step * 1000 * (1 - SAVE_TICK_SHARE) : undefined
  const advanced = host.advance(seconds, queueDeadline)
  ticks += advanced
  busy += performance.now() - now

  if (advanced && (autosave || saveRequests.length)) {
    sinceSave = 0
    void saveWorld()
  }

  sinceReport += seconds
  if (sinceReport < REPORT_INTERVAL_SECONDS) return
  if (host.peers) {
    const kilobytes = (host.stateSize / 1024).toFixed(1)
    const perTick = ticks ? (busy / ticks).toFixed(2) : '—'
    console.log(`клиентов ${host.peers}, сущностей ${host.sim.world.size}, снимок ${kilobytes} КБ, тик ${perTick} мс`)
  }
  sinceReport = 0
  ticks = 0
  busy = 0
}

let cancelTimer = startTimer()

async function stop() {
  if (stopping) return
  stopping = true
  cancelTimer()
  // Последние принятые приказы хранятся до ближайшего тика. Они должны попасть в итоговый снимок.
  host.advance(host.sim.time.step)
  if (!(await saveWorld())) {
    stopping = false
    cancelTimer = startTimer()
    return
  }
  console.log(`мир сохранён в ${savePath}`)
  sim.destroy()
  process.exit(0)
}

for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, stop)

host.addCommand({
  name: 'save',
  args: [],
  console: true,
  // Снимок следующего завершённого тика уже включает все принятые до запроса приказы.
  run: (_args, _rest, caller) => { saveRequests.push(caller) },
})
host.addCommand({ name: 'stop', args: [], console: true, run: () => void stop() })

async function readConsole() {
  const operator: Caller = { admin: true, reply: text => console.log(textOf(text)) }
  for await (const line of console) {
    const command = line.trim()
    if (!stopping && command) host.command(command, operator)
  }
}
void readConsole()
console.log(`Kharos слушает ${address}`)
