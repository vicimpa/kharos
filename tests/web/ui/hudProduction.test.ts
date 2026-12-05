import { DEFAULT_SETTINGS } from '@kharos/web/settings'
import { expect, test } from 'bun:test'
import { createScene } from '@kharos/web/game/scene'
import { readHud } from '@kharos/web/game/hud/read'
import { createSim } from '@kharos/sim'
import { placeBuilding } from '@kharos/sim/base'
import { Converting, Producer } from '@kharos/sim/components'
import { buildTicks } from '@kharos/sim/economy'

test('панель различает закруглённые 100%, ожидание выхода, сворачивание и опустевшую очередь', () => {
  const sim = createSim({ size: 96, generator: DEFAULT_SETTINGS.generator })
  const scene = createScene(sim, 1, DEFAULT_SETTINGS)
  const core = placeBuilding(sim.world, 'command', 0, 0, 1)
  scene.selection.add(core)
  const producer = sim.world.get(core, Producer)!
  producer.queue = ['builder']
  const needed = buildTicks('builder', sim.time.step)
  producer.progress = needed - 0.001
  expect(readHud(scene).production).toMatchObject({ progress: 1, exitBlocked: false })
  producer.progress = needed
  expect(readHud(scene).production?.exitBlocked).toBe(true)
  sim.world.add(core, Converting({ left: 3, total: 5 }))
  expect(readHud(scene).production?.exitBlocked).toBe(false)
  sim.world.remove(core, Converting)
  producer.queue = []
  expect(readHud(scene).production?.exitBlocked).toBe(false)
})

test('при групповом выборе заказ идёт в короткую очередь, а на панели видна длинная', () => {
  const sim = createSim({ size: 96, generator: DEFAULT_SETTINGS.generator })
  const scene = createScene(sim, 1, DEFAULT_SETTINGS)
  const first = placeBuilding(sim.world, 'command', 0, 0, 1)
  const second = placeBuilding(sim.world, 'command', 8, 0, 1)
  const third = placeBuilding(sim.world, 'command', 16, 0, 1)
  for (const entity of [first, second, third]) scene.selection.add(entity)
  expect(readHud(scene).production).toMatchObject({ producer: first, busiest: first, count: 3 })
  sim.world.get(first, Producer)!.queue = ['builder']
  sim.world.get(third, Producer)!.queue = ['builder', 'builder']
  expect(readHud(scene).production).toMatchObject({ producer: second, busiest: third, queue: ['builder', 'builder'] })
  scene.selection.add(placeBuilding(sim.world, 'barracks', 0, 8, 1))
  expect(readHud(scene).production).toBeNull()
})
