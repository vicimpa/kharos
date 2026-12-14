import { expect, test } from 'bun:test'
import { Trade, Transfer } from '@kharos/sim/components'
import { shuttlePose, shuttleWake } from '@kharos/web/game/shuttle'

const at = { x: 8, y: -3 }
const pad = { x: at.x + 22 / 16, y: at.y + 24 / 16 }
const time = (ticks: number, start = 123) => ({ tick: start + ticks, alpha: 0, step: 0.05 })
function sample(seconds: number, port = 42, start = 123) {
  const ticks = Math.round(seconds * 20)
  return shuttlePose(port, at, Trade.create({ wanted: 5, total: 400, left: 400 - ticks }), time(ticks, start))
}
const distance = (seconds: number) => {
  const { x, y, lift } = sample(seconds)!
  return Math.hypot(x - pad.x, y + lift * 0.64 - pad.y)
}

test('челнок ждёт готовности партии, не прилетает за покупкой и не возвращается за оплатой', () => {
  expect(shuttlePose(42, at, Trade.create({ wanted: 5 }), time(0))).toBeUndefined()
  expect(shuttlePose(42, at, Trade.create({ wanted: 5, buy: true, total: 400, left: 390 }), time(10))).toBeUndefined()
  expect(sample(0)).toMatchObject({ alpha: 0, flash: 0, inbound: true })
  expect(sample(0.45)!.flash).toBeCloseTo(1)
  expect(sample(6.4)!.flash).toBeCloseTo(1)
  expect(sample(6.75)!.alpha).toBe(0)
  for (const seconds of [7, 10, 18, 19.95, 20]) expect(sample(seconds)).toBeUndefined()
})

test('на заходе скорость падает, на площадке корабль стоит ровно, после вертикального взлёта разгоняется', () => {
  expect(distance(0.5) - distance(1)).toBeGreaterThan(distance(1) - distance(1.5))
  expect(distance(1.5)).toBeGreaterThan(0)
  expect(distance(2.35)).toBeCloseTo(0)
  for (const seconds of [2.85, 3.4, 3.95]) {
    expect(sample(seconds)).toMatchObject({ ...pad, facing: -Math.PI / 2, lift: 0, thrust: 0, docked: true, alpha: 1 })
  }
  expect(sample(4.5)!.lift).toBeGreaterThan(0)
  expect(distance(4.5)).toBeCloseTo(0)
  expect(distance(5.5)).toBeGreaterThan(distance(5))
  expect(distance(6) - distance(5.5)).toBeGreaterThan(distance(5.5) - distance(5))
})

test('точки варпа стабильны в пределах рейса, меняются у следующего и разнесены хотя бы на 60°', () => {
  const gate = (seconds: number, port: number, start: number) => {
    const { gateX, gateY } = sample(seconds, port, start)!
    return [gateX - pad.x, gateY + 0.64 - pad.y] as const
  }
  for (let start = 0; start < 64; start++) {
    const a = gate(0.45, 42, start), b = gate(6.4, 42, start)
    expect(gate(1.75, 42, start)).toEqual(a)
    expect(gate(5, 42, start)).toEqual(b)
    expect(gate(0.45, 43, start)).not.toEqual(a)
    expect(gate(6.4, 42, start + 400)).not.toEqual(b)
    for (const point of [a, b]) {
      expect(Math.hypot(...point)).toBeGreaterThanOrEqual(6 - 1e-8)
      expect(Math.hypot(...point)).toBeLessThan(8.5)
    }
    expect((a[0] * b[0] + a[1] * b[1]) / (Math.hypot(...a) * Math.hypot(...b))).toBeLessThanOrEqual(0.5)
  }
})

test('в самом коротком рейсе к союзнику между взлётом и заходом у его штаба есть пауза', () => {
  const gift = (ticks: number) => shuttlePose(42, at,
    Transfer.create({ to: 2, x: -18, y: 7, goods: { metal: 5 }, total: 200, left: 200 - ticks }), time(ticks))
  expect(gift(68)).toMatchObject({ ...pad, docked: true })
  expect(gift(140)).toBeUndefined()
  expect(gift(152)!.flash).toBeCloseTo(1)
  expect(gift(199)!.x).toBeCloseTo(-17.5)
  expect(gift(199)!.y).toBeCloseTo(7.5, 1)
  expect(gift(200)).toBeUndefined()
})

test('червоточина открывается перед кораблём, в миг вспышки он пересекает её центр', () => {
  const before = sample(6.1)!
  expect(before.opening).toBeGreaterThan(0.9)
  expect(before.alpha).toBe(1)
  expect(Math.hypot(before.x - before.gateX, before.y - before.gateY)).toBeGreaterThan(1.5)
  const crossing = sample(6.4)!
  expect(crossing.x).toBeCloseTo(before.gateX)
  expect(crossing.y).toBeCloseTo(before.gateY)
  expect(crossing.flash).toBeCloseTo(1)
  expect(sample(6.55)!.alpha).toBe(0)
  expect(sample(6.55)!.opening).toBeGreaterThan(0)
})

test('два следа идут от сопел, восстанавливаются без истории кадров и рассеиваются после закрытия перехода', () => {
  const trace = (tick: number, buy = false) => {
    const points: number[][] = []
    shuttleWake(42, at, Trade.create({ wanted: 5, total: 400, left: 400 - tick, buy }), time(tick),
      (x, y, age, opacity) => points.push([x, y, age, opacity]))
    return points
  }
  expect(trace(90)).toHaveLength(0)
  expect(trace(128, true)).toHaveLength(0)
  const trail = trace(128)
  expect(trail.length).toBeGreaterThan(40)
  expect(trail.length).toBeLessThan(68)
  const [a, b] = trail.slice(-2)
  expect(Math.hypot(a[0] - b[0], a[1] - b[1])).toBeCloseTo(1.12, 1)
  expect(trace(142).length).toBeGreaterThan(0)
  expect(trace(160).length).toBeLessThan(trail.length)
  expect(trace(172)).toHaveLength(0)
  expect(trace(128)).toEqual(trail)
})
