import { expect, test } from 'bun:test'
import { DEFAULT_CONFIG } from '@kharos/engine/terrain'
import { createSim } from '@kharos/sim'
import { placeBuilding } from '@kharos/sim/base'
import {
  Armed, Beam, Building, Burst, Carrier, Converting, Deploys, Drop, Flight, Health, Inventory, Landing, Magazine, Owner, Path, Player, Position, Producer,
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

test('замена компонента и изменение списка на месте видны только в следующей сводке', () => {
  const world = new World()
  const id = world.spawn(Owner({ player: 1 }), Health({ value: 0.8 }), Carrier({ turrets: [10, 11] }))
  const other = world.spawn(Owner({ player: 1 }), Health({ value: 0.5 }))
  const first = createWireFrame(world, 7)(id, 1, [], false)
  world.remove(id, Health)
  world.add(id, Health({ value: 0.2 }))
  world.get(id, Carrier)!.turrets[0] = 12
  const next = createWireFrame(world, 7)
  const seen = next(id, 2, [], false).parts
  expect(JSON.parse(seen.get(Health.key)!)).toMatchObject({ value: 0.2 })
  expect(JSON.parse(seen.get(Carrier.key)!)).toEqual({ turrets: [12, 11] })
  expect(JSON.parse(first.parts.get(Carrier.key)!)).toEqual({ turrets: [10, 11] })
  expect(JSON.parse(next(other, 1, [], false).parts.get(Health.key)!)).toMatchObject({ value: 0.5 })
})

test('маршрут и крепления сохраняют отдельные снимки при замене списков и правке на месте', () => {
  const world = new World()
  const id = world.spawn(Owner({ player: 1 }), Carrier({ turrets: [8, 9] }), Path({ points: [8, 9] }))
  const read = () => createWireFrame(world, 7)
  const first = read()(id, 1, [], false)
  const path = world.get(id, Path)!
  const carrier = world.get(id, Carrier)!
  path.points = [8.0004, 9]
  carrier.turrets = [8, 9]
  expect(read()(id, 1, [], false).parts).toBe(first.parts)

  path.points[0] = -3.14159
  carrier.turrets[1] = 11
  const next = read()
  const enemy = next(id, 2, [], false)
  expect(enemy.parts.has(Path.key)).toBe(false)
  expect(enemy.parts.get(Carrier.key)).toBe('{"turrets":[8,11]}')
  expect(next(id, 2, [1], false).parts.get(Path.key)).toBe('{"points":[-3.142,9]}')
  expect(first.parts.get(Path.key)).toBe('{"points":[8,9]}')
  expect(first.parts.get(Carrier.key)).toBe('{"turrets":[8,9]}')

  carrier.turrets.pop()
  world.remove(id, Path)
  const stopped = read()(id, 1, [], false)
  expect(stopped.parts.has(Path.key)).toBe(false)
  expect(stopped.parts.get(Carrier.key)).toBe('{"turrets":[8]}')
  world.add(id, Path({ points: [1, 2] }))
  expect(read()(id, 1, [], false).parts.get(Path.key)).toBe('{"points":[1,2]}')
})

test('после world.set хост берёт актуальный снимок отслеживаемого счёта', () => {
  const world = new World()
  const account = world.spawn(Player({ id: 1, credits: 25 }))
  const read = () => JSON.parse(wireOf(world, account, 1, 7).parts.get(Player.key)!)
  expect(read().credits).toBe(25)
  world.set(account, Player, { credits: 5 })
  expect(read().credits).toBe(5)
})

test('две рассылки в одном тике различают правки здания с учётом сетевого округления', () => {
  const world = new World()
  const id = placeBuilding(world, 'pipe', 0, 0, 1)
  const first = createWireFrame(world, 7)
  const pipe = first.quiet(id)!
  expect(pipe).toBeDefined()
  expect(first(id, 1, [], false)).toBe(pipe)
  world.get(id, Health)!.value = 0.9999
  expect(createWireFrame(world, 7).quiet(id)).toBe(pipe)
  world.get(id, Health)!.value = 0.75
  const next = createWireFrame(world, 7)
  expect(next.quiet(id)).not.toBe(pipe)
  expect(JSON.parse(next(id, 2, [], false).parts.get(Health.key)!)).toMatchObject({ value: 0.75 })
  world.add(id, Path({ points: [8, 8] }))
  expect(createWireFrame(world, 7).quiet(id)).toBeUndefined()
})

test('пассивная сводка учитывает каждое открытое поле и пропускает скрытый тик попадания', () => {
  const world = new World()
  const id = world.spawn(Position, Building, Health, Owner({ player: 1 }))
  const read = () => createWireFrame(world, 7).quiet(id)!
  const first = read()
  world.get(id, Health)!.hit = 6
  expect(read()).toBe(first)
  for (const patch of [{ phase: 3 }, { level: 2 }, { type: 'pipe' as const }]) {
    world.set(id, Building, patch)
    const next = read()
    expect(JSON.parse(next.parts.get(Building.key)!)).toMatchObject(patch)
    expect(read()).toBe(next)
  }
  for (const patch of [{ value: 0.5 }, { max: 0.8 }, { repairable: false }, { regen: 0.01 }]) {
    world.set(id, Health, patch)
    const next = read()
    expect(JSON.parse(next.parts.get(Health.key)!)).toMatchObject(patch)
    expect(read()).toBe(next)
  }
  world.set(id, Owner, { player: 2 })
  expect(read().owner).toBe(2)
  expect(JSON.parse(read().parts.get(Owner.key)!)).toEqual({ player: 2 })
  expect(JSON.parse(first.parts.get(Owner.key)!)).toEqual({ player: 1 })
})

test('обе вкладки узнают о переносе пассивного здания и смене владельца в кадре изменения', () => {
  const sim = createSim({ generator: { ...DEFAULT_CONFIG, blank: true }, size: 32, fog: false })
  try {
    const { world } = sim
    const id = placeBuilding(world, 'pipe', 0, 0, 1)
    const host = testHost(sim, undefined, { players: { a: 1, b: 2 }, names: {} })
    const clients = [join(host, 'a').sim, join(host, 'b').sim]
    const advance = () => {
      host.advance(TICK)
      for (const client of clients) client.advance(TICK)
    }
    advance()
    world.get(id, Position)!.x = 0.0001
    advance()
    expect(host.sending.motions).toBe(0)
    expect(host.sending.checked).toBe(0)
    world.set(id, Position, { x: 1.25, y: -2 })
    advance()
    expect(host.sending.motions).toBe(2)
    for (const client of clients) expect(client.world.get(id, Position)).toMatchObject({ x: 1.25, y: -2 })
    world.set(id, Owner, { player: 2 })
    advance()
    for (const client of clients) expect(client.world.get(id, Owner)?.player).toBe(2)
  } finally { sim.destroy() }
})

test('сводки разных тиков сохраняют прежние координаты, права на путь и цель при изменениях на месте', () => {
  const world = new World()
  const id = world.spawn(Owner({ player: 1 }), Position(), Unit(), Armed({ target: 9, cooldown: 4 }), Path({ points: [5, 6] }))
  const first = createWireFrame(world, 7)
  const own = first(id, 1, [], false)
  const foreign = first(id, 2, [], false)
  world.get(id, Position)!.x = 2
  world.get(id, Armed)!.cooldown--
  const second = createWireFrame(world, 8)
  const other = second(id, 2, [], false)
  expect(other.motion).not.toEqual(foreign.motion)
  expect(other.parts).toBe(foreign.parts)
  expect(other.parts.has(Path.key)).toBe(false)
  expect(JSON.parse(other.parts.get(Armed.key)!)).toEqual({ until: 11 })
  expect(second(id, 2, [1], false).parts).toBe(own.parts)
  expect(second(id, 2, [], true).parts.has(Path.key)).toBe(false)

  world.get(id, Path)!.points[0] = 8
  world.get(id, Armed)!.target = 10
  world.set(id, Owner, { player: 2 })
  const third = createWireFrame(world, 8)
  expect(third(id, 1, [], false).parts.has(Path.key)).toBe(false)
  expect(JSON.parse(third(id, 2, [], false).parts.get(Path.key)!)).toEqual({ points: [8, 6] })
  expect(JSON.parse(third(id, 2, [], false).parts.get(Armed.key)!)).toEqual({ target: 10, until: 11 })
  expect(JSON.parse(own.parts.get(Path.key)!)).toEqual({ points: [5, 6] })
  expect(JSON.parse(own.parts.get(Armed.key)!)).toEqual({ target: 9, until: 11 })
  expect(JSON.parse(foreign.parts.get(Armed.key)!)).toEqual({ until: 11 })
})

test('изменение одного закрытого поля доходит союзнику и не меняет прежний кадр владельца', () => {
  const world = new World()
  const id = world.spawn(Owner({ player: 1 }), Magazine({ ammo: 3 }))
  const before = wireOf(world, id, 1, 4)
  world.get(id, Magazine)!.ammo--
  const next = createWireFrame(world, 4)
  expect(next(id, 2, [], false).parts.has(Magazine.key)).toBe(false)
  const ally = next(id, 2, [1], false)
  expect(JSON.parse(ally.parts.get(Magazine.key)!)).toEqual({ ammo: 2 })
  expect(JSON.parse(before.parts.get(Magazine.key)!)).toEqual({ ammo: 3 })
})

test('снятый путь исчезает при возврате здания к пассивной сводке', () => {
  const world = new World()
  const id = placeBuilding(world, 'pipe', 2, 2, 1)
  world.add(id, Path({ points: [4, 4] }))
  const before = wireOf(world, id, 1, 0)
  world.remove(id, Path)
  const next = createWireFrame(world, 0)
  expect(next.quiet(id)).toBeDefined()
  expect(next(id, 1, [], false).parts.has(Path.key)).toBe(false)
  expect(before.parts.has(Path.key)).toBe(true)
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
    if (component === Landing) world.set(entity, Landing, { height: 0.5 })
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
    'Deposit', 'Dig', 'Doomed', 'Drop', 'Gate', 'Glare', 'Health', 'Landing', 'Mark', 'Missile', 'Off', 'Owner',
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

test('полётный запас получает своя сторона без адреса станции, чужой наблюдатель его не видит', () => {
  const world = new World()
  const id = world.spawn(Owner({ player: 1 }), Flight({ seconds: 5.2, station: 500, phase: 'returning', destination: { x: 7, y: 1 } }))
  const read = createWireFrame(world, 7)
  const expected = { seconds: 6, phase: 'returning' }
  expect(JSON.parse(read(id, 1, [], false).parts.get(Flight.key)!)).toEqual(expected)
  expect(JSON.parse(read(id, 2, [1], false).parts.get(Flight.key)!)).toEqual(expected)
  expect(read(id, 2, [], false).parts.has(Flight.key)).toBe(false)
  expect(read(id, 0, [], false).parts.has(Flight.key)).toBe(false)
})
