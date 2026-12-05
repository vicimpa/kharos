import { expect, test } from 'bun:test'
import { DEFAULT_CONFIG } from '@kharos/engine/terrain'
import type { HostSave } from '@kharos/session/host'
import * as saveFile from '@kharos/session/save'
import { createSim } from '@kharos/sim'
import { turretsOf } from '@kharos/sim/combat'
import { Armed, Health, Orders, Path, Position, Unit } from '@kharos/sim/components'
import { spawnUnit } from '@kharos/sim/units'
import { TICK } from '../fixtures/time'
import { testHost, join } from '../fixtures/match'

test('реплики продолжают групповую атаку из KHRS: башни носителя теряют ушедшую в туман цель, транспорт сохраняет маршрут', async () => {
  const initial = createSim({ size: 128, generator: { ...DEFAULT_CONFIG, blank: true } })
  const carrier = spawnUnit(initial, 'carrier', 1, 0, 0)
  const flak = spawnUnit(initial, 'flak', 1, 0, 4)
  const truck = spawnUnit(initial, 'truck', 1, 0, 6)
  const scout = spawnUnit(initial, 'truck', 1, 13, 2)
  const enemy = spawnUnit(initial, 'truck', 2, 15, 0)
  const guns = turretsOf(initial, carrier).filter(entity => initial.world.has(entity, Armed))
  expect(guns).toHaveLength(3)

  let host = testHost(initial, undefined, { players: { first: 1, second: 2 }, names: {} })
  let first = join(host, 'first')
  let second = join(host, 'second')
  const view = { left: -12, top: -10, right: 20, bottom: 13 }
  first.sim.view(view)
  const advance = () => {
    host.advance(TICK)
    first.sim.advance(TICK)
    second.sim.advance(TICK)
  }
  for (let i = 0; i < 5; i++) advance()
  const seen = first.sim.world.get(enemy, Position)!
  expect(seen).toBeDefined()
  // Те же координатные приказы, которые отправляет ПКМ по полю. Третья команда — Shift+ПКМ по видимой цели.
  first.sim.send({ type: 'order', units: [carrier], x: -3, y: 0 })
  first.sim.send({ type: 'order', units: [flak, truck], x: -28, y: 5 })
  first.sim.send({ type: 'order', units: [carrier, flak, truck], x: seen.x, y: seen.y, queue: true })
  advance()
  expect(first.sim.world.get(carrier, Orders)?.list[0]?.command).toMatchObject({ type: 'attack', target: enemy, visibleOnly: true })
  for (const other of [truck, flak]) expect(first.sim.world.get(other, Orders)?.list ?? []).toBeEmpty()

  const { sim: snapshot, ...players } = host.save()
  const file = await saveFile.decodeSave(await saveFile.encodeSave(snapshot, { HOST: players }))
  first.sim.destroy()
  second.sim.destroy()
  initial.destroy()
  host = testHost(createSim(file.save), undefined, saveFile.readJson<Omit<HostSave, 'sim'>>(file.sections.get('HOST'))!)
  first = join(host, 'first')
  second = join(host, 'second')
  first.sim.view(view)
  const locked = () => guns.every(gun => first.sim.world.get(gun, Armed)?.target === enemy)
  for (let i = 0; i < 140 && !locked(); i++) advance()
  expect(locked()).toBe(true)
  for (const other of [truck, flak]) expect(first.sim.world.has(other, Path)).toBe(true)
  // Разведчик отходит, а противник уезжает по приказу второго игрока. Их координаты напрямую не правятся.
  first.sim.send({ type: 'order', units: [scout], x: -25, y: 15 })
  second.sim.send({ type: 'order', units: [enemy], x: 48, y: 0 })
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
  second.sim.send({ type: 'order', units: [enemy], x: 48, y: -25 })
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
  const host = testHost(initial, undefined, { players: { first: 1, second: 2 }, names: {} })
  const first = join(host, 'first')
  const second = join(host, 'second')
  first.sim.view({ left: -16, top: -15, right: 18, bottom: 15 })
  const advance = () => { host.advance(TICK); first.sim.advance(TICK); second.sim.advance(TICK) }
  for (let i = 0; i < 4; i++) advance()
  expect(first.sim.world.has(enemy, Unit)).toBe(scout)
  const health = first.sim.world.get(carrier, Health)!.value
  second.sim.send({ type: 'order', units: [enemy], ...second.sim.world.get(carrier, Position)! })
  for (let i = 0; i < 100 && !host.sim.world.get(enemy, Armed)?.cooldown; i++) advance()
  expect(host.sim.world.get(enemy, Armed)!.cooldown).toBeGreaterThan(0)
  second.sim.send({ type: 'order', units: [enemy], x: 27, y: -15 })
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
    second.sim.send({ type: 'order', units: [enemy], x: 3, y: 2 })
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
