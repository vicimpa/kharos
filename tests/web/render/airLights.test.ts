import { expect, test } from 'bun:test'
import { World } from '@kharos/engine/ecs'
import { Landing, Unit } from '@kharos/sim/components'
import { UNIT_TYPES, flies } from '@kharos/sim/units'
import { drawnAltitude } from '@kharos/web/render/interpolation'
import { createFrameDrawer } from '@kharos/web/render/renderer'
import { UNIT_LIGHTS } from '@kharos/web/render/units/art'
import { projectBeams } from '@kharos/web/render/weather/lighting'

test('при касании вся авиация переходит в наземный слой, в полёте высота известна и без приказа посадки', () => {
  const world = new World()
  for (const type of UNIT_TYPES) {
    const id = world.spawn(Unit({ type }))
    const altitude = () => drawnAltitude(world, id, type)
    if (!flies(type)) {
      expect(altitude()).toBe(0)
      continue
    }
    expect(altitude()).toBe(1)
    world.add(id, Landing({ height: 1 }))
    const landing = world.get(id, Landing)!
    const heights = [1, 0.75, 0.5, 0.25, 0, 0.25, 0.5, 0.75, 1]
    expect(heights.map(height => {
      landing.height = height
      return altitude()
    })).toEqual([1, 0.84375, 0.5, 0.15625, 0, 0.15625, 0.5, 0.84375, 1])
  }
})

test('лучи всех самолётов обходят карту силуэтов, в смешанном кадре каждый сохраняет свою высоту', () => {
  const gl: Pick<WebGL2RenderingContext, 'bindFramebuffer' | 'viewport'> = { bindFramebuffer() {}, viewport() {} }
  const drawer = createFrameDrawer({} as HTMLCanvasElement, gl as WebGL2RenderingContext)
  const world = new World()
  const fleet = UNIT_TYPES.filter(flies).map(type => world.spawn(Unit({ type })))
  const check = (needsOccluders: boolean, heights: number[]) => {
    drawer.draw([{
      draw(frame) {
        for (const [id, { type }] of world.query(Unit)) {
          const { beam } = UNIT_LIGHTS[type]
          frame.lights.beam(10, 5, 0, beam.length, beam.near, beam.spread, beam.level, drawnAltitude(world, id, type))
        }
        const rays: number[][] = []
        expect(projectBeams(frame, { push: (...ray) => rays.push(ray) })).toBe(needsOccluders)
        expect(rays.map(ray => ray[8]).sort()).toEqual(heights)
        for (const ray of rays) expect(ray.slice(0, 2)).toEqual([3, -1])
      },
      destroy() {},
    }], { x: 7, y: 6, zoom: 1 }, 0, 0)
  }
  check(false, fleet.map(() => 1))
  world.add(fleet[0], Landing({ height: 0.5 }))
  check(true, [0.5, ...fleet.slice(1).map(() => 1)])
  world.get(fleet[0], Landing)!.height = 0
  world.spawn(Unit({ type: 'truck' }))
  check(true, [0, 0, ...fleet.slice(1).map(() => 1)])
})
