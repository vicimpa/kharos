import { DEFAULT_CONFIG } from '@kharos/engine/terrain'
import { encodeSave } from '@kharos/session/save'
import { createSim } from '@kharos/sim'
import { BUILDINGS, placeBuilding } from '@kharos/sim/base'
import { Inventory } from '@kharos/sim/components'
import { addCredits, grantResearch, topicPrice, topicsUnder } from '@kharos/sim/economy'
import { setPlayerCamera } from '@kharos/sim/editor'
import { paveCode } from '@kharos/sim/terrain'
import { spawnUnit } from '@kharos/sim/units'

// Доступны предшественники биржи. Ускоряем только работу лаборатории, обе поставки идут по трубам.
const sim = createSim({ generator: { ...DEFAULT_CONFIG, blank: true }, size: 96, fog: false, rules: { researchSlow: 0.05 } })
const research = topicPrice(sim, 'exchange')
addCredits(sim, 1, research.cost + BUILDINGS.exchange.cost)
grantResearch(sim, 1, [...topicsUnder('exchange')])
spawnUnit(sim, 'builder', 1, 2, -5)
for (const x of [3, 4]) for (const y of [-3, -2]) sim.paving.lay(x, y, paveCode('foundation', 1))
placeBuilding(sim.world, 'command', -6, 0, 1)
placeBuilding(sim.world, 'generator', -5, 5, 1)
placeBuilding(sim.world, 'spaceport', 0, 0, 1)
placeBuilding(sim.world, 'lab', -1, -3, 1)
const locker = placeBuilding(sim.world, 'partsLocker', 5, -2, 1)
sim.world.set(locker, Inventory, { items: { parts: research.materials.parts! + BUILDINGS.exchange.materials.parts } })
const yard = placeBuilding(sim.world, 'metalYard', 5, 0, 1)
sim.world.set(yard, Inventory, { items: { metal: 75 + BUILDINGS.exchange.materials.metal } })
for (let x = 0; x <= 5; x++) placeBuilding(sim.world, 'pipe', x, -1, 1)
setPlayerCamera(sim, 1, { x: 1.5, y: 1.5, zoom: 32 })
sim.advance(sim.time.step)
await Bun.write(Bun.stdout, await encodeSave(sim.save(), { NAME: 'Космопорт' }))
