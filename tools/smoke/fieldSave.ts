import { DEFAULT_CONFIG } from '@kharos/engine/terrain'
import { encodeSave } from '@kharos/session/save'
import { createSim } from '@kharos/sim'
import { placeBuilding } from '@kharos/sim/base'
import { Flight, Inventory } from '@kharos/sim/components'
import { addCredits, put } from '@kharos/sim/economy'
import { setPlayerCamera } from '@kharos/sim/editor'
import { spawnUnit } from '@kharos/sim/units'

// Вдали от сети. Автоматический возврат ещё не нужен, решение принимает игрок.
const sim = createSim({ size: 96, fog: false, generator: { ...DEFAULT_CONFIG, blank: true },
  rules: { techTree: false }, weather: { startHour: 16, dayLength: 0, changes: false } })
const { world } = sim
addCredits(sim, 1, 2000)
placeBuilding(world, 'command', -33, 5, 1)
const tender = spawnUnit(sim, 'airTender', 1, -3, 0)
const bay = world.get(tender, Inventory)!
put(bay, 'batteries', 4)
put(bay, 'kerosene', 10)
spawnUnit(sim, 'truck', 1, 0, -4)
const drone = spawnUnit(sim, 'drone', 1, 5, 0)
world.get(drone, Flight)!.seconds = 30
setPlayerCamera(sim, 1, { x: 0.5, y: 0.5, zoom: 48 })
sim.advance(sim.time.step)
await Bun.write(Bun.stdout, await encodeSave(sim.save(), { NAME: 'Выездная бригада' }))
