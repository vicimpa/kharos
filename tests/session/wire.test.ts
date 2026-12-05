import { expect, test } from 'bun:test'
import { DEFAULT_CONFIG } from '@kharos/engine/terrain'
import { createSim } from '@kharos/sim'
import { placeBuilding } from '@kharos/sim/base'
import {
  Armed, Beam, Building, Burst, Converting, Deploys, Drop, Health, Inventory, Owner, Path, Position, Producer,
  SAVED, Unit,
} from '@kharos/sim/components'
import { createBuildMemory } from '@kharos/sim/vision'
import { createWireFrame, rememberedWire, wireOf } from '@kharos/session/wire'
import { World } from '@kharos/engine/ecs'
import { TICK } from '../fixtures/time'
import { testHost, join, unitsOf } from '../fixtures/match'

test('новый сетевой кадр видит изменения полей и содержимого склада на месте', () => {
  const world = new World()
  const id = world.spawn(Owner({ player: 1 }), Health({ value: 0.8 }), Inventory({ items: { metal: 5 } }))
  const first = createWireFrame(world, 1)(id, 1, [], false)
  expect(JSON.parse(first.parts.get(Health.key)!)).toMatchObject({ value: 0.8 })
  expect(JSON.parse(first.parts.get(Inventory.key)!)).toMatchObject({ items: { metal: 5 } })

  world.get(id, Health)!.value = 0.4
  world.get(id, Inventory)!.items.metal = 3
  const next = createWireFrame(world, 2)(id, 1, [], false)
  expect(JSON.parse(next.parts.get(Health.key)!)).toMatchObject({ value: 0.4 })
  expect(JSON.parse(next.parts.get(Inventory.key)!)).toMatchObject({ items: { metal: 3 } })
})

test('пассивное здание вновь попадает в очередь после правки здоровья или состава компонентов', () => {
  const sim = createSim({ generator: { ...DEFAULT_CONFIG, blank: true }, size: 32 })
  const { world } = sim
  const entity = placeBuilding(world, 'pipe', 0, 0, 1)
  const host = testHost(sim, undefined, { players: { first: 1 }, names: {} })
  const replica = join(host, 'first').sim
  replica.advance(0)
  expect(replica.world.has(entity, Building)).toBe(true)
  world.get(entity, Health)!.value = 0.5
  host.advance(TICK)
  replica.advance(TICK)
  expect(replica.world.get(entity, Health)?.value).toBe(0.5)
  world.add(entity, Inventory({ items: { metal: 5 } }))
  const loaded = createWireFrame(world, 3)
  expect(loaded(entity, 1, [], false).parts.has(Inventory.key)).toBe(true)
  expect(loaded(entity, 2, [], false).parts.has(Inventory.key)).toBe(false)
  host.advance(TICK)
  replica.advance(TICK)
  expect(replica.world.get(entity, Inventory)?.items.metal).toBe(5)
})

test('набор компонентов видимой чужой сущности меняется только при пересмотре сетевых прав', () => {
  const world = new World()
  const exposed = []
  const missingForOwner = []
  for (const component of SAVED) {
    const entity = world.spawn(component)
    if (component === Owner) world.set(entity, Owner, { player: 1 })
    else world.add(entity, Owner({ player: 1 }))
    if (!wireOf(world, entity, 1, 0).parts.has(component.key)) missingForOwner.push(component.key)
    if (wireOf(world, entity, 2, 0).parts.has(component.key)) exposed.push(component.key)
  }
  // Новый сохраняемый компонент требует решения, кому его показывать. Положение идёт двоичным кадром.
  expect(missingForOwner).toEqual([Position.key, Burst.key])
  // Движение и путь проверяются отдельно. Новую публичную проекцию нужно оценить с точки зрения тумана войны.
  expect(exposed.sort()).toEqual([
    'Armed', 'Attached', 'Batch', 'Beam', 'Blast', 'Building', 'Busy', 'Carrier', 'Chaser', 'Converting',
    'Deposit', 'Dig', 'Doomed', 'Drop', 'Gate', 'Glare', 'Health', 'Mark', 'Missile', 'Off', 'Owner',
    'Pave', 'Player', 'Research', 'Shield', 'Shot', 'Silo', 'Site', 'Turret', 'Unit', 'Upgrade',
  ])
})

test('реплика и память о здании показывают только объявленные поля видимых компонентов', () => {
  const world = new World()
  const link = { target: 7, pulling: true, resource: 'metal' as const }
  const futureLink = { ...link, nextTarget: 42 }
  const entity = world.spawn(Owner({ player: 1 }), Building(), Health(), Beam({ links: [futureLink] }))
  Object.assign(world.get(entity, Health)!, { nextRepair: 42 })
  const legacy = JSON.stringify({ Position: { x: 8, y: 1 }, Owner: world.get(entity, Owner), Building: world.get(entity, Building), Health: world.get(entity, Health), Beam: world.get(entity, Beam) })
  const live = Object.fromEntries([...wireOf(world, entity, 2, 0).parts].map(([key, json]) => [key, JSON.parse(json)]))
  expect(live.Health).toEqual({ value: 1, max: 1, repairable: true, regen: 0 })
  expect(live.Beam).toMatchObject({ links: [link] })
  expect(live.Beam).not.toHaveProperty('links.0.nextTarget')
  const memory = createBuildMemory({ shapes: [legacy], known: { 2: [entity, 0] } })
  const ghost = JSON.parse(rememberedWire(memory.known.get(2)!.get(entity)!))
  expect(ghost).toEqual({ Ghost: {}, Position: { x: 8, y: 1 }, Owner: { player: 1 }, Building: world.get(entity, Building), Health: { value: 1, max: 1 } })
})

test('маршрут в общем кадре доступен своей стороне при любом порядке вкладок', () => {
  const world = new World()
  const unit = world.spawn(Owner({ player: 1 }), Inventory(), Path({ points: [5, 6] }))
  const neutral = world.spawn(Inventory(), Path({ points: [3, 4] }))
  const neutralOwner = world.spawn(Owner({ player: 0 }), Path({ points: [7, 8] }))
  const viewers = [
    { player: 1, friends: [], editor: false, inventory: true, route: true },
    { player: 2, friends: [1], editor: false, inventory: true, route: true },
    { player: 3, friends: [], editor: false, inventory: false, route: false },
    { player: 4, friends: [], editor: true, inventory: true, route: false },
  ]
  for (const order of [viewers, [...viewers].reverse()]) {
    const read = createWireFrame(world, 1)
    const views = order.map(({ player, friends, editor }) => read(unit, player, friends, editor).parts)
    // Позднее чтение союзника не должно дописать его маршрут в уже приготовленный кадр редактора.
    for (const [i, viewer] of order.entries()) {
      expect(views[i].has(Inventory.key)).toBe(viewer.inventory)
      expect(views[i].get(Path.key)).toBe(viewer.route ? '{"points":[5,6]}' : undefined)
      expect(read(neutral, viewer.player, viewer.friends, viewer.editor).parts.has(Path.key)).toBe(false)
    }
    const spectator = read(neutralOwner, 3, [], false).parts
    expect(read(neutralOwner, 0, [], false).parts.has(Path.key)).toBe(true)
    expect(spectator.has(Path.key)).toBe(false)
  }
})

test('противник видит место начавшегося развёртывания и содержимое ящика', () => {
  const world = new World()
  const entity = world.spawn(Owner({ player: 1 }), Inventory({ items: { metal: 5 } }), Deploys({ x: 7, y: 8 }))
  const seen = () => wireOf(world, entity, 2, 0).parts
  expect(seen().has(Deploys.key)).toBe(false)
  expect(seen().has(Inventory.key)).toBe(false)
  world.add(entity, Converting())
  world.add(entity, Drop)
  expect(JSON.parse(seen().get(Deploys.key)!)).toEqual({ x: 7, y: 8, misses: 0 })
  expect(JSON.parse(seen().get(Inventory.key)!).items).toEqual({ metal: 5 })
  const neutral = world.spawn(Drop, Inventory({ items: { metal: 9 } }))
  for (const player of [1, 2]) expect(JSON.parse(wireOf(world, neutral, player, 0).parts.get(Inventory.key)!).items).toEqual({ metal: 9 })
})

test('склад, очередь производства и цель стрелка видны только хозяину', () => {
  const host = testHost(createSim({ generator: DEFAULT_CONFIG, size: 256, fog: false }))
  const first = join(host)
  const second = join(host)
  host.advance(TICK)
  first.sim.advance(TICK)
  second.sim.advance(TICK)
  const mcv = unitsOf(host.sim, 1).find((entity) => host.sim.world.get(entity, Unit)!.type === 'mcv')!
  // Свой MCV — с очередью производства, чужой — без неё; сам юнит виден обоим.
  expect(first.sim.world.has(mcv, Producer)).toBe(true)
  expect(second.sim.world.has(mcv, Unit)).toBe(true)
  expect(second.sim.world.has(mcv, Producer)).toBe(false)

  // В кого целится стрелок, знает только хозяин.
  const soldier = unitsOf(host.sim, 1).find((entity) => host.sim.world.get(entity, Unit)!.type === 'infantry')!
  const enemy = unitsOf(host.sim, 2)[0]!
  host.sim.world.get(soldier, Armed)!.target = enemy
  const armedFor = (player: number) => JSON.parse(wireOf(host.sim.world, soldier, player, 0).parts.get(Armed.key)!)
  expect(armedFor(1).target).toBe(enemy)
  expect(armedFor(2)).not.toHaveProperty('target')
})
