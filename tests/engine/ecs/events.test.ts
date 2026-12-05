import { describe, expect, test } from 'bun:test'
import { World, type Entity } from '@kharos/engine/ecs'
import { Position, Selected, Stock } from './components'

describe('observe', () => {
  test('отписка внутри входа освобождает ресурс и отменяет оставшиеся вызовы', () => {
    const world = new World()
    const events: string[] = []
    const stop = world.observe([Position], () => {
      events.push('вход')
      stop()
      stopNext()
      return () => events.push('выход')
    })
    const stopNext = world.observe([Position], () => { events.push('отменён') })
    world.spawn(Position)
    world.spawn(Position)
    expect(events).toEqual(['вход', 'выход'])
  })

  test('длинная цепочка изменений из наблюдателей завершается до возврата в игру', () => {
    const world = new World()
    const count = 25_000
    world.observe([Selected], () => {
      if (world.size < count) world.spawn(Selected)
    })
    world.spawn(Selected)
    expect(world.count(Selected)).toBe(count)
  })

  test('удаление из обработчика входа завершает наблюдение и освобождает ресурс', () => {
    const world = new World()
    const active = new Set<Entity>()
    world.observe([Position], id => {
      active.add(id)
      world.destroy(id)
      return () => { active.delete(id) }
    })
    world.spawn(Position)
    expect(world.size).toBe(0)
    expect(active.size).toBe(0)
  })

  test('очистка при уничтожении не оставляет компонентов у мёртвой сущности', () => {
    const world = new World()
    const id = world.spawn(Position, Selected)
    world.observe([Selected], entity => () => world.add(entity, Position))
    world.destroy(id)
    expect(world.count(Position)).toBe(0)
  })

  test('вызывает enter при появлении набора и очистку при его потере', () => {
    const world = new World()
    const log: string[] = []
    world.observe([Position, Selected], (entity, position) => {
      log.push(`enter ${entity} ${position.x}`)
      return () => log.push(`leave ${entity}`)
    })

    const entity = world.spawn(Position({ x: 4 }))
    expect(log).toEqual([])
    world.add(entity, Selected)
    world.remove(entity, Selected)
    world.add(entity, Selected)
    world.destroy(entity)
    expect(log).toEqual([`enter ${entity} 4`, `leave ${entity}`, `enter ${entity} 4`, `leave ${entity}`])
  })

  test('сразу срабатывает для существующих сущностей, а отписка всё очищает', () => {
    const world = new World()
    const entity = world.spawn(Position)
    let active = 0
    const stop = world.observe([Position], () => {
      active++
      return () => active--
    })
    expect(active).toBe(1)
    stop()
    expect(active).toBe(0)

    world.remove(entity, Position)
    world.add(entity, Position)
    expect(active).toBe(0)
  })
})

describe('onChange', () => {
  test('сообщает об изменениях в flush(), по разу на сущность', () => {
    const world = new World()
    const changed: Entity[] = []
    world.onChange(Stock, (entity) => changed.push(entity))

    const depot = world.spawn(Stock)
    world.set(depot, Stock, { ore: 10 })
    world.set(depot, Stock, { ore: 20 })
    expect(changed).toEqual([])
    world.flush()
    expect(changed).toEqual([depot])
    world.flush()
    expect(changed).toEqual([depot])
  })

  test('set с теми же значениями не считается изменением', () => {
    const world = new World()
    const depot = world.spawn(Stock({ ore: 5 }))
    let calls = 0
    world.onChange(Stock, () => calls++)
    world.set(depot, Stock, { ore: 5 })
    world.flush()
    expect(calls).toBe(0)
  })

  test('touch, удаление компонента и отписка', () => {
    const world = new World()
    const entity = world.spawn(Position)
    let calls = 0
    const stop = world.onChange(Position, () => calls++)

    world.get(entity, Position)!.x = 3
    world.touch(entity, Position)
    world.flush()
    expect(calls).toBe(1)

    world.remove(entity, Position)
    world.flush()
    expect(calls).toBe(2)

    stop()
    world.add(entity, Position)
    world.flush()
    expect(calls).toBe(2)
  })
})
