import { describe, expect, test } from 'bun:test'
import { World, type Entity } from '@kharos/engine/ecs'
import { Path, Position, Selected, Stock, Velocity } from './components'

describe('batch', () => {
  test('сохраняет порядок query при смене ведущего хранилища, перестановках и загрузке', () => {
    const world = new World()
    const check = () => {
      const actual: number[][] = []
      const count = world.batch([Position, Velocity], (id, position, velocity) => {
        actual.push([id, position.x, velocity.y])
      })
      expect(actual).toEqual(Array.from(world.query(Position, Velocity), ([id, p, v]) => [id, p.x, v.y]))
      expect(count).toBe(actual.length)
    }
    check()
    const a = world.spawn(Position({ x: 1 }))
    const b = world.spawn(Position({ x: 2 }), Velocity({ y: 3 }))
    const c = world.spawn(Position({ x: 4 }))
    world.add(a, Velocity({ y: 5 }))
    check()
    world.add(c, Velocity({ y: 6 }))
    check()
    const saved = world.snapshot([Position, Velocity])
    world.remove(a, Position)
    world.add(a, Position({ x: 7 }))
    check()
    world.destroy(b)
    world.spawn(Velocity)
    check()
    world.restore(saved, [Position, Velocity])
    check()
    world.replay(['order', 'Position', [c, a, b]], new Map([[Position.key, Position]]))
    check()
  })

  test('читает актуальные объекты, в том числе заменённые через set в том же проходе', () => {
    const world = new World()
    const first = world.spawn(Position, Stock, Selected)
    const last = world.spawn(Position, Stock, Selected)
    const seen: Entity[] = []
    world.batch([Position, Stock, Selected], (id, position, stock) => {
      if (id === first) world.set(last, Stock, { ore: 17 })
      expect(stock).toBe(world.get(id, Stock)!)
      position.x += stock.ore
      seen.push(id)
    })
    expect(seen).toEqual([first, last])
    expect(world.get(last, Position)?.x).toBe(17)
  })

  test('сохраняет полные ID, порядок аргументов и фильтр при широком запросе', () => {
    const world = new World()
    const components = [Velocity, Position, Stock, Path, Selected] as const
    const id = (2 ** 32 + 1) as Entity
    world.spawn(Velocity, Position, Selected)
    world.insert(id, { Velocity: { x: 2 }, Position: { x: 3 }, Stock: { ore: 4 }, Path: { points: [5] }, Selected: {} }, [...components])
    world.spawn(Path, Stock)
    const result: number[] = []
    world.batch(components, (entity, v, p, stock, path) => result.push(entity, v.x, p.x, stock.ore, ...path.points))
    world.batch([Position, Velocity, Path, Stock], (entity, p, v, path, stock) => result.push(entity, p.x, v.x, ...path.points, stock.ore))
    expect(result).toEqual([id, 2, 3, 4, 5, id, 3, 2, 5, 4])
  })

  test('переигрывание порядка ждёт завершения внешнего запроса', () => {
    const world = new World()
    const first = world.spawn(Position, Velocity)
    const last = world.spawn(Position, Velocity)
    const seen: Entity[] = []
    for (const [id] of world.query(Position)) {
      if (id === first) world.replay(['order', 'Position', [last, first]], new Map([[Position.key, Position]]))
      world.batch([Position, Velocity], entity => seen.push(entity))
    }
    world.batch([Position, Velocity], entity => seen.push(entity))
    expect(seen).toEqual([first, last, first, last, last, first])
  })

  test('вложенные обходы разделяют очередь изменений и освобождают её при исключении', () => {
    const world = new World()
    const a = world.spawn(Position, Velocity)
    const b = world.spawn(Position, Velocity)
    const seen: Entity[] = []
    expect(() => world.batch([Position, Velocity], () => {
      world.destroy(a)
      world.batch([Position, Velocity], id => seen.push(id))
      world.batch([Velocity], id => world.remove(id, Velocity))
      expect(world.count(Velocity)).toBe(2)
      throw new Error('стоп')
    })).toThrow('стоп')
    expect(seen).toEqual([a, b])
    expect(world.alive(a)).toBe(false)
    expect(world.has(b, Velocity)).toBe(false)
    world.add(b, Velocity)
    expect(world.batch([Position, Velocity], () => {})).toBe(1)
  })
})

describe('query', () => {
  test('возвращает только сущности со всеми компонентами', () => {
    const world = new World()
    const moving = world.spawn(Position, Velocity({ x: 2 }))
    world.spawn(Position)
    world.spawn(Velocity)

    const found: Entity[] = []
    for (const [entity, position, velocity] of world.query(Position, Velocity)) {
      position.x += velocity.x
      found.push(entity)
    }
    expect(found).toEqual([moving])
    expect(world.get(moving, Position)!.x).toBe(2)
  })

  test('неизвестный миру компонент даёт пустой результат', () => {
    const world = new World()
    world.spawn(Position)
    expect([...world.query(Position, Stock)]).toEqual([])
  })

  test('изменения состава во время обхода применяются после него', () => {
    const world = new World()
    const entities = [1, 2, 3, 4].map((x) => world.spawn(Position({ x })))

    let visited = 0
    for (const [entity] of world.query(Position)) {
      visited++
      world.destroy(entity)
      world.spawn(Position)
      expect(world.count(Position)).toBe(4)
    }
    expect(visited).toBe(4)
    expect(entities.some((entity) => world.alive(entity))).toBe(false)
    expect(world.count(Position)).toBe(4)
  })

  test('досрочный выход из обхода тоже применяет отложенное', () => {
    const world = new World()
    const entity = world.spawn(Position)
    for (const _ of world.query(Position)) {
      world.destroy(entity)
      break
    }
    expect(world.alive(entity)).toBe(false)
  })
})
