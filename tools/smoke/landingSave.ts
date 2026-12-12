import { DEFAULT_CONFIG } from '@kharos/engine/terrain'
import { encodeSave } from '@kharos/session/save'
import { createSim } from '@kharos/sim'
import { placeBuilding } from '@kharos/sim/base'
import { Unit } from '@kharos/sim/components'
import { setPlayerCamera } from '@kharos/sim/editor'
import { spawnUnit } from '@kharos/sim/units'

// Два одинаковых луча. Верхний направлен поверх наземной машины, нижний — поверх стены.
const sim = createSim({ size: 96, fog: false, generator: { ...DEFAULT_CONFIG, blank: true },
  weather: { startHour: 0, dayLength: 0, changes: false } })
placeBuilding(sim.world, 'command', -12, -9, 1)
for (const y of [-3, 2]) {
  const plane = spawnUnit(sim, 'airTransport', 1, -6, y)
  sim.world.set(plane, Unit, { facing: 0, prevFacing: 0 })
}
const truck = spawnUnit(sim, 'truck', 1, -4, -3)
sim.world.set(truck, Unit, { facing: -Math.PI / 2, prevFacing: -Math.PI / 2 })
placeBuilding(sim.world, 'wall', -4, 2, 1)
setPlayerCamera(sim, 1, { x: 0, y: 0, zoom: 32 })
sim.advance(sim.time.step)
await Bun.write(Bun.stdout, await encodeSave(sim.save(), { NAME: 'Ночная посадка' }))
