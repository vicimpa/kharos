import { DEFAULT_CONFIG } from '@kharos/engine/terrain'
import { encodeSave } from '@kharos/session/save'
import { createSim } from '@kharos/sim'
import { placeBuilding } from '@kharos/sim/base'
import { Flight, Inventory, Trade } from '@kharos/sim/components'
import { addCredits, flightTicks, SELL_SECONDS } from '@kharos/sim/economy'
import { setPlayerCamera } from '@kharos/sim/editor'
import { spawnUnit } from '@kharos/sim/units'

// Слева за грузом прилетает челнок, справа площадка закупки свободна, в центре — дрон перед возвратом.
const sim = createSim({ size: 96, fog: false, generator: { ...DEFAULT_CONFIG, blank: true },
  rules: { techTree: false }, weather: { startHour: 16, dayLength: 0, changes: false } })
const { world } = sim
addCredits(sim, 1, 2000)
placeBuilding(world, 'command', -1, 5, 1)
for (const x of [-5, 3]) placeBuilding(world, 'generator', x, 5, 1)
const outbound = placeBuilding(world, 'spaceport', -8, -1, 1)
const inbound = placeBuilding(world, 'spaceport', 5, -1, 1)
const total = flightTicks(sim, outbound, SELL_SECONDS)
world.set(outbound, Inventory, { items: { metal: 5 } })
world.add(outbound, Trade({ wanted: 5, total, left: total }))
world.add(inbound, Trade({ wanted: 5, total, left: Math.round(3.6 / sim.time.step), buy: true }))
placeBuilding(world, 'batteryPlant', -6, 3, 1)
placeBuilding(world, 'charger', -3, 3, 1)
placeBuilding(world, 'kerosenePlant', 4, 3, 1)
placeBuilding(world, 'keroseneTank', 7, 3, 1)
const pad = placeBuilding(world, 'fuelPad', 1, 3, 1)
world.set(pad, Inventory, { items: { kerosene: 16 } })
const drone = spawnUnit(sim, 'drone', 1, 0, 0)
world.set(drone, Flight, { seconds: 14 })
setPlayerCamera(sim, 1, { x: 0.5, y: 0.5, zoom: 48 })
sim.advance(sim.time.step)
await Bun.write(Bun.stdout, await encodeSave(sim.save(), { NAME: 'Обслуживание' }))
