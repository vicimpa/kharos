import { expect, test } from 'bun:test'
import { createScene } from '@kharos/client/game/game'
import { createMinimap } from '@kharos/client/game/minimap'
import { cssColor } from '@kharos/client/game/resourceColors'
import { DEFAULT_SETTINGS } from '@kharos/shared/settings'
import { createSim } from '@kharos/sim-ts'
import { DEPOSIT_TYPES, loadDeposits } from '@kharos/sim-ts/deposits'

test('мини-карта подхватывает и заменяет присланные хостом месторождения без изменения размера холста', () => {
  class ImageBuffer {
    data: Uint8ClampedArray
    constructor(width: number, height: number) { this.data = new Uint8ClampedArray(width * height * 4) }
  }
  class CanvasBuffer { getContext() { return { putImageData() {} } } }
  const descriptors = Object.getOwnPropertyDescriptors(globalThis)
  Object.defineProperties(globalThis, {
    ImageData: { configurable: true, value: ImageBuffer },
    OffscreenCanvas: { configurable: true, value: CanvasBuffer },
  })
  const sim = createSim({ size: 128, height: 64, generator: DEFAULT_SETTINGS.generator, fog: false })
  try {
    sim.deposits.complete = true
    const map = createMinimap(createScene(sim, 1, DEFAULT_SETTINGS))
    const marks: string[] = []
    const context = {
      canvas: { width: 16 }, fillStyle: '', fillRect() { marks.push(this.fillStyle) },
      drawImage() {}, strokeRect() {},
    }
    const draw = () => {
      marks.length = 0
      map.draw(context as unknown as CanvasRenderingContext2D)
      return [...marks]
    }
    expect(draw()).toEqual(['#05090f'])
    for (const kind of ['metal', 'fuel'] as const) {
      loadDeposits(sim.deposits, { cells: [], spots: [1, 1, DEPOSIT_TYPES.indexOf(kind), 200] })
      expect(draw()).toEqual(['#05090f', cssColor(kind)])
    }
    loadDeposits(sim.deposits, { cells: [], spots: [] })
    expect(draw()).toEqual(['#05090f'])
    expect(map.tileAt(1, 1)).toEqual({ x: sim.bounds.right - 1, y: sim.bounds.bottom - 1 })
    expect(map.tileAt(0, 0)).toEqual({ x: sim.bounds.left, y: sim.bounds.top })
  } finally {
    sim.destroy()
    for (const name of ['ImageData', 'OffscreenCanvas'] as const) {
      const previous = descriptors[name]
      if (previous) Object.defineProperty(globalThis, name, previous)
      else Reflect.deleteProperty(globalThis, name)
    }
  }
})
