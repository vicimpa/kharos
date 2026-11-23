import { encodeSave } from '@kharos/protocol/save'
import { DEFAULT_CONFIG } from '@kharos/shared/terrain'
import { Player, createSim, topicsBefore } from '@kharos/sim-ts'
import { placeBuilding } from '@kharos/sim-ts/buildings'
import { addPlayer } from '@kharos/sim-ts/editor'
import { playerEntity } from '@kharos/sim-ts/topics'

// Без лаборатории готовность остаётся на 26%, пока браузер меняет ширину окна.
const sim = createSim({ generator: { ...DEFAULT_CONFIG, blank: true }, size: 96 })
const player = addPlayer(sim)
placeBuilding(sim.world, 'command', 0, 0, player)
sim.world.set(playerEntity(sim, player)!, Player, {
  credits: 10000, research: [...topicsBefore('parts'), ...topicsBefore('earthworks')], plan: ['parts'], progress: { parts: 0.26 },
})
await Bun.write(Bun.stdout, await encodeSave(sim.save(), { NAME: 'Исследования' }))
