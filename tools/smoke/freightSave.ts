import { DEFAULT_CONFIG } from '@kharos/engine/terrain'
import { encodeSave } from '@kharos/session/save'
import { createSim } from '@kharos/sim'
import { placeBuilding } from '@kharos/sim/base'
import { Inventory } from '@kharos/sim/components'
import { addCredits } from '@kharos/sim/economy'
import { setPlayerCamera } from '@kharos/sim/editor'
import { addDeposit } from '@kharos/sim/terrain'
import { spawnUnit } from '@kharos/sim/units'

// Вверху шахта и две станции. Внизу видны оба новых перевозчика и группа для переправы.
const sim = createSim({ size: 128, fog: false, generator: { ...DEFAULT_CONFIG, blank: true }, rules: { techTree: false } })
addCredits(sim, 1, 10000)
placeBuilding(sim.world, 'command', -8, -9, 1)
addDeposit(sim, { kind: 'metal', x: -10, y: -3, reserve: 1000 })
const mine = placeBuilding(sim.world, 'mine', -10, -3, 1)
sim.world.get(mine, Inventory)!.items.metalOre = 50
placeBuilding(sim.world, 'requestStation', -2, -3, 1)
placeBuilding(sim.world, 'requestStation', 9, -3, 1)
spawnUnit(sim, 'truck', 1, -8, -1)
spawnUnit(sim, 'heavyTruck', 1, -5, 3)
spawnUnit(sim, 'airTransport', 1, 2, 3)
spawnUnit(sim, 'builder', 1, 4, 3)
spawnUnit(sim, 'builder', 1, 5, 3)
setPlayerCamera(sim, 1, { x: 0, y: 0, zoom: 32 })
sim.advance(sim.time.step)
await Bun.write(Bun.stdout, await encodeSave(sim.save(), { NAME: 'Сбор руды' }))
