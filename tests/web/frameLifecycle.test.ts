import { expect, test } from 'bun:test'
import { startFrames } from '@kharos/web/game/frames'
import { stubBrowser } from '../fixtures/browser'

test('остановка из кадра оставляет следующий кадр новой игре', () => {
  const pending = new Map<number, FrameRequestCallback>()
  let nextId = 0
  const restore = stubBrowser({
    requestAnimationFrame(frame: FrameRequestCallback) {
      pending.set(++nextId, frame)
      return nextId
    },
    cancelAnimationFrame(id: number) { pending.delete(id) },
  })
  const draw = (now: number) => {
    for (const [id, frame] of [...pending]) {
      if (pending.delete(id)) frame(now)
    }
  }
  try {
    const shown: string[] = []
    const stop = startFrames(() => {
      shown.push('старая')
      stop()
      startFrames(() => shown.push('новая'))
    })
    draw(0)
    draw(16)
    expect(shown).toEqual(['старая', 'новая'])
  } finally {
    restore()
  }
})
