import assert from 'node:assert/strict'
import { describe, expect, test } from 'bun:test'
import { World, component, type Entity, type JournalOp } from '@kharos/engine/ecs'
import { seeded } from '../../fixtures/time'
import { Position, Stock, Velocity } from './components'

describe('снимок и журнал', () => {
  const Name = component('Name', { value: '' }, { tracked: true })
  const byKey = new Map([Position, Velocity, Name].map((c) => [c.key, c] as const))

  test('при вставке одной сущности её номер уже занят до входа наблюдателя', () => {
    const world = new World()
    world.observe([Position], () => { world.spawn(Name) })
    world.insert(1, { Position: { x: 7 } }, byKey)
    expect(Array.from(world.query(Name), ([id]) => Number(id))).toEqual([2])
    expect(world.size).toBe(2)
  })

  test('сущности из наблюдателя не занимают номера загружаемого мира', () => {
    const source = new World()
    const first = source.spawn(Position)
    const second = source.spawn(Position)
    const target = new World()
    const mirror = new World()
    target.journal = op => mirror.replay(op, byKey)
    target.observe([Position], id => {
      target.spawn(Name({ value: String(id) }))
    })

    target.restore(source.snapshot([Position]), [Position, Name])
    target.journal = undefined
    for (const world of [target, mirror]) {
      expect(world.size).toBe(4)
      expect(world.has(first, Name)).toBe(false)
      expect(world.has(second, Name)).toBe(false)
      expect(Array.from(world.query(Name), ([, name]) => name.value)).toEqual([String(first), String(second)])
      expect(Number(world.spawn())).toBe(5)
    }
  })

  test('снимок сохраняет отдельный порядок только для вошедших в него сущностей', () => {
    const world = new World()
    const first = world.spawn(Position)
    const hidden = world.spawn(Position, Velocity)
    const last = world.spawn(Position, Velocity)
    world.add(first, Velocity)

    const snapshot = world.snapshot([Position, Velocity], entity => entity !== hidden)
    expect(world.snapshotJson([Position, Velocity], entity => entity !== hidden)).toBe(JSON.stringify(snapshot))
    expect(snapshot.entities.map(([id]) => id)).toEqual([first, last])
    expect(snapshot.order).toEqual({ Velocity: [last, first] })

    const restored = new World()
    restored.restore(snapshot, [Position, Velocity])
    expect(Array.from(restored.query(Velocity), ([id]) => id)).toEqual([last, first])
  })

  test('снимок и его JSON сохраняют вложенные данные на момент вызова', () => {
    const Path = component('Path', () => ({ points: [{ x: 7 }] }))
    const world = new World()
    const id = world.spawn(Path)
    const snapshot = world.snapshot([Path])
    const json = world.snapshotJson([Path])
    const path = world.get(id, Path)!
    path.points[0].x = 9
    path.points.push({ x: 11 })
    world.destroy(id)

    expect(snapshot.entities).toEqual([[id, { Path: { points: [{ x: 7 }] } }]])
    expect(json).toBe(JSON.stringify(snapshot))
  })

  test('повтор журнала даёт тот же мир и тот же порядок обхода', () => {
    const world = new World()
    const ops: JournalOp[] = []
    world.journal = (op) => ops.push(op)
    // Простой детерминированный разброс: добавления, снятия и уничтожения вперемешку, в том числе во время обхода.
    const random = seeded(7)
    const alive: Entity[] = []
    for (let step = 0; step < 400; step++) {
      const pick = random()
      if (pick < 0.3 || !alive.length) alive.push(world.spawn(Position({ x: step }), ...(random() < 0.5 ? [Velocity({ x: 1 })] : [])))
      else {
        const entity = alive[Math.floor(random() * alive.length)]
        if (pick < 0.45) world.add(entity, Velocity({ y: step }))
        else if (pick < 0.6) world.remove(entity, Velocity)
        else if (pick < 0.75) world.set(entity, Name, { value: `n${step}` })
        else if (pick < 0.85) world.set(entity, Position, { y: step })
        else if (pick < 0.92) {
          for (const [other] of world.query(Position, Velocity)) if (other === entity) world.remove(other, Velocity)
        } else {
          world.destroy(entity)
          alive.splice(alive.indexOf(entity), 1)
        }
      }
    }
    const copy = new World()
    for (const op of ops) copy.replay(op, byKey)
    const all = [Position, Velocity, Name]
    expect(copy.snapshot(all)).toEqual(world.snapshot(all))
    for (const query of [[Position], [Velocity], [Position, Velocity], [Name, Position]] as const)
      expect(Array.from(copy.query(...query), ([entity]) => entity)).toEqual(Array.from(world.query(...query), ([entity]) => entity))
    expect(copy.spawn()).toBe(world.spawn())
  })

  test('журнал отличает сброс необязательного поля от сохранения его прежнего значения', () => {
    const Job = component('Job', { priority: 2, target: undefined as number | undefined }, { tracked: true })
    const world = new World()
    const mirror = new World()
    const components = new Map([[Job.key, Job]])
    world.journal = op => mirror.replay(JSON.parse(JSON.stringify(op)), components)
    const entity = world.spawn(Job({ target: 7 }))
    world.set(entity, Job, { priority: 3 })
    expect(mirror.get(entity, Job)).toEqual({ priority: 3, target: 7 })
    world.set(entity, Job, { target: undefined })
    expect(mirror.get(entity, Job)).toEqual(world.get(entity, Job))
  })

  test('после правки на месте touch переносит данные в копию мира', () => {
    const world = new World()
    const mirror = new World()
    world.journal = op => mirror.replay(op, byKey)
    const entity = world.spawn(Position)
    world.get(entity, Position)!.x = 5
    expect(mirror.get(entity, Position)?.x).toBe(0)
    world.touch(entity, Position)
    expect(mirror.get(entity, Position)).toEqual({ x: 5, y: 0 })
  })
})

test('снимок сохраняет порядок после удаления, исключает скрытые id и восстанавливает журнал', () => {
  const mark = component('auditMark', { n: 1 })
  const original = new World()
  const ids = Array.from({ length: 5 }, () => original.spawn(mark))
  original.destroy(ids[0])
  const hidden = ids[2]
  const visible = original.snapshot([mark], (id) => id !== hidden)
  expect(visible.order?.[mark.key]).toEqual([ids[4], ids[1], ids[3]])
  const components = new Map([[mark.key, mark]])
  const mirror = new World()
  const loaded = new World()
  loaded.journal = (op) => mirror.replay(op, components)
  for (let i = 0; i < 10; i++) loaded.spawn(mark)
  loaded.restore(visible, [mark])
  loaded.journal = undefined
  for (const world of [loaded, mirror]) {
    expect(world.snapshot([mark])).toEqual(visible)
    expect(world.alive(hidden)).toBe(false)
    expect(Number(world.spawn(mark))).toBe(visible.next)
  }
})

test('имя компонента совпадает со свойством прототипа и переживает JSON вместе с порядком', () => {
  const tag = component('__proto__')
  const world = new World()
  const first = world.spawn()
  const second = world.spawn(tag)
  world.add(first, tag)

  const snapshot = world.snapshot([tag])
  expect(world.snapshotJson([tag])).toBe(JSON.stringify(snapshot))
  const saved = JSON.parse(JSON.stringify(snapshot))
  assert.deepEqual(saved, snapshot)
  const restored = new World()
  restored.restore(saved, [tag])
  expect(Array.from(restored.query(tag), ([id]) => id)).toEqual([second, first])
})

test('очистка старого мира не занимает номера из нового снимка', () => {
  const source = new World()
  source.spawn(Position)
  const next = source.spawn(Position)
  const target = new World()
  target.spawn(Velocity)
  target.observe([Velocity], () => () => { target.spawn(Stock) })

  target.restore(source.snapshot([Position]), [Position])
  expect(target.size).toBe(3)
  expect(target.has(next, Stock)).toBe(false)
  expect(target.count(Stock)).toBe(1)
  expect(Number(target.spawn())).toBe(4)
})
