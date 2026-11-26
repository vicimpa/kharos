import { expect, test } from 'bun:test'
import { startFrames } from '@kharos/client/game/frames'

test('остановка из кадра оставляет следующий кадр новой игре', () => {
  const pending = new Map<number, FrameRequestCallback>()
  let nextId = 0
  const request = Object.getOwnPropertyDescriptor(globalThis, 'requestAnimationFrame')
  const cancel = Object.getOwnPropertyDescriptor(globalThis, 'cancelAnimationFrame')
  globalThis.requestAnimationFrame = (frame) => {
    pending.set(++nextId, frame)
    return nextId
  }
  globalThis.cancelAnimationFrame = (id) => { pending.delete(id) }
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
    if (request) Object.defineProperty(globalThis, 'requestAnimationFrame', request)
    else Reflect.deleteProperty(globalThis, 'requestAnimationFrame')
    if (cancel) Object.defineProperty(globalThis, 'cancelAnimationFrame', cancel)
    else Reflect.deleteProperty(globalThis, 'cancelAnimationFrame')
  }
})
