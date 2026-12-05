import { encodeSave } from '@kharos/session/save'
import { DEFAULT_CONFIG } from '@kharos/engine/terrain'
import { createSim } from '@kharos/sim'
import { placeBuilding } from '@kharos/sim/base'
import { Player } from '@kharos/sim/components'
import { playerEntity, topicsBefore } from '@kharos/sim/economy'
import { addPlayer } from '@kharos/sim/editor'

// Без лаборатории готовность остаётся на 26%, пока браузер меняет ширину окна.
const sim = createSim({ generator: { ...DEFAULT_CONFIG, blank: true }, size: 96 })
const player = addPlayer(sim)
placeBuilding(sim.world, 'command', 0, 0, player)
sim.world.set(playerEntity(sim, player)!, Player, {
  credits: 10000, research: [...topicsBefore('parts'), ...topicsBefore('earthworks')], plan: ['parts'], progress: { parts: 0.26 },
})
await Bun.write(Bun.stdout, await encodeSave(sim.save(), { NAME: 'Исследования' }))
