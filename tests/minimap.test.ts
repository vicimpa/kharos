import { DEFAULT_SETTINGS } from '@kharos/web/settings'
import { expect, spyOn, test } from 'bun:test'
import { createScene } from '@kharos/web/game/game'
import { createMinimap } from '@kharos/web/game/minimap'
import { createReplica } from '@kharos/session/replica'
import { cssColor } from '@kharos/web/game/resourceColors'
import { Terrain, setTile } from '@kharos/engine/terrain'
import { Building, Ghost, Owner, Position, createSim } from '@kharos/sim'
import { DEPOSIT_TYPES, loadDeposits } from '@kharos/sim/deposits'

function withCanvas(check: () => void) {
  class ImageBuffer {
    data: Uint8ClampedArray
    constructor(width: number, height: number) { this.data = new Uint8ClampedArray(width * height * 4) }
  }
  class CanvasBuffer {
    image?: ImageBuffer
    getContext() { return { putImageData: (image: ImageBuffer) => { this.image = image } } }
  }
  const descriptors = Object.getOwnPropertyDescriptors(globalThis)
  Object.defineProperties(globalThis, {
    ImageData: { configurable: true, value: ImageBuffer },
    OffscreenCanvas: { configurable: true, value: CanvasBuffer },
  })
  try {
    check()
  } finally {
    for (const name of ['ImageData', 'OffscreenCanvas'] as const) {
      const previous = descriptors[name]
      if (previous) Object.defineProperty(globalThis, name, previous)
      else Reflect.deleteProperty(globalThis, name)
    }
  }
}

function withMinimap(check: (sim: ReturnType<typeof createSim>, map: ReturnType<typeof createMinimap>) => void) {
  withCanvas(() => {
    const sim = createSim({ size: 128, height: 64, generator: DEFAULT_SETTINGS.generator, fog: false })
    try {
      sim.deposits.complete = true
      check(sim, createMinimap(createScene(sim, 1, DEFAULT_SETTINGS)))
    } finally { sim.destroy() }
  })
}

function marksOn(map: ReturnType<typeof createMinimap>, terrain?: (pixels?: Uint8ClampedArray) => void) {
  const marks: { color: string; alpha: number }[] = []
  const context = {
    canvas: { width: 16 }, fillStyle: '', globalAlpha: 1,
    fillRect() { marks.push({ color: this.fillStyle, alpha: this.globalAlpha }) },
    drawImage(canvas: { image?: ImageData }) {
      terrain?.(canvas.image?.data)
      terrain = undefined
    },
    strokeRect() {},
  }
  map.draw(context as unknown as CanvasRenderingContext2D)
  return marks
}

test('при непрерывных правках мини-карта успевает нарисовать нижние строки и очищает их при смене мира', () => {
  withCanvas(() => {
    const welcome = { type: 'welcome', player: 1, step: 0.05, options: { size: 128, fog: false, generator: DEFAULT_SETTINGS.generator } } as const
    const sim = createReplica(welcome, () => {}, () => {})
    const map = createMinimap(createScene(sim, 1, DEFAULT_SETTINGS))
    // При таком ходе часов бюджет кадра вмещает лишь часть из 16 строк.
    let ms = 0
    const clock = spyOn(performance, 'now').mockImplementation(() => ms++)
    let alpha = 0
    const draw = () => marksOn(map, pixels => { alpha = pixels?.at(-1) ?? 0 })
    try {
      for (let frame = 0; frame < 16; frame++) {
        setTile(sim.land, 2, 2, { terrain: frame % 2 ? Terrain.Rock : Terrain.Swamp, tier: 1, cliff: false, biome: 0 })
        draw()
      }
      expect(alpha).toBe(255)
      sim.receive({ ...welcome, options: { ...welcome.options, height: 64 } })
      draw()
      expect(alpha).toBe(0)
    } finally {
      clock.mockRestore()
      sim.destroy()
    }
  })
})

test('мини-карта подхватывает и заменяет присланные хостом месторождения без изменения размера холста', () => {
  withMinimap((sim, map) => {
    const draw = () => marksOn(map).map(mark => mark.color)
    expect(draw()).toEqual(['#05090f'])
    for (const kind of ['metal', 'fuel'] as const) {
      loadDeposits(sim.deposits, { cells: [], spots: [1, 1, DEPOSIT_TYPES.indexOf(kind), 200] })
      expect(draw()).toEqual(['#05090f', cssColor(kind)])
    }
    loadDeposits(sim.deposits, { cells: [], spots: [] })
    expect(draw()).toEqual(['#05090f'])
    expect(map.tileAt(1, 1)).toEqual({ x: sim.bounds.right - 1, y: sim.bounds.bottom - 1 })
    expect(map.tileAt(0, 0)).toEqual({ x: sim.bounds.left, y: sim.bounds.top })
  })
})

test('отметка запомненного здания сохраняет цвет владельца и тускнеет до следующего наблюдения', () => {
  withMinimap((sim, map) => {
    const entity = sim.world.spawn(Owner({ player: 2 }), Position({ x: 2, y: 3 }), Building({ type: 'generator' }))
    const live = marksOn(map).at(-1)!
    sim.world.add(entity, Ghost())
    const remembered = marksOn(map).at(-1)!
    expect(remembered.color).toBe(live.color)
    expect(remembered.alpha).toBeGreaterThan(0)
    expect(remembered.alpha).toBeLessThan(live.alpha)
    sim.world.remove(entity, Ghost)
    expect(marksOn(map).at(-1)).toEqual(live)
  })
})
