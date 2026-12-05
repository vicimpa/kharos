/**
 * Свалка: K армий по N юнитов стоят по кругу и сходятся в центре, каждая против всех. За каждую играет
 * подключённый к хосту игрок, туман включён — как в настоящей игре; камера каждого стоит на центре свалки. Раз
 * в 10 секунд игры печатает, сколько живых, время тика симуляции и рассылки (среднее и худшее), сколько байт в секунду
 * уходит игроку в среднем, сколько сверок за тик рассылка откладывает и сколько тиков ждала самая залежавшаяся
 * сущность, см. Host.sending. Бюджет — как у сервера; 0 мс на тик — без бюджета, для сравнения.
 * bun tools/load/melee.ts [K] [N] [секунд] [мс на тик] [КБ/с игроку]
 */
import { DEFAULT_CONFIG } from '@kharos/engine/terrain'
import { DEFAULT_SEND_RATE, createHost } from '@kharos/session/host'
import { createSim } from '@kharos/sim'
import { Owner, Unit } from '@kharos/sim/components'
import { spawnUnit } from '@kharos/sim/units'

const armies = Number(process.argv[2] ?? 10)
const n = Number(process.argv[3] ?? 1000)
const seconds = Number(process.argv[4] ?? 120)
const ms = process.argv[5] === undefined ? undefined : Number(process.argv[5]) || Infinity
const rate = Number(process.argv[6] ?? DEFAULT_SEND_RATE)
const SPACING = 1.2

// Защита новичка не дала бы армиям стрелять.
const sim = createSim({ generator: DEFAULT_CONFIG, size: 1024, rules: { techTree: false, protection: 0 } })
const TICK = sim.time.step
const host = createHost(sim, undefined, undefined, { budget: { ms, bytes: ms === Infinity ? undefined : rate * 1024 } })
let bytes = 0
for (let i = 0; i < armies; i++) {
  const peer = host.join((data) => (bytes += typeof data === 'string' ? Buffer.byteLength(data) : data.byteLength))
  // Экран 60×34 тайла — обычный масштаб на большом мониторе.
  peer.receive(JSON.stringify({ type: 'view', left: -30, top: -17, right: 30, bottom: 17 }))
}

// Каре армии — сторона side юнитов; по кругу каре стоят с зазором в одно каре.
const types = ['infantry', 'buggy', 'tank', 'rocketeer'] as const
const side = Math.ceil(Math.sqrt(n))
const radius = Math.max(60, (armies * side * SPACING * 2) / (2 * Math.PI))
for (let army = 0; army < armies; army++) {
  const player = army + 1
  const angle = (army / armies) * Math.PI * 2
  const cx = Math.cos(angle) * radius
  const cy = Math.sin(angle) * radius
  const ids: number[] = []
  for (let i = 0; i < n; i++) {
    const x = cx + ((i % side) - side / 2) * SPACING
    const y = cy + (Math.floor(i / side) - side / 2) * SPACING
    ids.push(spawnUnit(sim, types[i % types.length], player, x, y))
  }
  sim.send(player, { type: 'move', units: ids, x: 0, y: 0 })
}

// Время симуляции отдельно от рассылки: advance хоста зовёт её внутри.
let simTime = 0
const advance = sim.advance.bind(sim)
sim.advance = (step: number) => {
  const t = performance.now()
  const ticks = advance(step)
  simTime += performance.now() - t
  return ticks
}

const alive = () => {
  let count = 0
  for (const _ of sim.world.query(Unit, Owner)) count++
  return count
}

console.log(`армий=${armies} по ${n}, радиус круга ${radius.toFixed(0)} тайлов, живых=${alive()}`)
const report = 10 / TICK
let hostTotal = 0
let hostWorst = 0
let simTotal = 0
let simWorst = 0
let deferred = 0
let waited = 0
for (let tick = 1; tick <= seconds / TICK; tick++) {
  const before = simTime
  const t = performance.now()
  host.advance(TICK)
  const hostTick = performance.now() - t
  const simTick = simTime - before
  hostTotal += hostTick - simTick
  simTotal += simTick
  deferred += host.sending.deferred
  waited = Math.max(waited, host.sending.waited)
  hostWorst = Math.max(hostWorst, hostTick - simTick)
  simWorst = Math.max(simWorst, simTick)
  if (tick % report === 0) {
    const perPlayer = bytes / armies / (report * TICK) / 1024
    console.log(
      `${(tick * TICK).toFixed(0)} с: живых=${alive()} сущностей=${sim.world.size} следов=${[...sim.traces.all()].length} симуляция=${(simTotal / report).toFixed(1)}мс (худший ${simWorst.toFixed(0)}) ` +
        `рассылка=${(hostTotal / report).toFixed(1)}мс (худший ${hostWorst.toFixed(0)}) игроку=${perPlayer.toFixed(0)} КБ/с отложено=${(deferred / report).toFixed(0)} ждали до ${waited} тиков`,
    )
    hostTotal = hostWorst = simTotal = simWorst = bytes = deferred = waited = 0
  }
}
