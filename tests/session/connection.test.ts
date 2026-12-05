import { expect, test } from 'bun:test'
import { DEFAULT_CONFIG } from '@kharos/engine/terrain'
import type { HostSave } from '@kharos/session/host'
import { createSim } from '@kharos/sim'
import { canDeploy } from '@kharos/sim/base'
import { Armed, Mark, Owner, Path, Player, Position, Unit } from '@kharos/sim/components'
import { STARTING_CREDITS, creditsOf } from '@kharos/sim/economy'
import { isWalkable, spawnUnit } from '@kharos/sim/units'
import { type Entity } from '@kharos/engine/ecs'
import { TICK } from '../fixtures/time'
import { testHost, join, unitsOf } from '../fixtures/match'
import { throughJson } from '../fixtures/throughJson'

test('клиент получает мир сразу после подключения', () => {
  const host = testHost(createSim({ generator: DEFAULT_CONFIG, size: 256 }))
  const { peer, sim } = join(host)
  sim.advance(0)
  expect(peer.player).toBe(1)
  expect(unitsOf(sim, 1).length).toBe(unitsOf(host.sim, 1).length)
  expect(unitsOf(sim, 1).length).toBeGreaterThan(0)
})

test('клиент получает только то, что видит: чужую базу вдали — нет, а подошедшего врага — да', () => {
  const host = testHost(createSim({ generator: DEFAULT_CONFIG, size: 256 }))
  const first = join(host)
  const second = join(host)
  host.advance(TICK)
  first.sim.advance(TICK)
  expect(unitsOf(first.sim, 2)).toEqual([])
  // Игрок 2 подогнал юнита вплотную к юниту игрока 1.
  const [own] = unitsOf(first.sim, 1)
  const [foe] = unitsOf(host.sim, 2)
  Object.assign(host.sim.world.get(foe, Position)!, first.sim.world.get(own, Position)!)
  host.advance(TICK)
  first.sim.advance(TICK)
  expect(unitsOf(first.sim, 2)).toEqual([foe])
  // Счёт чужого игрока не приходит никогда.
  expect(second.peer.player).toBe(2)
  expect(Array.from(first.sim.world.query(Player), ([, player]) => player.id)).toEqual([1])
})

test('приказ клиента выполняет сервер, а клиент видит результат', () => {
  const host = testHost(createSim({ generator: DEFAULT_CONFIG, size: 256 }))
  const { sim } = join(host)
  sim.advance(0)
  // Багги: техника, обрыв ей закрыт, но узкий проход у края ей не тесен — не то что MCV.
  const unit = unitsOf(sim, 1).find((entity) => sim.world.get(entity, Unit)?.type === 'buggy')!
  const from = { ...sim.world.get(unit, Position)! }

  // Куда-нибудь в три тайла, куда технике можно: рядом может быть обрыв.
  const target = [[3, 0], [-3, 0], [0, 3], [0, -3]]
    .map(([dx, dy]) => ({ x: Math.floor(from.x) + dx, y: Math.floor(from.y) + dy }))
    .find(({ x, y }) => isWalkable(host.sim, x, y))!
  sim.send({ type: 'move', units: [unit], x: target.x, y: target.y })
  // Сама копия мир не считает: без сервера юнит стоит.
  sim.advance(1)
  expect(sim.world.get(unit, Position)).toEqual(from)

  for (let i = 0; i < 40; i++) {
    host.advance(TICK)
    sim.advance(TICK)
  }
  expect(sim.time.tick).toBe(host.sim.time.tick)
  // Место приходит округлённым до тысячной тайла, см. wire.ts.
  const there = host.sim.world.get(unit, Position)!
  expect(sim.world.get(unit, Position)!.x).toBeCloseTo(there.x, 2)
  expect(sim.world.get(unit, Position)!.y).toBeCloseTo(there.y, 2)
  expect(Math.hypot(there.x - from.x, there.y - from.y)).toBeGreaterThan(1)
})

test('чужими юнитами клиент не командует', () => {
  const host = testHost(createSim({ generator: DEFAULT_CONFIG, size: 256 }))
  const first = join(host)
  const second = join(host)
  expect(second.peer.player).toBe(2)
  second.sim.advance(0)
  // Юнитов первого игрока второй не видит — они далеко, — но номер юнита можно и угадать.
  expect(unitsOf(second.sim, 1)).toEqual([])
  first.sim.advance(0)
  const [unit] = unitsOf(first.sim, 1)
  const from = { ...first.sim.world.get(unit, Position)! }

  second.sim.send({ type: 'move', units: [unit], x: Math.floor(from.x) + 3, y: Math.floor(from.y) })
  for (let i = 0; i < 20; i++) host.advance(TICK)
  first.sim.advance(TICK)
  expect(first.sim.world.get(unit, Position)).toEqual(from)
})

test('вернувшийся игрок получает прежние юниты, а мусор из сети сервер не роняет', () => {
  const host = testHost(createSim({ generator: DEFAULT_CONFIG, size: 256 }))
  const first = join(host)
  first.peer.receive('не JSON')
  first.peer.receive('null')
  first.peer.receive('{"type":"command","command":{"type":"move","units":"все"}}')
  first.peer.receive('{"type":"command","command":7}')
  host.advance(TICK)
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
  const host = testHost(createSim({ generator: DEFAULT_CONFIG, size: 256 }))
  const { sim } = join(host)
  sim.advance(0)
  expect(sim.time.alpha).toBe(0)
  sim.advance(TICK / 2)
  expect(sim.time.alpha).toBeCloseTo(0.5)
  sim.advance(TICK)
  expect(sim.time.alpha).toBe(1)
  sim.fail('обрыв')
  expect(() => sim.advance(TICK)).toThrow('обрыв')
})

test('игроки видят ники друг друга и кто из них в сети', () => {
  const host = testHost(createSim({ generator: DEFAULT_CONFIG, size: 256 }))
  const first = join(host, undefined, '  Вася\u0007 ')
  const second = join(host)
  expect(first.sim.players).toEqual([
    { player: 1, name: 'Вася', online: true, safe: true },
    { player: 2, name: 'Игрок 2', online: true, safe: true },
  ])
  second.peer.leave()
  expect(first.sim.players[1].online).toBe(false)
  // Новое имя видно и после повторного входа.
  const back = join(host, second.id, 'Петя')
  expect(back.sim.players[1]).toEqual({ player: 2, name: 'Петя', online: true, safe: true })
  expect(join(host, first.id).sim.players[0].name).toBe('Вася')
})

test('сохранённый сервер после перезапуска узнаёт игроков по id, помнит ники и не путает номера новых', () => {
  const host = testHost(createSim({ generator: DEFAULT_CONFIG, size: 256 }))
  const first = join(host, undefined, 'Вася')
  join(host, undefined, 'Петя').peer.leave()
  host.advance(TICK * 4)
  const units = unitsOf(first.sim, 1).length
  const save = throughJson(host.save()) as HostSave

  const restarted = testHost(createSim(save.sim), undefined, save)
  const back = join(restarted, first.id)
  expect(back.peer.player).toBe(1)
  expect(unitsOf(back.sim, 1).length).toBe(units)
  expect(back.sim.players).toEqual([
    { player: 1, name: 'Вася', online: true, safe: true },
    { player: 2, name: 'Петя', online: false, safe: true },
  ])
  expect(join(restarted).peer.player).toBe(3)
})

test('сдавшийся на сервере начинает заново: новый стартовый набор, а до поражения — нельзя', () => {
  const host = testHost(createSim({ generator: DEFAULT_CONFIG, size: 256 }))
  const { peer, sim } = join(host)
  host.advance(TICK)
  const before = unitsOf(host.sim, 1).length
  // Не проигравший заново не начинает.
  sim.respawn()
  host.advance(TICK)
  expect(unitsOf(host.sim, 1).length).toBe(before)
  sim.send({ type: 'surrender' })
  for (let i = 0; i < 8 / TICK; i++) host.advance(TICK)
  expect(unitsOf(host.sim, 1).length).toBe(0)
  const generation = sim.generation
  sim.respawn()
  host.advance(TICK)
  expect(unitsOf(host.sim, 1).length).toBe(before)
  expect(peer.player).toBe(1)
  sim.advance(TICK)
  // Клиент получил новое приветствие: туман и камера — как в новом мире, а юниты нового набора у него есть.
  expect(sim.generation).toBe(generation + 1)
  expect(unitsOf(sim, 1).length).toBe(before)
  expect(creditsOf(sim, 1)).toBe(STARTING_CREDITS)
})

test('ошибочные сигналы не создают меток и не расходуют лимит игрока', () => {
  const host = testHost(createSim({ generator: DEFAULT_CONFIG, size: 128 }))
  const { peer, sim } = join(host)
  for (const x of [null, '4', [5]]) {
    peer.receive(JSON.stringify({ type: 'command', command: { type: 'ping', x, y: 1 } }))
  }
  sim.send({ type: 'ping', x: 6.5, y: 1 })
  host.advance(TICK)
  const marks = Array.from(host.sim.world.query(Mark, Position), ([, mark, position]) => [mark.kind, mark.player, position.x])
  expect(marks).toEqual([['ping', peer.player, 6.5]])
})

test('цель приказа выбирает сервер по точке: атаку по номеру сущности не берёт, а точка в тумане — движение', () => {
  // Без защиты новичка: под ней врага не атаковать.
  const host = testHost(createSim({ generator: DEFAULT_CONFIG, size: 256, rules: { protection: 0 } }))
  const first = join(host)
  join(host)
  const { world } = host.sim
  const at = (entity: Entity) => world.get(entity, Position)!
  const [own] = unitsOf(host.sim, 1)
  const [far] = unitsOf(host.sim, 2)
  const gunner = spawnUnit(host.sim, 'infantry', 1, at(own).x, at(own).y)
  const armed = () => world.get(gunner, Armed)!
  const command = (value: object) => first.peer.receive(JSON.stringify({ type: 'command', command: value }))
  host.advance(TICK)
  expect(host.sim.vision.seesEntity(1, far)).toBe(false)
  // По номеру врага, которого игрок не видит, приказать нельзя.
  command({ type: 'attack', units: [gunner], target: far })
  host.advance(TICK)
  host.advance(TICK)
  expect(armed().ordered).toBe(false)
  expect(world.has(gunner, Path)).toBe(false)
  // Точка, где он стоит, в тумане: туда просто идут.
  command({ type: 'order', units: [gunner], x: at(far).x, y: at(far).y })
  host.advance(TICK)
  host.advance(TICK)
  expect(armed().ordered).toBe(false)
  expect(world.has(gunner, Path)).toBe(true)
  // Враг на виду: тот же приказ точкой — атака.
  const near = spawnUnit(host.sim, 'truck', 2, at(gunner).x + 3, at(gunner).y)
  host.advance(TICK)
  command({ type: 'order', units: [gunner], x: at(near).x, y: at(near).y })
  host.advance(TICK)
  host.advance(TICK)
  expect(armed()).toMatchObject({ target: near, ordered: true })
})

test('новый игрок появляется там, где MCV сразу развернётся', () => {
  const sim = createSim({ generator: DEFAULT_CONFIG, size: 1024 })
  const host = testHost(sim)
  for (let i = 0; i < 30; i++) host.join(() => {})
  let mcvs = 0
  for (const [entity, unit, owner] of sim.world.query(Unit, Owner)) {
    if (unit.type !== 'mcv') continue
    mcvs++
    expect(canDeploy(sim, owner.player, entity)).toBe(true)
  }
  expect(mcvs).toBe(30)
})
