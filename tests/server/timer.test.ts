import { expect, test } from 'bun:test'
import { Loop, World } from '@kharos/engine/ecs'
import { tickSchedule } from '@kharos/server/timer'

test('после долгого вызова сервер не пытается повторно выполнить отброшенные шаги', () => {
  const loop = new Loop({ world: new World(), tick: 1000 })
  const clock = tickSchedule(loop.time)
  clock.advance(0.42, seconds => loop.advance(seconds))
  expect(loop.time.tick).toBe(1005)
  expect(clock.droppedTicks).toBe(3)
  expect(clock.nextDelay(420)).toBe(30)
  // При повторном запуске после ошибки сохранения отсчитываем время заново с остатка шага.
  const resumed = tickSchedule(loop.time)
  expect(resumed.droppedTicks).toBe(0)
  expect(resumed.nextDelay(0)).toBe(30)
})

for (const mode of ['compensated', 'interval'] as const) {
  test(`остановка внутри вызова не оставляет следующий таймер в режиме ${mode}`, async () => {
    const loop = new Loop({ world: new World(), tickRate: 100 })
    const clock = tickSchedule(loop.time)
    let calls = 0
    await new Promise<void>(resolve => {
      const cancel = clock.start(mode, elapsed => {
        calls++
        clock.advance(elapsed / 1000, seconds => loop.advance(seconds))
        cancel()
        resolve()
      })
    })
    await Bun.sleep(40)
    expect(calls).toBe(1)
  })
}
