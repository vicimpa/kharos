// Файл для браузерного сценария SIM-01. В центре камеры — производитель, готовый строитель ждёт за стеной.
import { encodeSave } from '@kharos/protocol/save'
import { DEFAULT_CONFIG } from '@kharos/shared/terrain'
import { BUILDINGS, buildTicks, createSim, Producer } from '@kharos/sim-ts'
import { placeBuilding } from '@kharos/sim-ts/buildings'
import { setPlayerCamera } from '@kharos/sim-ts/editor'

const sim = createSim({ generator: { ...DEFAULT_CONFIG, blank: true }, size: 96, fog: false, rules: { techTree: false } })
const core = placeBuilding(sim.world, 'command', 0, 0, 1)
const { width, height } = BUILDINGS.command
for (let x = 0; x < width; x++) for (const y of [-1, height]) placeBuilding(sim.world, 'wall', x, y, 1)
for (let y = 0; y < height; y++) for (const x of [-1, width]) placeBuilding(sim.world, 'wall', x, y, 1)
const producer = sim.world.get(core, Producer)!
producer.queue = ['builder']
producer.progress = buildTicks('builder', sim.time.step)
setPlayerCamera(sim, 1, { x: width / 2, y: height / 2, zoom: 32 })
sim.advance(sim.time.step)
await Bun.write(Bun.stdout, await encodeSave(sim.save(), { NAME: 'Closed exits' }))
