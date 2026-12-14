import { DEFAULT_CONFIG } from '@kharos/engine/terrain'
import { expect, test } from 'bun:test'
import type { LoopName, SoundName } from '@kharos/web/audio/bank/catalog'
import { Camera } from '@kharos/web/game/camera/view'
import type { ChatLine } from '@kharos/session/protocol'
import { createWorldSounds } from '@kharos/web/game/sound/world'
import { createSim } from '@kharos/sim'
import { placeBuilding } from '@kharos/sim/base'
import { Building, Gate, Ghost, Glare, Off, Owner, Position, Shield, Site, Trade } from '@kharos/sim/components'

/** Звуки мира без браузера: камера в (0, 0), звук записывает, что ему велели. */
function setup() {
  const sim = createSim({ generator: DEFAULT_CONFIG, size: 256 })
  const camera = new Camera()
  camera.width = 1280
  camera.height = 800
  camera.zoomTo(32)
  camera.centerOn(0, 0)
  const played: SoundName[] = []
  const loops = new Map<LoopName, number>()
  const audio = { play: (name: SoundName) => played.push(name), loop: (name: LoopName, volume: number) => loops.set(name, volume) }
  const scene = { sim, session: { chat: [] as (ChatLine & { at: number })[] }, player: 1, camera }
  const sounds = createWorldSounds(scene, audio)
  // Мир сначала устаканивается: всё, что есть в первые секунды, — не события.
  const update = (seconds = 0.1) => sounds.update(seconds)
  for (let i = 0; i < 30; i++) update()
  return { sim, scene, played, loops, update }
}

test('стройка: стучит, пока движется, и звенит, достроившись', () => {
  const { sim, played, loops, update } = setup()
  const entity = placeBuilding(sim.world, 'generator', 2, 2, 1)
  sim.world.add(entity, Site({ type: 'generator', progress: 0, demolish: false }))
  update()
  sim.world.get(entity, Site)!.progress = 5
  update()
  expect(loops.get('construct')).toBeGreaterThan(0)
  sim.world.remove(entity, Site)
  update()
  expect(played).toContain('built')
  for (let i = 0; i < 10; i++) update()
  expect(loops.get('construct')).toBe(0)
})

test('замена видимого здания разведанным снимком останавливает стройку без звука окончания работы', () => {
  const { sim, played, loops, update } = setup()
  const entity = placeBuilding(sim.world, 'generator', 2, 2, 2)
  sim.world.add(entity, Site({ type: 'generator', progress: 10 }))
  sim.world.add(entity, Off())
  update()
  sim.world.set(entity, Site, { progress: 12 })
  update()
  expect(loops.get('construct')).toBeGreaterThan(0)
  sim.world.add(entity, Ghost())
  sim.world.remove(entity, Off)
  update()
  expect(loops.get('construct')).toBe(0)
  sim.world.destroy(entity)
  update()
  expect(played).toEqual([])
})

test('ворота лязгают, щит звенит от удара, гаснет и поднимается', () => {
  const { sim, played, update } = setup()
  const gate = sim.world.spawn(Position({ x: 1, y: 1 }), Building({ type: 'wall', phase: 0, level: 1 }), Gate({ open: true }))
  const shield = placeBuilding(sim.world, 'shieldGenerator', 4, 4, 1)
  sim.world.get(shield, Shield)!.charge = 100
  update()
  sim.world.get(gate, Gate)!.open = false
  sim.world.get(shield, Shield)!.hit = 5
  update()
  expect(played).toEqual(['shieldHit', 'gate'])
  sim.world.get(shield, Shield)!.charge = 0
  update()
  sim.world.get(shield, Shield)!.charge = 50
  update()
  expect(played).toEqual(['shieldHit', 'gate', 'shieldDown', 'shieldUp'])
})

test('ядерный взрыв слышен, вспыхнув', () => {
  const { sim, played, update } = setup()
  sim.world.spawn(Position({ x: 3, y: 3 }), Glare({ radius: 12, until: 1000 }))
  update()
  expect(played).toEqual(['nukeBlast'])
})

test('рубильник, покупка без вызова челнока, подарок', () => {
  const { sim, played, update } = setup()
  const port = placeBuilding(sim.world, 'spaceport', 3, 3, 1)
  const factory = placeBuilding(sim.world, 'generator', -3, 3, 2)
  update()
  sim.world.add(port, Off())
  sim.world.add(port, Trade({ resource: 'metal', wanted: 10, left: 10, total: 10, buy: true }))
  update()
  sim.world.remove(port, Trade)
  sim.world.get(factory, Owner)!.player = 1
  update()
  expect(played).toEqual(['powerOff', 'delivered', 'gift'])
})

test('каждая фаза забора груза звучит один раз, при выплате слышны только монеты', () => {
  const { sim, played, update } = setup()
  const port = placeBuilding(sim.world, 'spaceport', 3, 3, 1)
  sim.world.add(port, Trade({ resource: 'metal', wanted: 10 }))
  update()
  expect(played).toEqual([])
  const order = sim.world.get(port, Trade)!
  order.total = 400
  for (let tick = 0; tick < order.total; tick++) {
    order.left = order.total - tick
    sim.time.tick = tick
    update(0.05)
    update(0)
  }
  expect(played).toEqual(['warpIn', 'shipBrake', 'shipLand', 'shipLoad', 'shipLaunch', 'shipBoost', 'warpOut'])
  sim.world.remove(port, Trade)
  update()
  expect(played.slice(7)).toEqual(['coins'])
})

test('замена мира на том же тике начинает новую историю звука', () => {
  const { scene, played, update } = setup()
  const next = createSim({ generator: DEFAULT_CONFIG, size: 256 })
  next.world.spawn(Position({ x: 2, y: 1 }), Glare({ radius: 12, until: 1000 }))
  scene.sim = next
  update()
  expect(played).toEqual([])
})

test('звук чата различает новые строки, когда заполненная история сдвигается', () => {
  const { scene, played, update } = setup()
  const line = (player: number, at: number) => ({ player, name: String(player), text: 'тест', at })
  scene.session.chat = [line(1, 1), line(1, 2)]
  update()
  scene.session.chat = [scene.session.chat[1], line(2, 3)]
  update()
  update()
  expect(played).toEqual(['chat'])
})
