import { describe, expect, test } from 'bun:test'
import { World, type Entity } from '@kharos/engine/ecs'
import { Path, Position, Selected, Stock, Velocity } from './components'

describe('сущности и компоненты', () => {
  test('spawn задаёт значения по умолчанию и начальные', () => {
    const world = new World()
    const entity = world.spawn(Position({ x: 5 }), Velocity)
    expect(world.get(entity, Position)).toEqual({ x: 5, y: 0 })
    expect(world.get(entity, Velocity)).toEqual({ x: 0, y: 0 })
    expect(world.has(entity, Stock)).toBe(false)
    expect(world.get(entity, Stock)).toBeUndefined()
  })

  test('номера сущностей не переиспользуются', () => {
    const world = new World()
    const first = world.spawn()
    world.destroy(first)
    const second = world.spawn()
    expect(second).not.toBe(first)
    expect(world.alive(first)).toBe(false)
    expect(world.alive(second)).toBe(true)
  })

  test('функция в defaults даёт каждой сущности свой экземпляр', () => {
    const world = new World()
    const a = world.spawn(Path)
    const b = world.spawn(Path)
    world.get(a, Path)!.points.push(1)
    expect(world.get(b, Path)!.points).toEqual([])
  })

  test('миры независимы', () => {
    const a = new World()
    const b = new World()
    const inA = a.spawn(Position({ x: 1 }))
    const inB = b.spawn(Position({ x: 99 }))
    expect(a.get(inA, Position)!.x).toBe(1)
    expect(b.get(inB, Position)!.x).toBe(99)
  })

  test('destroy убирает все компоненты', () => {
    const world = new World()
    const entity = world.spawn(Position, Velocity, Selected)
    world.destroy(entity)
    expect(world.size).toBe(0)
    expect(world.count(Position)).toBe(0)
    expect(world.has(entity, Selected)).toBe(false)
  })

  test('add для уничтоженной сущности ничего не делает', () => {
    const world = new World()
    const entity = world.spawn()
    world.destroy(entity)
    world.add(entity, Position)
    expect(world.count(Position)).toBe(0)
  })

  test('remove сохраняет данные остальных сущностей', () => {
    const world = new World()
    const entities = [1, 2, 3].map((x) => world.spawn(Position({ x })))
    world.remove(entities[0], Position)
    expect(world.get(entities[1], Position)!.x).toBe(2)
    expect(world.get(entities[2], Position)!.x).toBe(3)
    expect(world.count(Position)).toBe(2)
  })

  test('старшие биты номера не теряются при загрузке, перестановке и удалении компонента', () => {
    const world = new World()
    const first = 7 as Entity
    const second = (2 ** 32 + first) as Entity
    const third = (2 ** 43 + first) as Entity
    world.restore({
      next: third + 1,
      entities: [[first, { Position: { x: 1 } }], [second, { Position: { x: 2 } }], [third, { Position: { x: 3 } }]],
      order: { Position: [second, first, third] },
    }, [Position])

    const rows = () => Array.from(world.query(Position), ([id, { x }]) => [id, x])
    expect(rows()).toEqual([[second, 2], [first, 1], [third, 3]])
    world.destroy(second)
    world.set(third, Position, { x: 4 })
    expect(world.has(second, Position)).toBe(false)
    expect(world.get(third, Position)?.x).toBe(4)
    expect(rows()).toEqual([[third, 4], [first, 1]])
    world.insert(second, { Position: { x: 5 } }, [Position])
    expect(world.get(second, Position)?.x).toBe(5)
  })
})

describe('set', () => {
  test('обычный компонент меняется на месте', () => {
    const world = new World()
    const entity = world.spawn(Position)
    const position = world.get(entity, Position)!
    world.set(entity, Position, { x: 7 })
    expect(world.get(entity, Position)).toBe(position)
    expect(position.x).toBe(7)
  })

  test('отслеживаемый компонент неизменяем и заменяется целиком', () => {
    const world = new World()
    const entity = world.spawn(Stock)
    const before = world.get(entity, Stock)!
    expect(() => {
      ;(before as { ore: number }).ore = 30
    }).toThrow()
    world.set(entity, Stock, { ore: 30 })
    expect(before.ore).toBe(0)
    expect(world.get(entity, Stock)).toEqual({ ore: 30, capacity: 100 })
  })

  test('добавляет компонент, если его не было', () => {
    const world = new World()
    const entity = world.spawn()
    world.set(entity, Stock, { ore: 3 })
    expect(world.get(entity, Stock)).toEqual({ ore: 3, capacity: 100 })
  })
})
