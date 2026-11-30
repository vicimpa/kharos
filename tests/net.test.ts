import { afterEach, beforeEach, expect, spyOn, test } from 'bun:test'
import { DEFAULT_CONFIG, saveLand, tileBytes } from '@kharos/engine/terrain'
import { createHost, type Host, type HostSave } from '@kharos/session/host'
import { FACING, MOTION_FIELDS, POSITION, SPAN_MOST, decodeDelta, encodeDelta } from '@kharos/session/codec'
import { decodeServer } from '@kharos/session/protocol'
import * as saveFile from '@kharos/session/save'
import { WEAPONS, type WeaponType } from '@kharos/sim/weapons'
import { createReplica, type Replica } from '@kharos/session/replica'
import { Armed, Building, Ghost, Health, Inventory, NO_PAVE, Owner, Path, Player, Position, Producer, Unit, canDeploy, createSim, creditsOf, isWalkable, paveCode, shownTo, unitSight } from '@kharos/sim'
import { STARTING_CREDITS } from '@kharos/sim/economy'
import { Batch, Beam, Burst, Converting, Deploys, Drop, Mark, Missile, Orders, SAVED, Scan, Shot } from '@kharos/sim/components'
import { turretsOf } from '@kharos/sim/turrets'
import { connectAll } from '@kharos/sim/piping'
import { createWireFrame, rememberedWire, wireOf } from '@kharos/session/wire'
import { createBuildMemory } from '@kharos/sim/buildMemory'
import { offerAlliance, exitAlliance } from '@kharos/sim/allies'
import { World, type Entity } from '@kharos/engine/ecs'
import { placeBuilding } from '@kharos/sim/buildings'
import { spawnUnit } from '@kharos/sim/units'
import { throughJson } from './throughJson'

const STEP = 1 / 20

// Хост ставит игроков в случайные места: тестам нужны одни и те же при каждом прогоне.
const random = Math.random
beforeEach(() => {
  let seed = 7
  Math.random = () => (seed = (seed * 16807) % 2147483647) / 2147483647
})
afterEach(() => {
  Math.random = random
})

/** Клиент, подключённый к хосту напрямую, без сокета: сообщения ходят так же, текстом. */
function join(host: Host, id?: string, name?: string) {
  let replica: Replica | undefined
  let issued: string | undefined
  const peer = host.join(
    (data) => {
      const message = decodeServer(data)
      if (message.type === 'welcome' && !replica) {
        issued = message.id
        replica = createReplica(message, (reply) => peer.receive(reply), () => peer.leave())
      } else replica!.receive(message)
    },
    id,
    name,
  )
  return { peer, sim: replica!, id: issued! }
}

const unitsOf = (sim: Pick<Replica, 'world'>, player: number) => {
  const units: Entity[] = []
  for (const [entity] of sim.world.query(Unit)) if (sim.world.get(entity, Owner)?.player === player) units.push(entity)
  return units
}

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

test('реплики продолжают групповую атаку из KHRS: башни носителя теряют ушедшую в туман цель, транспорт сохраняет маршрут', async () => {
  const initial = createSim({ size: 128, generator: { ...DEFAULT_CONFIG, blank: true } })
  const carrier = spawnUnit(initial, 'carrier', 1, 0, 0)
  const flak = spawnUnit(initial, 'flak', 1, 0, 4)
  const truck = spawnUnit(initial, 'truck', 1, 0, 6)
  const scout = spawnUnit(initial, 'truck', 1, 13, 2)
  const enemy = spawnUnit(initial, 'truck', 2, 15, 0)
  const guns = turretsOf(initial, carrier).filter(entity => initial.world.has(entity, Armed))
  expect(guns).toHaveLength(3)

  let host = createHost(initial, undefined, { players: { first: 1, second: 2 }, names: {} })
  let first = join(host, 'first')
  let second = join(host, 'second')
  const view = { left: -12, top: -10, right: 20, bottom: 13 }
  first.sim.view(view)
  const advance = () => {
    host.advance(STEP)
    first.sim.advance(STEP)
    second.sim.advance(STEP)
  }
  for (let i = 0; i < 5; i++) advance()
  const seen = first.sim.world.get(enemy, Position)!
  expect(seen).toBeDefined()
  // Те же координатные приказы, которые отправляет ПКМ по полю. Третья команда — Shift+ПКМ по видимой цели.
  first.sim.send(1, { type: 'order', units: [carrier], x: -3, y: 0 })
  first.sim.send(1, { type: 'order', units: [flak, truck], x: -28, y: 5 })
  first.sim.send(1, { type: 'order', units: [carrier, flak, truck], x: seen.x, y: seen.y, queue: true })
  advance()
  expect(first.sim.world.get(carrier, Orders)?.list[0]?.command).toMatchObject({ type: 'attack', target: enemy, visibleOnly: true })
  for (const other of [truck, flak]) expect(first.sim.world.get(other, Orders)?.list ?? []).toBeEmpty()

  const { sim: snapshot, ...players } = host.save()
  const file = await saveFile.decodeSave(await saveFile.encodeSave(snapshot, { HOST: players }))
  first.sim.destroy()
  second.sim.destroy()
  initial.destroy()
  host = createHost(createSim(file.save), undefined, saveFile.readJson<Omit<HostSave, 'sim'>>(file.sections.get('HOST'))!)
  first = join(host, 'first')
  second = join(host, 'second')
  first.sim.view(view)
  const locked = () => guns.every(gun => first.sim.world.get(gun, Armed)?.target === enemy)
  for (let i = 0; i < 140 && !locked(); i++) advance()
  expect(locked()).toBe(true)
  for (const other of [truck, flak]) expect(first.sim.world.has(other, Path)).toBe(true)
  // Разведчик отходит, а противник уезжает по приказу второго игрока. Их координаты напрямую не правятся.
  first.sim.send(1, { type: 'order', units: [scout], x: -25, y: 15 })
  second.sim.send(2, { type: 'order', units: [enemy], x: 48, y: 0 })
  for (let i = 0; i < 160 && first.sim.world.has(enemy, Unit); i++) advance()
  expect(first.sim.world.has(enemy, Unit)).toBe(false)
  expect(second.sim.world.has(enemy, Unit)).toBe(true)
  for (let i = 0; i < 8 && guns.some(gun => first.sim.world.get(gun, Armed)?.target === enemy); i++) advance()
  for (const gun of guns) {
    expect(host.sim.world.get(gun, Armed)).toMatchObject({ target: -1, ordered: false })
    expect(first.sim.world.get(gun, Armed)?.target).toBe(-1)
  }
  // За границей обзора цель меняет курс. Свой путь носителя может довести его лишь к прежней видимой точке.
  const lastGoal = host.sim.world.get(carrier, Path)?.goalY
  second.sim.send(2, { type: 'order', units: [enemy], x: 48, y: -25 })
  const hiddenTargets = new Set<number>()
  for (let i = 0; i < 60; i++) {
    advance()
    for (const gun of guns) hiddenTargets.add(host.sim.world.get(gun, Armed)!.target)
  }
  expect([...hiddenTargets]).toEqual([-1])
  expect(second.sim.world.get(enemy, Position)!.y).toBeLessThan(-1)
  expect(first.sim.world.has(enemy, Unit)).toBe(false)
  expect(host.sim.world.get(carrier, Path)?.goalY ?? lastGoal).toBe(lastGoal)
  first.sim.destroy()
  second.sim.destroy()
  host.sim.destroy()
})

/** Противник стреляет и меняет курс. Свой разведчик, если есть, видит его из-за пределов огня носителя. */
function retreatAfterShot(scout: boolean) {
  const initial = createSim({ size: 128, generator: { ...DEFAULT_CONFIG, blank: true } })
  const carrier = spawnUnit(initial, 'carrier', 1, 0, 0)
  const enemy = spawnUnit(initial, 'artillery', 2, 10, 0)
  if (scout) spawnUnit(initial, 'truck', 1, 14, -3)
  const guns = turretsOf(initial, carrier).filter(entity => initial.world.has(entity, Armed))
  const host = createHost(initial, undefined, { players: { first: 1, second: 2 }, names: {} })
  const first = join(host, 'first')
  const second = join(host, 'second')
  first.sim.view({ left: -16, top: -15, right: 18, bottom: 15 })
  const advance = () => { host.advance(STEP); first.sim.advance(STEP); second.sim.advance(STEP) }
  for (let i = 0; i < 4; i++) advance()
  expect(first.sim.world.has(enemy, Unit)).toBe(scout)
  const health = first.sim.world.get(carrier, Health)!.value
  second.sim.send(2, { type: 'order', units: [enemy], ...second.sim.world.get(carrier, Position)! })
  for (let i = 0; i < 100 && !host.sim.world.get(enemy, Armed)?.cooldown; i++) advance()
  expect(host.sim.world.get(enemy, Armed)!.cooldown).toBeGreaterThan(0)
  second.sim.send(2, { type: 'order', units: [enemy], x: 27, y: -15 })
  let everSeen = false
  let answered = false
  for (let i = 0; i < 80; i++) {
    advance()
    everSeen ||= first.sim.world.has(enemy, Unit)
    if (first.sim.world.get(carrier, Health)!.value < health && guns.some(gun => first.sim.world.get(gun, Armed)?.target === enemy)) answered = true
  }
  expect(first.sim.world.get(carrier, Health)!.value).toBeLessThan(health)
  if (!scout) {
    // Затем противник сам заезжает в обзор и досягаемость ракет. Башни находят его обычным поиском.
    second.sim.send(2, { type: 'order', units: [enemy], x: 3, y: 2 })
    let reacquired = false
    for (let i = 0; i < 300 && !reacquired; i++) {
      advance()
      reacquired = first.sim.world.has(enemy, Unit) && guns.some(gun => first.sim.world.get(gun, Armed)?.target === enemy)
    }
    expect(reacquired).toBe(true)
  }
  first.sim.destroy()
  second.sim.destroy()
  initial.destroy()
  return { everSeen, answered }
}

test('после попадания из тумана башни носителя не выдают в реплику цель, которую игрок не видел', () => {
  expect(retreatAfterShot(false)).toEqual({ everSeen: false, answered: false })
})

test('после попадания от видимой разведчиком артиллерии башни носителя отвечают на огонь', () => {
  expect(retreatAfterShot(true)).toEqual({ everSeen: true, answered: true })
})

test('клиент получает мир сразу после подключения', () => {
  const host = createHost(createSim({ generator: DEFAULT_CONFIG, size: 256 }))
  const { peer, sim } = join(host)
  sim.advance(0)
  expect(peer.player).toBe(1)
  expect(unitsOf(sim, 1).length).toBe(unitsOf(host.sim, 1).length)
  expect(unitsOf(sim, 1).length).toBeGreaterThan(0)
})

test('клиент получает только то, что видит: чужую базу вдали — нет, а подошедшего врага — да', () => {
  const host = createHost(createSim({ generator: DEFAULT_CONFIG, size: 256 }))
  const first = join(host)
  const second = join(host)
  host.advance(STEP)
  first.sim.advance(STEP)
  expect(unitsOf(first.sim, 2)).toEqual([])
  // Игрок 2 подогнал юнита вплотную к юниту игрока 1.
  const [own] = unitsOf(first.sim, 1)
  const [foe] = unitsOf(host.sim, 2)
  Object.assign(host.sim.world.get(foe, Position)!, first.sim.world.get(own, Position)!)
  host.advance(STEP)
  first.sim.advance(STEP)
  expect(unitsOf(first.sim, 2)).toEqual([foe])
  // Счёт чужого игрока не приходит никогда.
  expect(second.peer.player).toBe(2)
  expect(Array.from(first.sim.world.query(Player), ([, player]) => player.id)).toEqual([1])
})

test('приказ клиента выполняет сервер, а клиент видит результат', () => {
  const host = createHost(createSim({ generator: DEFAULT_CONFIG, size: 256 }))
  const { sim } = join(host)
  sim.advance(0)
  // Багги: техника, обрыв ей закрыт, но узкий проход у края ей не тесен — не то что MCV.
  const unit = unitsOf(sim, 1).find((entity) => sim.world.get(entity, Unit)?.type === 'buggy')!
  const from = { ...sim.world.get(unit, Position)! }

  // Куда-нибудь в три тайла, куда технике можно: рядом может быть обрыв.
  const target = [[3, 0], [-3, 0], [0, 3], [0, -3]]
    .map(([dx, dy]) => ({ x: Math.floor(from.x) + dx, y: Math.floor(from.y) + dy }))
    .find(({ x, y }) => isWalkable(host.sim, x, y))!
  sim.send(1, { type: 'move', units: [unit], x: target.x, y: target.y })
  // Сама копия мир не считает: без сервера юнит стоит.
  sim.advance(1)
  expect(sim.world.get(unit, Position)).toEqual(from)

  for (let i = 0; i < 40; i++) {
    host.advance(STEP)
    sim.advance(STEP)
  }
  expect(sim.time.tick).toBe(host.sim.time.tick)
  // Место приходит округлённым до тысячной тайла, см. wire.ts.
  const there = host.sim.world.get(unit, Position)!
  expect(sim.world.get(unit, Position)!.x).toBeCloseTo(there.x, 2)
  expect(sim.world.get(unit, Position)!.y).toBeCloseTo(there.y, 2)
  expect(Math.hypot(there.x - from.x, there.y - from.y)).toBeGreaterThan(1)
})

test('чужими юнитами клиент не командует', () => {
  const host = createHost(createSim({ generator: DEFAULT_CONFIG, size: 256 }))
  const first = join(host)
  const second = join(host)
  expect(second.peer.player).toBe(2)
  second.sim.advance(0)
  // Юнитов первого игрока второй не видит — они далеко, — но номер юнита можно и угадать.
  expect(unitsOf(second.sim, 1)).toEqual([])
  first.sim.advance(0)
  const [unit] = unitsOf(first.sim, 1)
  const from = { ...first.sim.world.get(unit, Position)! }

  second.sim.send(2, { type: 'move', units: [unit], x: Math.floor(from.x) + 3, y: Math.floor(from.y) })
  for (let i = 0; i < 20; i++) host.advance(STEP)
  first.sim.advance(STEP)
  expect(first.sim.world.get(unit, Position)).toEqual(from)
})

test('вернувшийся игрок получает прежние юниты, а мусор из сети сервер не роняет', () => {
  const host = createHost(createSim({ generator: DEFAULT_CONFIG, size: 256 }))
  const first = join(host)
  first.peer.receive('не JSON')
  first.peer.receive('null')
  first.peer.receive('{"type":"command","command":{"type":"move","units":"все"}}')
  first.peer.receive('{"type":"command","command":7}')
  host.advance(STEP)
  const size = host.sim.world.size
  first.peer.leave()
  expect(host.peers).toBe(0)

  const again = join(host, first.id)
  expect(again.peer.player).toBe(1)
  expect(again.id).toBe(first.id)
  // Счёт приходит и вернувшемуся: кредиты на полосе — из копии мира, а не с хоста.
  again.sim.advance(0)
  expect(creditsOf(again.sim, 1)).toBe(STARTING_CREDITS)
  expect(host.sim.world.size).toBe(size)
  // Чужой id хост не знает: это новый игрок со своим id.
  const stranger = join(host, 'выдуманный')
  expect(stranger.peer.player).toBe(2)
  expect(stranger.id).not.toBe('выдуманный')
})

test('между тиками копия ведёт alpha, а пропавшее соединение останавливает игру', () => {
  const host = createHost(createSim({ generator: DEFAULT_CONFIG, size: 256 }))
  const { sim } = join(host)
  sim.advance(0)
  expect(sim.time.alpha).toBe(0)
  sim.advance(STEP / 2)
  expect(sim.time.alpha).toBeCloseTo(0.5)
  sim.advance(STEP)
  expect(sim.time.alpha).toBe(1)
  sim.fail('обрыв')
  expect(() => sim.advance(STEP)).toThrow('обрыв')
})

test('запоздалая распаковка карты принадлежит только тому миру, который её запросил', async () => {
  const welcome = { type: 'welcome' as const, step: STEP, player: 1, options: { generator: DEFAULT_CONFIG, size: 96 } }
  const replica = createReplica(welcome, () => {}, () => {})
  const world = replica.world
  const pending = new Map<Uint8Array, Promise<Uint8Array<ArrayBuffer>>>()
  const original = saveFile.inflate
  const inflate = spyOn(saveFile, 'inflate').mockImplementation(data => pending.get(data) ?? original(data))
  const receive = () => {
    const data = new Uint8Array()
    const request = Promise.withResolvers<Uint8Array<ArrayBuffer>>()
    pending.set(data, request.promise)
    replica.receive({ type: 'land', data })
    return request
  }
  try {
    const old = receive()
    replica.receive({ ...welcome, player: 2, step: 0.1, options: { ...welcome.options, height: 48 }, editor: true, keep: true })
    const bytes = new Uint8Array(saveLand(replica.land))
    const current = receive()
    replica.receive({ type: 'tiles', edits: [0, 0, 1, 2, 0, 4] })
    current.resolve(bytes)
    old.reject(new Error('Старое сжатие'))
    await Promise.allSettled([current.promise, old.promise])
    expect(replica.advance(0)).toBe(0)
    expect(replica.world).toBe(world)
    expect(replica).toMatchObject({ generation: 1, editor: true, kept: true, time: { step: 0.1 }, bounds: { top: -24, bottom: 24 } })
    expect(tileBytes(replica.land, 0, 0)).toEqual([1, 2, 0, 4])

    replica.receive(welcome)
    const failed = receive()
    failed.reject(new Error('Ошибка текущего мира'))
    await Promise.allSettled([failed.promise])
    expect(() => replica.advance(0)).toThrow('Ошибка текущего мира')
    replica.receive(welcome)
    expect(replica.advance(0)).toBe(0)
    const closing = receive()
    const beforeClose = replica.land
    replica.destroy()
    closing.resolve(bytes)
    await closing.promise
    expect(replica.land).toBe(beforeClose)
  } finally {
    replica.destroy()
    inflate.mockRestore()
  }
})

test('сетевая сетка находит край здания и точку попадания, скрывая чужой груз в трубах', () => {
  const sim = createSim({ generator: { ...DEFAULT_CONFIG, blank: true }, size: 128 })
  const { world } = sim
  spawnUnit(sim, 'buggy', 1, 16 + unitSight('buggy'), 0)
  const players = Object.fromEntries(Array.from({ length: 8 }, (_, i) => [`test-${i + 1}`, i + 1]))
  const host = createHost(sim, undefined, { players, names: {} })
  const client = join(host, 'test-1')
  for (let player = 2; player <= 8; player++) host.join(() => {}, `test-${player}`)
  const yard = placeBuilding(world, 'metalYard', 15, 0, 2)
  const shot = world.spawn(Shot({ player: 2, fromX: -40, fromY: 0, toX: 16, toY: 0, life: 10 }))
  const batch = world.spawn(Batch({ resource: 'metal', amount: 1, arrive: 10 }), Owner({ player: 2 }))
  const mark = world.spawn(Mark({ player: 2, viewers: [1], until: 10 }), Position({ x: -40, y: 0 }))
  const missile = world.spawn(Missile({ fromX: -60, fromY: 20, toX: -40, toY: 30 }), Owner({ player: 2 }))
  expect(sim.vision.sees(1, 15, 0)).toBe(false)
  expect(sim.vision.sees(1, 16, 0)).toBe(true)
  host.advance(STEP)
  client.sim.advance(STEP)
  expect(client.sim.world.has(yard, Building)).toBe(true)
  expect(client.sim.world.has(shot, Shot)).toBe(true)
  expect(client.sim.world.has(mark, Mark)).toBe(true)
  expect(client.sim.world.has(missile, Missile)).toBe(true)
  expect(client.sim.world.alive(batch)).toBe(false)
})

test('чужое здание, ушедшее в туман, остаётся призраком, пока место не увидят снова', () => {
  const host = createHost(createSim({ generator: DEFAULT_CONFIG, size: 256 }))
  const first = join(host)
  join(host)
  host.advance(STEP)
  // Все юниты игрока 1 ходят вместе: сдвинуть его глаза — значит сдвинуть их всех.
  const eyes = unitsOf(host.sim, 1).map((entity) => host.sim.world.get(entity, Position)!)
  const shift = (dx: number) => eyes.forEach((position) => (position.x += dx))
  const { x, y } = eyes[0]
  const yard = placeBuilding(host.sim.world, 'khariteVault', Math.floor(x) + 2, Math.floor(y), 2)
  const step = () => {
    host.advance(STEP)
    first.sim.advance(STEP)
  }
  // Обзор пересчитывается раз в несколько тиков: столько и ждём, чтобы хост заметил перемену.
  const settle = () => {
    for (let i = 0; i < 5; i++) step()
  }
  step()
  expect(first.sim.world.has(yard, Building)).toBe(true)
  expect(first.sim.world.has(yard, Ghost)).toBe(false)

  // Юниты ушли — хост заменяет живое здание последним наблюдением.
  shift(-60)
  settle()
  expect(first.sim.world.has(yard, Ghost)).toBe(true)

  // Здание снесли в тумане: клиент узнаёт об этом, только вернувшись.
  host.sim.world.destroy(yard)
  step()
  expect(first.sim.world.has(yard, Ghost)).toBe(true)
  shift(60)
  settle()
  expect(first.sim.world.alive(yard)).toBe(false)
})

test('новая разведка заменяет призрак актуальным состоянием стоящего здания', () => {
  const host = createHost(createSim({ generator: DEFAULT_CONFIG, size: 256 }))
  const first = join(host)
  join(host)
  host.advance(STEP)
  const eyes = unitsOf(host.sim, 1).map((entity) => host.sim.world.get(entity, Position)!)
  const shift = (dx: number) => eyes.forEach((position) => (position.x += dx))
  const { x, y } = eyes[0]
  const yard = placeBuilding(host.sim.world, 'khariteVault', Math.floor(x) + 2, Math.floor(y), 2)
  const settle = () => {
    for (let i = 0; i < 8; i++) host.advance(STEP)
    first.sim.advance(0)
  }
  settle()
  expect(first.sim.world.has(yard, Ghost)).toBe(false)
  shift(-60)
  settle()
  expect(first.sim.world.has(yard, Ghost)).toBe(true)
  host.sim.world.set(yard, Building, { level: 2 })
  settle()
  expect(first.sim.world.get(yard, Building)?.level).toBe(1)
  shift(60)
  settle()
  expect(first.sim.world.has(yard, Ghost)).toBe(false)
  expect(first.sim.world.get(yard, Building)?.level).toBe(2)
})

test('после выхода из союза скрытое изменение и уничтожение сохраняют прежнее наблюдение для обеих вкладок', () => {
  const host = createHost(createSim({ generator: DEFAULT_CONFIG, size: 256 }))
  const first = join(host)
  const second = join(host)
  const positionOf = (player: number) => host.sim.world.get(unitsOf(host.sim, player)[0], Position)!
  const { x, y } = positionOf(2)
  const near = positionOf(1)
  const live = placeBuilding(host.sim.world, 'khariteVault', Math.floor(near.x), Math.floor(near.y), 2)
  const far = placeBuilding(host.sim.world, 'khariteVault', Math.floor(x), Math.floor(y), 2)
  const lost = placeBuilding(host.sim.world, 'khariteVault', Math.floor(x) + 2, Math.floor(y), 2)
  offerAlliance(host.sim, 1, 2)
  offerAlliance(host.sim, 2, 1)
  for (let i = 0; i < 16; i++) host.advance(STEP)
  first.sim.advance(0)
  expect(first.sim.world.has(far, Inventory)).toBe(true)
  expect(first.sim.world.has(live, Inventory)).toBe(true)
  exitAlliance(host.sim, 1)
  host.sim.world.set(far, Building, { level: 3 })
  host.sim.world.destroy(lost)
  host.advance(STEP)
  const rejoined = join(host, first.id)
  for (const { sim } of [first, rejoined]) {
    sim.advance(0)
    expect(sim.world.get(far, Building)?.level).toBe(1)
    expect(sim.world.has(far, Ghost)).toBe(true)
    expect(sim.world.has(lost, Ghost)).toBe(true)
    expect(sim.world.has(far, Inventory)).toBe(false)
    expect(sim.world.has(live, Inventory)).toBe(false)
    expect(sim.world.has(live, Ghost)).toBe(false)
    expect(sim.world.has(live, Building)).toBe(true)
  }
  // Владелец получает изменение уровня с обычной частотой сверки спокойного здания.
  for (let i = 0; i < 20; i++) host.advance(STEP)
  second.sim.advance(0)
  expect(second.sim.world.get(far, Building)?.level).toBe(3)
})

test('вернувшийся игрок видит призраками чужие здания, разведанные раньше, — и после перезапуска сервера', () => {
  const host = createHost(createSim({ generator: DEFAULT_CONFIG, size: 256 }))
  const first = join(host)
  join(host)
  host.advance(STEP)
  const eyes = unitsOf(host.sim, 1).map((entity) => host.sim.world.get(entity, Position)!)
  const shift = (dx: number) => eyes.forEach((position) => (position.x += dx))
  const { x, y } = eyes[0]
  const yard = placeBuilding(host.sim.world, 'khariteVault', Math.floor(x) + 2, Math.floor(y), 2)
  const settle = () => {
    for (let i = 0; i < 8; i++) host.advance(STEP)
  }
  settle()
  shift(-60)
  settle()
  first.peer.leave()

  // Здание в тумане: новая вкладка его не видит, но хост помнит, каким игрок видел его последний раз.
  const again = join(host, first.id)
  again.sim.advance(0)
  expect(again.sim.world.has(yard, Ghost)).toBe(true)
  expect(again.sim.world.get(yard, Building)?.type).toBe('khariteVault')
  expect(again.sim.world.get(yard, Position)).toEqual({ x: Math.floor(x) + 2, y: Math.floor(y) })
  // Чужой склад — тайна хозяина и в памяти.
  expect(host.sim.world.has(yard, Inventory)).toBe(true)
  expect(again.sim.world.has(yard, Inventory)).toBe(false)
  again.peer.leave()

  const save = throughJson(host.save()) as HostSave
  const restarted = join(createHost(createSim(save.sim), undefined, save), first.id)
  restarted.sim.advance(0)
  expect(restarted.sim.world.has(yard, Ghost)).toBe(true)

  // Здание снесли, и юниты игрока увидели пустое место, пока его самого не было: призрака больше нет.
  host.sim.world.destroy(yard)
  settle()
  const absent = join(host, first.id)
  absent.sim.advance(0)
  expect(absent.sim.world.has(yard, Ghost)).toBe(true)
  absent.peer.leave()
  shift(60)
  settle()
  shift(-60)
  settle()
  const back = join(host, first.id)
  back.sim.advance(0)
  expect(back.sim.world.alive(yard)).toBe(false)
})

test('вернувшийся игрок получает карту, разведанную раньше', () => {
  const host = createHost(createSim({ generator: DEFAULT_CONFIG, size: 256 }))
  const first = join(host)
  host.advance(STEP)
  first.sim.advance(STEP)
  const [unit] = unitsOf(first.sim, 1)
  const { x, y } = first.sim.world.get(unit, Position)!
  first.peer.leave()

  const again = join(host, first.id)
  // Ещё ни одного мира от хоста, а разведанное уже есть.
  expect(again.sim.vision.explored(1, x, y)).toBe(true)
  expect(again.sim.vision.explored(1, x + 100, y)).toBe(false)
})

test('игроки видят ники друг друга и кто из них в сети', () => {
  const host = createHost(createSim({ generator: DEFAULT_CONFIG, size: 256 }))
  const first = join(host, undefined, '  Вася\u0007 ')
  const second = join(host)
  expect(first.sim.players).toEqual([
    { player: 1, name: 'Вася', online: true },
    { player: 2, name: 'Игрок 2', online: true },
  ])
  second.peer.leave()
  expect(first.sim.players[1].online).toBe(false)
  // Вернулся без ника — ник прежний.
  const back = join(host, second.id, 'Петя')
  expect(back.sim.players[1]).toEqual({ player: 2, name: 'Петя', online: true })
  expect(join(host, first.id).sim.players[0].name).toBe('Вася')
})

test('сохранённый сервер после перезапуска узнаёт игроков по id, помнит ники и не путает номера новых', () => {
  const host = createHost(createSim({ generator: DEFAULT_CONFIG, size: 256 }))
  const first = join(host, undefined, 'Вася')
  join(host, undefined, 'Петя').peer.leave()
  host.advance(STEP * 4)
  const units = unitsOf(first.sim, 1).length
  const save = throughJson(host.save()) as HostSave

  const restarted = createHost(createSim(save.sim), undefined, save)
  const back = join(restarted, first.id)
  expect(back.peer.player).toBe(1)
  expect(unitsOf(back.sim, 1).length).toBe(units)
  expect(back.sim.players).toEqual([
    { player: 1, name: 'Вася', online: true, safe: true },
    { player: 2, name: 'Петя', online: false, safe: true },
  ])
  expect(join(restarted).peer.player).toBe(3)
})

test('мир клиента, собранный из изменений, совпадает с тем, что игрок видит на хосте', () => {
  const host = createHost(createSim({ generator: DEFAULT_CONFIG, size: 256 }))
  const first = join(host)
  const second = join(host)
  first.sim.advance(0)
  second.sim.advance(0)
  // Юниты обоих едут навстречу друг другу: появляются в обзоре, двигаются, уходят, стреляют.
  const target = host.sim.world.get(unitsOf(host.sim, 2)[0]!, Position)!
  const start = host.sim.world.get(unitsOf(host.sim, 1)[0]!, Position)!
  first.sim.send(1, { type: 'move', units: unitsOf(first.sim, 1), x: Math.floor(target.x), y: Math.floor(target.y) })
  second.sim.send(2, { type: 'move', units: unitsOf(second.sim, 2), x: Math.floor(start.x), y: Math.floor(start.y) })
  // Сравнивается то, что уходит в сеть: хост шлёт не все поля и округляет дробные, см. wire.ts.
  const wired = (world: Replica['world'], player: number, keep: (entity: Entity) => boolean) =>
    [...world.all]
      .filter(keep)
      .sort((a, b) => a - b)
      .map((entity) => {
        const { parts, motion } = wireOf(world, entity, player, 0)
        return [entity, { ...Object.fromEntries([...parts].map(([key, json]) => [key, JSON.parse(json)])), motion }]
      })
      .filter(([, data]) => Object.keys(data).length > 1 || (data as { motion?: unknown }).motion)
  const seen = (sim: Replica, player = 1) => wired(sim.world, player, (entity) => !sim.world.has(entity, Ghost))
  const truth = (player: number) => wired(host.sim.world, player, (entity) => shownTo(host.sim, player, entity))
  for (let tick = 1; tick <= 600; tick++) {
    host.advance(STEP)
    // Первый клиент применяет каждое изменение, второй — пачками по несколько.
    first.sim.advance(STEP)
    if (tick % 7 === 0) second.sim.advance(STEP)
    if (tick % 50 === 0) expect(seen(first.sim)).toEqual(truth(1))
  }
  second.sim.advance(STEP)
  expect(seen(second.sim, 2)).toEqual(truth(2))
})

test('сдавшийся на сервере начинает заново: новый стартовый набор, а до поражения — нельзя', () => {
  const host = createHost(createSim({ generator: DEFAULT_CONFIG, size: 256 }))
  const { peer, sim } = join(host)
  host.advance(STEP)
  const before = unitsOf(host.sim, 1).length
  // Не проигравший заново не начинает.
  sim.respawn()
  host.advance(STEP)
  expect(unitsOf(host.sim, 1).length).toBe(before)
  sim.send(1, { type: 'surrender' })
  for (let i = 0; i < 8 / STEP; i++) host.advance(STEP)
  expect(unitsOf(host.sim, 1).length).toBe(0)
  const generation = sim.generation
  sim.respawn()
  host.advance(STEP)
  expect(unitsOf(host.sim, 1).length).toBe(before)
  expect(peer.player).toBe(1)
  sim.advance(STEP)
  // Клиент получил новое приветствие: туман и камера — как в новом мире, а юниты нового набора у него есть.
  expect(sim.generation).toBe(generation + 1)
  expect(unitsOf(sim, 1).length).toBe(before)
  expect(creditsOf(sim, 1)).toBe(STARTING_CREDITS)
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
  const host = createHost(createSim({ generator: DEFAULT_CONFIG, size: 256, fog: false }))
  const first = join(host)
  const second = join(host)
  host.advance(STEP)
  first.sim.advance(STEP)
  second.sim.advance(STEP)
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

test('цель приказа выбирает сервер по точке: атаку по номеру сущности не берёт, а точка в тумане — движение', () => {
  // Без защиты новичка: под ней врага не атаковать.
  const host = createHost(createSim({ generator: DEFAULT_CONFIG, size: 256, rules: { protection: 0 } }))
  const first = join(host)
  join(host)
  const { world } = host.sim
  const at = (entity: Entity) => world.get(entity, Position)!
  const [own] = unitsOf(host.sim, 1)
  const [far] = unitsOf(host.sim, 2)
  const gunner = spawnUnit(host.sim, 'infantry', 1, at(own).x, at(own).y)
  const armed = () => world.get(gunner, Armed)!
  const command = (value: object) => first.peer.receive(JSON.stringify({ type: 'command', command: value }))
  host.advance(STEP)
  expect(host.sim.vision.seesEntity(1, far)).toBe(false)
  // По номеру врага, которого игрок не видит, приказать нельзя.
  command({ type: 'attack', units: [gunner], target: far })
  host.advance(STEP)
  host.advance(STEP)
  expect(armed().ordered).toBe(false)
  expect(world.has(gunner, Path)).toBe(false)
  // Точка, где он стоит, в тумане: туда просто идут.
  command({ type: 'order', units: [gunner], x: at(far).x, y: at(far).y })
  host.advance(STEP)
  host.advance(STEP)
  expect(armed().ordered).toBe(false)
  expect(world.has(gunner, Path)).toBe(true)
  // Враг на виду: тот же приказ точкой — атака.
  const near = spawnUnit(host.sim, 'truck', 2, at(gunner).x + 3, at(gunner).y)
  host.advance(STEP)
  command({ type: 'order', units: [gunner], x: at(near).x, y: at(near).y })
  host.advance(STEP)
  host.advance(STEP)
  expect(armed()).toMatchObject({ target: near, ordered: true })
})

test('движение в кадре несёт срок: за сколько тиков оно набежало, не больше SPAN_MOST', () => {
  const bytes = encodeDelta(7, [[5, [256, 512, null], 1], [300, [0, 0, FACING], 9], [2, [1, 1, null], 500]], [], '{"set":[],"unset":[],"remove":[]}')
  const { tick, motion } = decodeDelta(bytes)
  expect(tick).toBe(7)
  expect(motion).toEqual([5, 1, 2, NaN, 1, 300, 0, 0, 1, 9, 2, 1 / POSITION, 1 / POSITION, NaN, SPAN_MOST])
})

test('выстрел идёт в кадре двоичной записью, а клиенту приходит как set — раньше остального о той же сущности', () => {
  const shot = { weapon: 'cannon' as WeaponType, player: 3, source: 70000, target: -1, fromX: -12.345, fromY: 300.5, toX: 0.001, toY: -511.999, prevX: 1, prevY: 2, age: 4, life: 130, blocked: true, air: false }
  const bytes = encodeDelta(900, [], [[41, shot, 896], [42, { ...shot, weapon: 'rifle', target: 5, blocked: false, air: true }, 900]], '{"set":[[41,{"Owner":{"player":3}}]],"unset":[],"remove":[9]}')
  const { set, remove } = decodeDelta(bytes)
  const { prevX: _x, prevY: _y, age: _age, ...sent } = shot
  expect(set).toEqual([
    [41, { Shot: { ...sent, born: 896 } }],
    [42, { Shot: { ...sent, weapon: 'rifle', target: 5, blocked: false, air: true, born: 900 } }],
    [41, { Owner: { player: 3 } }],
  ])
  expect(remove).toEqual([9])
  // Запись — около 30 байт вместо полутора сотен в JSON.
  expect(bytes.length).toBeLessThan(6 + 2 * 34 + 60)
})

test('коды выстрелов v54 сохраняются при расширении каталога, каждый вид читается своим именем', () => {
  const legacy: readonly WeaponType[] = ['rifle', 'machinegun', 'cannon', 'launcher', 'laser', 'artillery', 'bomb', 'flame', 'flak', 'coreGun', 'arc']
  for (const weapon of Object.keys(WEAPONS) as WeaponType[]) {
    const bytes = encodeDelta(21, [], [[1, Shot.create({ weapon }), 20]], '{"set":[],"unset":[],"remove":[]}')
    const previous = legacy.indexOf(weapon)
    if (previous >= 0) expect(bytes[8]).toBe(previous)
    expect(decodeDelta(bytes).set).toMatchObject([[1, { Shot: { weapon } }]])
  }
})

test('неизвестный код оружия не превращается в выстрел без вида', () => {
  const bytes = encodeDelta(21, [], [[1, Shot.create({ weapon: 'arc' }), 20]], '{"set":[],"unset":[],"remove":[]}')
  bytes[8] = 255
  expect(() => decodeDelta(bytes)).toThrow()
})

test('тесный бюджет: новое приходит сразу, что на экране — чаще остального, а отложенное не застревает и догоняет', () => {
  const sim = createSim({ generator: DEFAULT_CONFIG, size: 256, fog: false, rules: { techTree: false } })
  // Байт на тик — на три десятка записей движения из четырёх сотен; время не ограничено, чтобы тест не зависел от машины.
  const host = createHost(sim, undefined, undefined, { budget: { ms: Infinity, bytes: 600 * 20 } })
  const updates = new Map<number, number>()
  let replica: Replica | undefined
  const peer = host.join((data) => {
    const message = decodeServer(data)
    if (message.type === 'welcome') replica = createReplica(message, () => {}, () => {})
    else replica!.receive(message)
    if (message.type === 'delta') for (let i = 0; i < message.motion.length; i += MOTION_FIELDS) updates.set(message.motion[i], (updates.get(message.motion[i]) ?? 0) + 1)
  })
  // Экран игрока стоит на первом отряде; второй — далеко за экраном.
  peer.receive(JSON.stringify({ type: 'view', left: -70, top: -20, right: -30, bottom: 20 }))
  const squad = (x: number) => Array.from({ length: 200 }, (_, i) => spawnUnit(sim, 'infantry', 1, x + (i % 20), -10 + Math.floor(i / 20)))
  const shown = squad(-60)
  const away = squad(40)
  const everyone = [...shown, ...away]
  host.advance(STEP)
  replica!.advance(STEP)
  // Появившееся — обязательное: все четыре сотни пришли в том же тике, бюджет им не указ.
  for (const unit of everyone) expect(replica!.world.has(unit, Unit)).toBe(true)

  updates.clear()
  let deferred = 0
  for (let tick = 0; tick < 200; tick++) {
    for (const unit of everyone) sim.world.get(unit, Position)!.x += 0.01
    host.advance(STEP)
    replica!.advance(STEP)
    deferred = Math.max(deferred, host.sending.deferred)
  }
  const count = (units: number[]) => units.reduce((sum, unit) => sum + (updates.get(unit) ?? 0), 0)
  expect(deferred).toBeGreaterThan(0)
  expect(count(shown)).toBeGreaterThan(count(away) * 4)
  // За экраном никто не забыт: возраст растёт, и очередь доходит до каждого.
  for (const unit of away) expect(updates.get(unit) ?? 0).toBeGreaterThan(0)

  // Юнит, появившийся посреди перегрузки, приходит в том же тике.
  const late = spawnUnit(sim, 'infantry', 1, 0, 30)
  host.advance(STEP)
  replica!.advance(STEP)
  expect(replica!.world.has(late, Unit)).toBe(true)

  // Юниты встали — отложенное доходит, и копия совпадает с хостом.
  const settled = everyone.map((unit) => ({ ...sim.world.get(unit, Position)! }))
  for (let tick = 0; tick < 200; tick++) {
    everyone.forEach((unit, i) => Object.assign(sim.world.get(unit, Position)!, settled[i]))
    host.advance(STEP)
    replica!.advance(STEP)
  }
  expect(host.sending.deferred).toBe(0)
  everyone.forEach((unit, i) => {
    expect(replica!.world.get(unit, Position)!.x).toBeCloseTo(settled[i].x, 2)
    expect(replica!.world.get(unit, Position)!.y).toBeCloseTo(settled[i].y, 2)
  })
})

test('юнит, которого хост придержал на несколько тиков, едет к новому месту столько же тиков, а не прыгает', () => {
  const host = createHost(createSim({ generator: DEFAULT_CONFIG, size: 256 }))
  const { sim } = join(host)
  sim.advance(0)
  const id = 100_000
  let tick = sim.time.tick
  const frame = (motion: number[] = [], set: [number, Record<string, object>][] = []) => {
    sim.receive({ type: 'delta', tick: ++tick, set, unset: [], remove: [], motion })
    sim.advance(STEP)
    return sim.world.get(id as Entity, Position)!
  }
  const unit = () => sim.world.get(id as Entity, Unit)!
  expect(frame([id, 0, 0, 0, 1], [[id, { Unit: { type: 'tank' }, Owner: { player: 1 } }]])).toEqual({ x: 0, y: 0 })
  // Четыре тика о нём не слышно, потом место в четырёх тайлах и срок — четыре тика.
  expect(frame([id, 4, 0, 2, 4]).x).toBeCloseTo(1)
  expect(unit().prevX).toBeCloseTo(0)
  expect(unit().facing).toBeCloseTo(0.5)
  expect(frame().x).toBeCloseTo(2)
  expect(unit().prevX).toBeCloseTo(1)
  expect(frame().x).toBeCloseTo(3)
  expect(frame()).toEqual({ x: 4, y: 0 })
  expect(unit().facing).toBe(2)
  // Доехал — стоит.
  expect(frame()).toEqual({ x: 4, y: 0 })
  expect(unit().prevX).toBe(4)
  // Новое место посреди пути — едет к нему оттуда, где оказался; срок в один тик — сразу на место.
  expect(frame([id, 8, 0, 2, 2]).x).toBeCloseTo(6)
  expect(frame([id, 0, 0, 2, 1])).toEqual({ x: 0, y: 0 })
  expect(unit().prevX).toBeCloseTo(6)
})

test('притихшее сверяется реже, но изменение доходит за секунду, а тронувшийся с места юнит не плывёт к новому месту', () => {
  const host = createHost(createSim({ generator: DEFAULT_CONFIG, size: 256 }))
  const motions: number[][] = []
  const peer = host.join((data) => {
    const message = decodeServer(data)
    if (message.type === 'delta') motions.push(message.motion)
  })
  const { sim, peer: second } = join(host)
  const ownUnit = (player: number) => {
    for (const [entity, , owner] of host.sim.world.query(Unit, Owner)) if (owner.player === player) return entity
    throw new Error(`у игрока ${player} нет юнитов`)
  }
  const near = host.sim.world.get(ownUnit(second.player), Position)!
  const building = placeBuilding(host.sim.world, 'metalYard', Math.floor(near.x) + 3, Math.floor(near.y) + 3, second.player)
  // Две секунды без дела: здание и стартовый набор притихли.
  for (let i = 0; i < 40; i++) {
    host.advance(STEP)
    sim.advance(STEP)
  }
  const health = host.sim.world.get(building, Health)!
  // Прочность меняется без попадания: здание не «в бою» и сверяется как притихшее.
  health.value = health.max / 2
  let ticks = 0
  while (sim.world.get(building, Health)?.value !== health.value && ticks < 40) {
    host.advance(STEP)
    sim.advance(STEP)
    ticks++
  }
  expect(sim.world.get(building, Health)?.value).toBe(health.value)
  expect(ticks).toBeGreaterThan(1)
  expect(ticks).toBeLessThanOrEqual(20)

  // Юнит первого клиента стоял, теперь сдвинулся на тайл: он тронулся только что, срок движения — один тик.
  const unit = ownUnit(peer.player)
  host.sim.world.get(unit, Position)!.x += 1
  motions.length = 0
  host.advance(STEP)
  const flat = motions.flat()
  const at = flat.findIndex((value, index) => index % MOTION_FIELDS === 0 && value === unit)
  expect(at).toBeGreaterThanOrEqual(0)
  expect(flat[at + 4]).toBe(1)
})

test('готовое покрытие: своё клиент знает сразу, чужое — увидев, и помнит его в тумане, пока не увидит снова', () => {
  const host = createHost(createSim({ generator: DEFAULT_CONFIG, size: 512 }))
  const first = join(host)
  const second = join(host)
  const tick = (count = 1) => {
    for (let i = 0; i < count; i++) {
      host.advance(STEP)
      first.sim.advance(STEP)
      second.sim.advance(STEP)
    }
  }
  tick(2)
  const positions = (player: number) => {
    const found: { x: number; y: number }[] = []
    for (const [, position, owner] of host.sim.world.query(Position, Owner)) if (owner.player === player) found.push(position)
    return found
  }
  // Дорога второго игрока в стороне от всех; войско первого — ещё дальше.
  const [base] = positions(second.peer.player)
  const road = { x: Math.floor(base.x) + 60, y: Math.floor(base.y) }
  const away = { x: road.x - 120, y: road.y }
  for (const position of positions(first.peer.player)) Object.assign(position, away)
  host.sim.paving.lay(road.x, road.y, paveCode('road', second.peer.player))
  tick(2)
  expect(second.sim.paving.laid(road.x, road.y)).toBe(paveCode('road', second.peer.player))
  expect(first.sim.paving.laid(road.x, road.y)).toBe(NO_PAVE)

  // Подошёл — увидел.
  for (const position of positions(first.peer.player)) Object.assign(position, { x: road.x + 2, y: road.y })
  tick(10)
  expect(first.sim.paving.laid(road.x, road.y)).toBe(paveCode('road', second.peer.player))
  // Ушёл — дорогу разобрали, а он помнит её такой, какой видел.
  for (const position of positions(first.peer.player)) Object.assign(position, away)
  tick(10)
  host.sim.paving.lift(road.x, road.y)
  tick(10)
  expect(first.sim.paving.laid(road.x, road.y)).toBe(paveCode('road', second.peer.player))
  expect(second.sim.paving.laid(road.x, road.y)).toBe(NO_PAVE)
  // Вернулся — узнал.
  for (const position of positions(first.peer.player)) Object.assign(position, { x: road.x + 2, y: road.y })
  tick(10)
  expect(first.sim.paving.laid(road.x, road.y)).toBe(NO_PAVE)
})

test('вспышки радара видит только хозяин: его копия открывает туман там же, где хост, а чужой про них не знает', () => {
  const host = createHost(createSim({ generator: DEFAULT_CONFIG, size: 256, rules: { techTree: false } }))
  const first = join(host)
  const second = join(host)
  const { world } = host.sim
  const at = world.get(unitsOf(host.sim, 1)[0]!, Position)!
  const x = Math.floor(at.x)
  const y = Math.floor(at.y)
  placeBuilding(world, 'command', x, y + 3, 1)
  placeBuilding(world, 'generator', x + 4, y + 3, 1)
  const radar = placeBuilding(world, 'radar', x + 8, y + 3, 1)
  connectAll(host.sim, 1)
  let flash = world.get(radar, Scan)
  for (let tick = 0; tick < 4000 && !((flash = world.get(radar, Scan)) && flash.tick >= 0 && Math.hypot(flash.x - x, flash.y - y) > 25); tick++) {
    host.advance(STEP)
    first.sim.advance(STEP)
    second.sim.advance(STEP)
  }
  expect(flash!.tick).toBeGreaterThanOrEqual(0)
  for (let tick = 0; tick < 6; tick++) {
    host.advance(STEP)
    first.sim.advance(STEP)
    second.sim.advance(STEP)
  }
  // Далеко за постоянным обзором радара: открыто вспышкой — и на хосте, и в копии хозяина.
  expect(host.sim.vision.sees(1, flash!.x, flash!.y)).toBe(true)
  expect(first.sim.world.get(radar, Scan)).toMatchObject({ x: flash!.x, y: flash!.y, tick: flash!.tick })
  expect(first.sim.vision.sees(1, flash!.x, flash!.y)).toBe(true)
  // Куда смотрит чужой радар, сосед не знает, даже видя сам радар.
  expect(wireOf(world, radar, 2, 0).parts.has(Scan.key)).toBe(false)
  expect(wireOf(world, radar, 1, 0).parts.has(Scan.key)).toBe(true)
})

test('новый игрок появляется там, где MCV сразу развернётся', () => {
  const sim = createSim({ generator: DEFAULT_CONFIG, size: 1024 })
  const host = createHost(sim)
  for (let i = 0; i < 30; i++) host.join(() => {})
  let mcvs = 0
  for (const [entity, unit, owner] of sim.world.query(Unit, Owner)) {
    if (unit.type !== 'mcv') continue
    mcvs++
    expect(canDeploy(sim, owner.player, entity)).toBe(true)
  }
  expect(mcvs).toBe(30)
})
