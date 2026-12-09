import { expect, test } from 'bun:test'
import { movementDelivery } from './delivery'

test('клиент различает перемещение, разворот и повторный вход в обзор', () => {
  const box = { left: -1, right: 1, top: -1, bottom: 1 }
  const delivery = movementDelivery([box, box], [new Set([7]), new Set([8])])
  delivery.report({ player: 1, visible: 55, queued: 42, immediate: 3, requiredBytes: 140, checked: 24, waited: 25, late: 2 })
  delivery.report({ player: 2, visible: 8, queued: 1, immediate: 2, requiredBytes: 4, checked: 1, waited: 1, late: 0 })
  delivery.report({ player: 1, visible: 50, queued: 45, immediate: 4, requiredBytes: 50, checked: 12, waited: 22, late: 1 })
  delivery.receive(1, 0, [7, 0, 0, 0, 1], [])
  delivery.receive(2, 0, [7, 0, 0, 0, 1], [])
  delivery.receive(1, 1, [7, 0, 0, 1, 1, 4, 0, 0, NaN, 1], [])
  delivery.receive(1, 3, [7, -1, 1, 1, 2, 4, 2, 2, NaN, 2], [])
  delivery.receive(2, 3, [7, -1, 1, 1, 3], [])
  delivery.receive(1, 8, [7, 2, 1, 1, 5], [])
  delivery.receive(1, 9, [], [7])
  delivery.receive(1, 10, [7, 0, 0, 1, 1], [])
  expect(delivery.summary()).toEqual({
    frames: 6, records: 7,
    screen: { updates: 2, p50: 2, p95: 3, max: 3 },
    outside: { updates: 1, p50: 5, p95: 5, max: 5 },
    rearByPlayer: { min: 0, p50: 0, max: 2 },
    byPlayer: [
      { player: 1, peakVisible: 55, peakQueue: 45, immediate: 7, requiredBytes: 190, checked: 36, late: 3, maxWait: 25, screen: 1, outside: 1, rear: 2 },
      { player: 2, peakVisible: 8, peakQueue: 1, immediate: 2, requiredBytes: 4, checked: 1, late: 0, maxWait: 1, screen: 1, outside: 0, rear: 0 },
    ],
  })
})
