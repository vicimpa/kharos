import { DEFAULT_SETTINGS } from '@kharos/web/settings'
import { expect, test } from 'bun:test'
import { CameraMotion } from '@kharos/web/game/camera/motion'
import { createMapActions } from '@kharos/web/game/input/mapActions'
import { createScene } from '@kharos/web/game/scene'
import { createSelectionControls } from '@kharos/web/game/input/selection'
import { createSim } from '@kharos/sim'
import { placeBuilding } from '@kharos/sim/base'
import { Producer } from '@kharos/sim/components'

test('выбор здания и контекстное действие на карте задают точку сбора без браузера', () => {
  const sim = createSim({ size: 128, fog: false, generator: DEFAULT_SETTINGS.generator })
  try {
    const scene = createScene(sim, 1, DEFAULT_SETTINGS)
    const actions = createMapActions(scene, createSelectionControls(scene, new CameraMotion(scene.camera)))
    const base = placeBuilding(sim.world, 'command', 1, 1, 1)
    actions.primary({ x: 1.5, y: 1.5 }, { shiftKey: false })
    expect([...scene.selection]).toEqual([base])
    actions.secondary({ x: 10.8, y: -7.2 }, false)
    sim.advance(sim.time.step)
    expect(sim.world.get(base, Producer)?.rally).toEqual([10, -8])
  } finally {
    sim.destroy()
  }
})

test('выбор пустой точки для погрузки сообщает об отказе и сохраняет незавершённый приказ', () => {
  const sim = createSim({ size: 128, fog: false, generator: DEFAULT_SETTINGS.generator })
  try {
    const scene = createScene(sim, 1, DEFAULT_SETTINGS)
    const actions = createMapActions(scene, createSelectionControls(scene, new CameraMotion(scene.camera)))
    let denials = 0
    scene.feedback = { command() {}, denied: () => { denials++ } }
    scene.targeting = { type: 'carry', pick: 'source' }
    actions.primary({ x: 6, y: 1 }, { shiftKey: false })
    expect(denials).toBe(1)
    expect(scene.targeting).toEqual({ type: 'carry', pick: 'source' })
  } finally {
    sim.destroy()
  }
})
