/**
 * Нагрузка на сеть: хост с двумя игроками, у каждого армия из N юнитов, армии сходятся в бою.
 * Печатает время тика хоста вместе с рассылкой и сколько байт в секунду уходит игроку. Туман выключен: игрок видит всё.
 * bun tools/load/network.ts [N] [игроков]
 */
import { DEFAULT_CONFIG } from '@kharos/engine/terrain'
import { createHost } from '@kharos/session/host'
import { createSim } from '@kharos/sim'
import { Owner, Unit } from '@kharos/sim/components'
import { marchOpposingArmies } from './opposingArmies'

const n = Number(process.argv[2] ?? 1000)
/** Сколько игроков подключено; армии — у первых двух, остальные смотрят. */
const players = Number(process.argv[3] ?? 2)
const sim = createSim({ generator: DEFAULT_CONFIG, size: 1024, rules: { techTree: false, protection: 0 }, fog: false })
const host = createHost(sim)
let bytes = 0
host.join((text) => (bytes += Buffer.byteLength(text)))
for (let i = 1; i < players; i++) host.join(() => {})
// Игроки 1 и 2 получили стартовые наборы где-то на карте; армии ставятся у начала мира.
marchOpposingArmies(sim, n)
host.advance(sim.time.step)
bytes = 0
const ticks = 200
let hostTime = 0
for (let i = 0; i < ticks; i++) {
  const t = performance.now()
  host.advance(sim.time.step)
  hostTime += performance.now() - t
}
let units = 0
for (const _ of sim.world.query(Unit, Owner)) units++
console.log(`N=${n}×2 игроков=${players} тик хоста с рассылкой=${(hostTime / ticks).toFixed(1)}мс игроку=${(bytes / (ticks * sim.time.step) / 1024).toFixed(0)} КБ/с живых=${units}`)
