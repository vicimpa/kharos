import { DEFAULT_CONFIG } from '@kharos/engine/terrain'
import { encodeSave } from '@kharos/session/save'
import { createSim } from '@kharos/sim'
import { placeBuilding } from '@kharos/sim/base'
import { Inventory } from '@kharos/sim/components'
import { addCredits, sell } from '@kharos/sim/economy'
import { setPlayerCamera } from '@kharos/sim/editor'

// Два склада касаются друг друга. Между колодцами стоит генератор соседней сети.
const sim = createSim({ size: 96, fog: false, generator: { ...DEFAULT_CONFIG, blank: true },
  rules: { techTree: false }, weather: { startHour: 16, dayLength: 0, changes: false } })
const { world } = sim
addCredits(sim, 1, 2000)
placeBuilding(world, 'command', -9, -3, 1)
placeBuilding(world, 'lab', -6, -2, 1)
placeBuilding(world, 'generator', -6, -4, 1)
placeBuilding(world, 'siliconStore', -3, -4, 1)
placeBuilding(world, 'metalYard', -3, -2, 1)
const store = placeBuilding(world, 'metalYard', 0, -2, 1)
placeBuilding(world, 'generator', 3, -2, 1)
placeBuilding(world, 'generator', 6, -2, 1)
placeBuilding(world, 'batteryPlant', 8, -2, 1)
placeBuilding(world, 'fuelTank', -7, 1, 1)
placeBuilding(world, 'charger', -3, 1, 1)
placeBuilding(world, 'partsLocker', 0, 1, 1)
const port = placeBuilding(world, 'spaceport', 7, 1, 1)
for (let x = -9; x <= 9; x++) {
  if (x > 1 && x < 6) continue
  placeBuilding(world, x === 1 || x === 6 ? 'well' : 'pipe', x, 0, 1)
}
for (let y = -4; y < 0; y++) placeBuilding(world, 'pipe', -4, y, 1)
world.set(store, Inventory, { items: { metal: 120 } })
sell(sim, 1, port, 'metal', 100)
setPlayerCamera(sim, 1, { x: 0.5, y: 1.5, zoom: 40 })
sim.advance(sim.time.step)
await Bun.write(Bun.stdout, await encodeSave(sim.save(), { NAME: 'Сеть складов' }))
