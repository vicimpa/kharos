import { DEFAULT_CONFIG } from '@kharos/engine/terrain'
import { createWireFrame } from '@kharos/session/wire'
import { createSim } from '@kharos/sim'
import { Flight, Inventory, Landing, ManualSupply, Position, Unit } from '@kharos/sim/components'
import { addCredits, put } from '@kharos/sim/economy'
import { exitAlliance, offerAlliance } from '@kharos/sim/players'
import { spawnUnit } from '@kharos/sim/units'
import { expect, test } from 'bun:test'
import { join, run, testHost } from '../fixtures/match'
import { TICK } from '../fixtures/time'

const options = { generator: { ...DEFAULT_CONFIG, blank: true }, size: 128 }

test('в открытой части посадки есть только высота, координаты и направление изменения высоты остаются у своей стороны', () => {
  const sim = createSim(options)
  try {
    const plane = spawnUnit(sim, 'airTransport', 1, 6, 8)
    sim.world.add(plane, Landing({ x: 10, y: 12 }))
    const approach = createWireFrame(sim.world, 0)
    expect(approach(plane, 1, [], false).parts.has(Landing.key)).toBe(true)
    expect(approach(plane, 3, [], false).parts.has(Landing.key)).toBe(false)
    const landing = { height: 0.35, x: 6, y: 8, rising: true }
    sim.world.set(plane, Landing, landing)
    const frame = createWireFrame(sim.world, 1)
    const read = (player: number, friends: number[]) =>
      JSON.parse(frame(plane, player, friends, false).parts.get(Landing.key)!)
    expect(read(3, [])).toEqual({ height: 0.35 })
    expect(read(1, [])).toEqual(landing)
    expect(read(2, [1])).toEqual(landing)
  } finally { sim.destroy() }
})

test('хост принимает посадку только от владельца, при смене союза реплика забывает адрес, а после взлёта убирает высоту', () => {
  const sim = createSim({ ...options, fog: false })
  try {
    const plane = spawnUnit(sim, 'airTransport', 1, 6, 8)
    for (const player of [1, 2, 3]) addCredits(sim, player, 1000)
    offerAlliance(sim, 1, 2)
    offerAlliance(sim, 2, 1)
    const host = testHost(sim, undefined, { players: { a: 1, b: 2, c: 3 }, names: {} })
    let owner = join(host, 'a')
    const ally = join(host, 'b')
    const observer = join(host, 'c')
    const step = (duration: number) => run(host, [owner, ally, observer], duration)
    const order = { type: 'land' as const, units: [plane], landed: true }
    ally.sim.send(order)
    observer.sim.send(order)
    for (const extra of [{ landed: undefined }, { landed: 'false' }, { landed: 1 }, { units: [plane, null] }, { x: 2 }]) {
      owner.peer.receive(JSON.stringify({ type: 'command', command: { ...order, ...extra } }))
    }
    // После долгой стоянки первый шаг по высоте должен прийти без задержки, даже если борт остался на месте.
    step(1)
    expect(sim.world.has(plane, Landing)).toBe(false)
    owner.sim.send(order)
    step(TICK)
    expect(observer.sim.world.get(plane, Landing)?.height).toBeCloseTo(1 - TICK)
    step(0.35)
    const landing = sim.world.get(plane, Landing)!
    expect(landing.height).toBeGreaterThan(0)
    expect(landing.height).toBeLessThan(1)
    for (const client of [owner, ally]) {
      expect(client.sim.world.get(plane, Landing)).toMatchObject({ x: landing.x, y: landing.y, rising: false })
    }
    expect(observer.sim.world.get(plane, Landing)?.height).toBeCloseTo(landing.height)
    owner.peer.leave()
    owner = join(host, owner.id)
    owner.sim.advance(0)
    expect(owner.sim.world.get(plane, Landing)?.height).toBeCloseTo(landing.height)
    expect(owner.sim.world.get(plane, Landing)?.x).toBe(landing.x)
    step(1.7)
    for (const client of [owner, ally, observer]) expect(client.sim.world.get(plane, Landing)?.height).toBe(0)
    exitAlliance(sim, 2)
    step(TICK)
    const visible = ally.sim.world.get(plane, Landing)!
    expect(visible.height).toBe(0)
    expect(visible.x).toBeUndefined()
    expect(visible.y).toBeUndefined()
    expect(visible.rising).toBeUndefined()
    owner.sim.send({ ...order, landed: false })
    step(TICK)
    expect(observer.sim.world.get(plane, Landing)?.height).toBeCloseTo(TICK)
    step(0.35)
    expect(owner.sim.world.get(plane, Landing)?.rising).toBe(true)
    expect(observer.sim.world.get(plane, Landing)?.height).toBeGreaterThan(0)
    expect(observer.sim.world.get(plane, Landing)?.rising).toBeUndefined()
    step(1)
    for (const client of [owner, ally, observer]) expect(client.sim.world.has(plane, Landing)).toBe(false)
  } finally { sim.destroy() }
})

test('в тумане высота пропадает вместе с бортом, при повторном обнаружении приходит актуальная высота', () => {
  const sim = createSim({ ...options, fog: true })
  try {
    const plane = spawnUnit(sim, 'airTransport', 1, 6, 8)
    const scout = spawnUnit(sim, 'builder', 2, 6, 10)
    for (const player of [1, 2]) addCredits(sim, player, 1000)
    const host = testHost(sim, undefined, { players: { a: 1, b: 2 }, names: {} })
    const owner = join(host, 'a')
    const observer = join(host, 'b')
    const step = (duration: number) => run(host, [owner, observer], duration)
    owner.sim.send({ type: 'land', units: [plane], landed: true })
    step(0.4)
    const world = observer.sim.world
    expect(world.get(plane, Landing)?.height).toBeGreaterThan(0)
    sim.world.set(scout, Position, { x: -40.5, y: -40.5 })
    step(1)
    expect(world.has(plane, Unit)).toBe(false)
    expect(world.has(plane, Landing)).toBe(false)
    expect(owner.sim.world.get(plane, Landing)?.height).toBe(0)
    sim.world.set(scout, Position, { x: 6.5, y: 10.5 })
    step(0.5)
    expect(world.has(plane, Unit)).toBe(true)
    expect(world.get(plane, Landing)?.height).toBe(0)
  } finally { sim.destroy() }
})

test('хост принимает досрочное пополнение от владельца и скрывает расход мастерской от соперника', () => {
  const sim = createSim({ ...options, fog: false, rules: { techTree: false } })
  try {
    for (const player of [1, 2]) addCredits(sim, player, 1000)
    const plane = spawnUnit(sim, 'drone', 1, 20, 0)
    const tender = spawnUnit(sim, 'airTender', 1, 0, 0)
    const stock = sim.world.get(tender, Inventory)!
    put(stock, 'batteries', 4)
    const host = testHost(sim, undefined, { players: { a: 1, b: 2 }, names: {} })
    const owner = join(host, 'a')
    const enemy = join(host, 'b')
    const step = (duration: number) => run(host, [owner, enemy], duration)
    const order = { type: 'recall' as const, units: [plane] }
    step(2)
    const toggle = { type: 'autoSupply' as const, units: [tender], resource: 'kerosene' as const, on: false }
    enemy.sim.send(toggle)
    enemy.sim.send(order)
    owner.sim.send({ ...order, queue: true })
    owner.peer.receive(JSON.stringify({ type: 'command', command: { ...order, station: tender } }))
    step(1)
    expect(sim.world.get(plane, Flight)?.phase).toBe('flying')
    expect(sim.world.has(tender, ManualSupply)).toBe(false)
    owner.sim.send(toggle)
    owner.sim.send(order)
    step(TICK)
    expect(owner.sim.world.get(plane, Flight)?.phase).toBe('returning')
    expect(sim.world.get(plane, Flight)?.station).toBe(tender)
    step(5)
    expect(owner.sim.world.get(plane, Flight)?.phase).toBe('flying')
    expect(owner.sim.world.get(tender, Inventory)?.items.batteries).toBeLessThan(4)
    expect(enemy.sim.world.has(tender, Unit)).toBe(true)
    expect(owner.sim.world.get(tender, ManualSupply)?.goods).toEqual(['kerosene'])
    expect(enemy.sim.world.has(tender, ManualSupply)).toBe(false)
    expect(enemy.sim.world.has(tender, Inventory)).toBe(false)
    expect(enemy.sim.world.has(plane, Flight)).toBe(false)
  } finally { sim.destroy() }
})
