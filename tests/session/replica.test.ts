import { expect, spyOn, test } from 'bun:test'
import { DEFAULT_CONFIG, saveLand, tileBytes } from '@kharos/engine/terrain'
import * as saveFile from '@kharos/session/save'
import { createReplica, type Replica } from '@kharos/session/replica'
import { createSim } from '@kharos/sim'
import { Ghost, Position } from '@kharos/sim/components'
import { shownTo } from '@kharos/sim/vision'
import { wireOf } from '@kharos/session/wire'
import { type Entity } from '@kharos/engine/ecs'
import { TICK } from '../fixtures/time'
import { testHost, join, unitsOf } from '../fixtures/match'

test('запоздалая распаковка карты принадлежит только тому миру, который её запросил', async () => {
  const welcome = { type: 'welcome' as const, step: TICK, player: 1, options: { generator: DEFAULT_CONFIG, size: 96 } }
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
    expect(replica).toMatchObject({ player: 2, generation: 1, editor: true, kept: true, time: { step: 0.1 }, bounds: { top: -24, bottom: 24 } })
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

test('мир клиента, собранный из изменений, совпадает с тем, что игрок видит на хосте', () => {
  const host = testHost(createSim({ generator: DEFAULT_CONFIG, size: 256 }))
  const first = join(host)
  const second = join(host)
  first.sim.advance(0)
  second.sim.advance(0)
  // Юниты обоих едут навстречу друг другу: появляются в обзоре, двигаются, уходят, стреляют.
  const target = host.sim.world.get(unitsOf(host.sim, 2)[0]!, Position)!
  const start = host.sim.world.get(unitsOf(host.sim, 1)[0]!, Position)!
  first.sim.send({ type: 'move', units: unitsOf(first.sim, 1), x: Math.floor(target.x), y: Math.floor(target.y) })
  second.sim.send({ type: 'move', units: unitsOf(second.sim, 2), x: Math.floor(start.x), y: Math.floor(start.y) })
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
    host.advance(TICK)
    // Первый клиент применяет каждое изменение, второй — пачками по несколько.
    first.sim.advance(TICK)
    if (tick % 7 === 0) second.sim.advance(TICK)
    if (tick % 50 === 0) expect(seen(first.sim)).toEqual(truth(1))
  }
  second.sim.advance(TICK)
  expect(seen(second.sim, 2)).toEqual(truth(2))
})
