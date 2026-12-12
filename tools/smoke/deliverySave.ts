import { encodeSave } from '@kharos/session/save'
import { grantResearch } from '@kharos/sim/economy'
import { setPlayerCamera } from '@kharos/sim/editor'
import { deliveryLine } from '../balance/delivery'

const { sim } = deliveryLine(60, { trucks: 1, pipe: true })
grantResearch(sim, 1, ['metalOre'])
setPlayerCamera(sim, 1, { x: 62, y: 1, zoom: 32 })
sim.advance(sim.time.step)
await Bun.write(Bun.stdout, await encodeSave(sim.save(), { NAME: 'Подвоз' }))
