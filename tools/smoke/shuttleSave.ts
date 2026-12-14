import { DEFAULT_CONFIG } from '@kharos/engine/terrain'
import { encodeSave } from '@kharos/session/save'
import { createSim } from '@kharos/sim'
import { placeBuilding } from '@kharos/sim/base'
import { Inventory, Trade } from '@kharos/sim/components'
import { addCredits } from '@kharos/sim/economy'
import { setPlayerCamera } from '@kharos/sim/editor'

// Половина груза собрана. Рейс начнётся только после команды «Отправить» в игре.
const sim = createSim({ size: 96, fog: false, generator: { ...DEFAULT_CONFIG, blank: true },
  rules: { techTree: false }, weather: { startHour: 16, dayLength: 0, changes: false } })
const { world } = sim
addCredits(sim, 1, 2000)
placeBuilding(world, 'command', -11, 5, 1)
placeBuilding(world, 'generator', -7, 5, 1)
const port = placeBuilding(world, 'spaceport', -1, -1, 1)
world.set(port, Inventory, { items: { metal: 5 } })
world.add(port, Trade({ wanted: 10 }))
setPlayerCamera(sim, 1, { x: 0.5, y: 0.5, zoom: 36 })
sim.advance(sim.time.step)
await Bun.write(Bun.stdout, await encodeSave(sim.save(), { NAME: 'Рейс челнока' }))
