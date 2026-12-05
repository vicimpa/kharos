import { expect, test } from 'bun:test'
import { TouchGesture } from '@kharos/web/game/input/touch'

const point = (id: number, x: number, y: number, time: number) => ({ id, x, y, time })

test('короткое касание выбирает, протяжка двигает камеру, удержание с протяжкой выбирает рамкой', () => {
  const gesture = new TouchGesture()
  const start = point(1, 120, 200, 0)
  expect(gesture.update('down', start)).toEqual([])
  expect(gesture.update('up', start)).toEqual([{ kind: 'tap', point: start }])

  gesture.update('down', start)
  expect(gesture.update('move', point(1, 124, 201, 30))).toEqual([])
  expect(gesture.update('move', point(1, 140, 202, 60))).toEqual([{ kind: 'pan', dx: 20, dy: 2 }])
  expect(gesture.update('up', point(1, 140, 202, 70))).toEqual([{ kind: 'release' }])

  gesture.update('down', start)
  const end = point(1, 170, 240, 550)
  expect(gesture.update('move', end)).toEqual([{ kind: 'boxStart', point: start }, { kind: 'boxMove', point: end }])
  expect(gesture.update('up', end)).toEqual([{ kind: 'finish', point: end }])
})

test('короткий тап двумя пальцами снимает выделение, после щипка оставшийся палец только двигает карту', () => {
  const gesture = new TouchGesture()
  const a = point(1, 120, 200, 0)
  const b = point(2, 220, 200, 25)
  gesture.update('down', a)
  expect(gesture.update('down', b)).toEqual([{ kind: 'cancel' }])
  expect(gesture.update('up', point(1, 120, 200, 180))).toEqual([])
  expect(gesture.update('up', point(2, 220, 200, 190))).toEqual([{ kind: 'clear' }])

  gesture.update('down', a)
  gesture.update('down', b)
  expect(gesture.update('move', point(2, 240, 200, 70))).toMatchObject([{ kind: 'pinch', scale: 1.2 }])
  gesture.update('up', point(2, 240, 200, 80))
  expect(gesture.update('move', point(1, 100, 220, 100))).toEqual([{ kind: 'pan', dx: -20, dy: 20 }])
  expect(gesture.update('up', point(1, 100, 220, 115))).toEqual([{ kind: 'release' }])
})

test('второй палец или pointercancel отменяют начатую протяжку покрытия', () => {
  const gesture = new TouchGesture()
  const a = point(5, 120, 200, 0)
  const b = point(6, 250, 300, 75)
  expect(gesture.update('down', a, true)).toEqual([{ kind: 'strokeStart', point: a }])
  expect(gesture.update('move', point(5, 122, 200, 40))).toMatchObject([{ kind: 'strokeMove' }])
  expect(gesture.update('down', b)).toEqual([{ kind: 'cancel' }])
  gesture.cancel()
  expect(gesture.update('up', a)).toEqual([])
  expect(gesture.update('up', b)).toEqual([])
  expect(gesture.active).toBe(false)
})

test('плавный щипок включает и первые миллиметры движения обоих пальцев', () => {
  const gesture = new TouchGesture()
  gesture.update('down', point(1, 100, 100, 0))
  gesture.update('down', point(2, 200, 100, 5))
  expect(gesture.update('move', point(1, 96, 100, 20))).toEqual([])
  expect(gesture.update('move', point(2, 206, 100, 35))).toEqual([])
  const actions = gesture.update('move', point(2, 210, 100, 50))
  expect(actions).toMatchObject([{ kind: 'pinch', from: { x: 150, y: 100 }, to: { x: 153, y: 100 }, scale: 1.14 }])
})
