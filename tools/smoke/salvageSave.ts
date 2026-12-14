import { DEFAULT_CONFIG } from '@kharos/engine/terrain'
import { encodeSave } from '@kharos/session/save'
import { createSim } from '@kharos/sim'
import { placeBuilding } from '@kharos/sim/base'
import { Burst, Position } from '@kharos/sim/components'
import { addCredits } from '@kharos/sim/economy'
import { setPlayerCamera } from '@kharos/sim/editor'
import { spawnUnit } from '@kharos/sim/units'

// Три остова за пределами автоматического снабжения базы.
const sim = createSim({ size: 96, fog: false, generator: { ...DEFAULT_CONFIG, blank: true },
  rules: { techTree: false, protection: 0 }, weather: { startHour: 16, dayLength: 0, changes: false } })
const { world } = sim
addCredits(sim, 1, 2000)
placeBuilding(world, 'command', -35, 5, 1)
placeBuilding(world, 'metalYard', -10, 0, 1)
spawnUnit(sim, 'truck', 1, -5, 0)
for (const [x, y] of [[0, -2], [3, 0], [1, 3]] as const) {
  spawnUnit(sim, 'tank', 2, x, y)
  world.spawn(Position({ x: x + 0.5, y: y + 0.5 }), Burst({ damage: 3000, radius: 1.2, core: 1.2 }))
}
setPlayerCamera(sim, 1, { x: 0.5, y: 0.5, zoom: 32 })
// К моменту выбора района вспышки должны погаснуть, чтобы на снимке были видны обломки.
for (let tick = 0; tick < 2 / sim.time.step; tick++) sim.advance(sim.time.step)
await Bun.write(Bun.stdout, await encodeSave(sim.save(), { NAME: 'Сбор металла' }))
