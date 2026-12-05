import { DEFAULT_CONFIG } from '@kharos/engine/terrain'
import { expect, test } from 'bun:test'
import type { LoopName } from '@kharos/web/audio/synth/common'
import { createMachines } from '@kharos/web/game/sound/machines'
import { Camera } from '@kharos/web/game/camera/view'
import { createSim } from '@kharos/sim'
import { placeBuilding } from '@kharos/sim/base'
import { Assembly, Inventory } from '@kharos/sim/components'

/** Звук работы над миром без браузера: камера в (0, 0), звук записывает, что ему велели. */
function setup() {
  const sim = createSim({ generator: DEFAULT_CONFIG, size: 256 })
  const camera = new Camera()
  camera.width = 1280
  camera.height = 800
  camera.zoomTo(32)
  camera.centerOn(0, 0)
  const levels = new Map<LoopName, number>()
  const audio = { loop: (name: LoopName, volume: number) => levels.set(name, volume) }
  const machines = createMachines({ sim, player: 1, camera }, audio)
  return { sim, levels, update: (seconds = 1) => machines.update(seconds) }
}

test('своя электростанция гудит, чужая — нет', () => {
  const { sim, levels, update } = setup()
  placeBuilding(sim.world, 'generator', 4, 4, 2)
  update()
  expect(levels.get('hum')).toBe(0)
  placeBuilding(sim.world, 'generator', -4, 4, 1)
  update()
  expect(levels.get('hum')).toBeGreaterThan(0)
})

test('шахта и цех затихают через 0.6 секунды после своего последнего изменения', () => {
  const { sim, levels, update } = setup()
  const mine = placeBuilding(sim.world, 'mine', -3, 0, 1)
  const plant = placeBuilding(sim.world, 'blockPlant', 2, 0, 1)
  update(0)
  expect(levels.get('drill')).toBe(0)
  expect(levels.get('machinery')).toBe(0)

  sim.world.get(mine, Inventory)!.items.metalOre = 1
  update(0.25)
  expect(levels.get('drill')).toBeGreaterThan(0)
  expect(levels.get('machinery')).toBe(0)

  sim.world.get(plant, Assembly)!.progress = 1
  update(0.5)
  expect(levels.get('drill')).toBeGreaterThan(0)
  expect(levels.get('machinery')).toBeGreaterThan(0)
  update(0.25)
  expect(levels.get('drill')).toBe(0)
  expect(levels.get('machinery')).toBeGreaterThan(0)
  update(0.5)
  expect(levels.get('machinery')).toBe(0)
})
