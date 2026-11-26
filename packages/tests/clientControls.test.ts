import { afterEach, beforeEach, expect, spyOn, test } from 'bun:test'
import { CameraMotion } from '@kharos/client/game/cameraMotion'
import { createControls } from '@kharos/client/game/controls'
import { createScene } from '@kharos/client/game/game'
import { readHud } from '@kharos/client/game/hud'
import { paveStrokeOf } from '@kharos/client/game/placing'
import { prefs, setPrefs } from '@kharos/client/game/prefs'
import { createEditorPanel } from '@kharos/client/gui/screens/editorPanel'
import { playerCamera, setPlayerCamera } from '@kharos/sim-ts/editor'
import { applyEdit } from '@kharos/sim-ts/editOps'
import { DEFAULT_SETTINGS } from '@kharos/shared/settings'
import { CORE, Hauler, PAVE_LIMIT, ROAD_COST, createSim, grantResearch } from '@kharos/sim-ts'
import { placeBuilding } from '@kharos/sim-ts/buildings'
import { addCredits } from '@kharos/sim-ts/economy'
import { spawnUnit } from '@kharos/sim-ts/units'
import { ROUTE_LIMIT, SERVE_LIMIT } from '@kharos/sim-ts/routes'

class TestCanvas extends EventTarget {
  setPointerCapture() {}
  getBoundingClientRect() { return { left: 0, top: 0 } }
}

function setup(fog = true, generator = DEFAULT_SETTINGS.generator) {
  const sim = createSim({ size: 128, fog, generator })
  const scene = createScene(sim, 1, DEFAULT_SETTINGS)
  scene.camera.width = scene.camera.height = 320
  const motion = new CameraMotion(scene.camera)
  const canvas = new TestCanvas()
  const controls = createControls(canvas as unknown as HTMLCanvasElement, scene, motion)
  const pointer = (kind: string, x: number, y: number, options: Partial<PointerEvent> = {}) => {
    canvas.dispatchEvent(Object.assign(new Event(kind), {
      offsetX: x, offsetY: y, clientX: x, clientY: y, movementX: 0, movementY: 0,
      button: 0, pointerType: 'mouse', pointerId: 1, isPrimary: true, shiftKey: false, ...options,
    }))
  }
  return { sim, scene, controls, pointer }
}

let previous: PropertyDescriptorMap
beforeEach(() => {
  previous = {}
  for (const name of ['window', 'document', 'HTMLInputElement']) {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, name)
    if (descriptor) previous[name] = descriptor
  }
  Object.defineProperties(globalThis, {
    HTMLInputElement: { configurable: true, value: class {} },
    window: { configurable: true, value: new EventTarget() },
    document: { configurable: true, value: Object.assign(new EventTarget(), { documentElement: new EventTarget() }) },
  })
})
afterEach(() => {
  for (const name of ['window', 'document', 'HTMLInputElement']) {
    if (previous[name]) Object.defineProperty(globalThis, name, previous[name])
    else Reflect.deleteProperty(globalThis, name)
  }
})

test('прокрутка у края включается для свободной мыши и прекращается после потери фокуса', () => {
  const { scene, controls, pointer } = setup()
  const saved = prefs()
  try {
    setPrefs({ ...saved, edgeScroll: false })
    pointer('pointermove', 319, 160)
    controls.update(0.1)
    expect(scene.camera.x).toBe(0)
    setPrefs({ ...saved, edgeScroll: true })
    controls.update(0.1)
    expect(scene.camera.x).toBeGreaterThan(0)
    window.dispatchEvent(new Event('blur'))
    expect(scene.camera.pointer).toBeNull()
    scene.camera.pointer = { x: 319, y: 160 }
    scene.touch = true
    controls.update(0.1)
    expect(scene.camera.pointer).toBeNull()
  } finally {
    controls.destroy()
    setPrefs(saved)
  }
})

test('предпросмотр большой укладки сохраняет первые разрешённые лимитом тайлы прямоугольника и линии', () => {
  const { scene, controls } = setup()
  const from = { x: 1023, y: 1023 }
  scene.camera.pointer = scene.camera.tileToScreen(0, 0)
  scene.targeting = { type: 'pave', tool: 'foundation', from }
  const expected = Array.from({ length: PAVE_LIMIT }, (_, x) => [x, 0]).flat()
  expect(paveStrokeOf(scene)?.tiles).toEqual(expected)
  scene.targeting = { type: 'pave', tool: 'road', from }
  const line = Array.from({ length: PAVE_LIMIT }, (_, i) => [1023 - i, 1023]).flat()
  expect(paveStrokeOf(scene)?.tiles).toEqual(line)
  controls.destroy()
})

test('протяжка дороги с Shift передаёт строителю оплачиваемые тайлы в порядке предпросмотра', () => {
  const { sim, scene, pointer, controls } = setup(false, { ...DEFAULT_SETTINGS.generator, blank: true })
  const builder = spawnUnit(sim, 'builder', 1, -3, 0)
  scene.selection.add(builder)
  addCredits(sim, 1, ROAD_COST * 2)
  grantResearch(sim, 1, ['roads'])
  scene.targeting = { type: 'pave', tool: 'road', from: null }
  const from = scene.camera.tileToScreen(-1.5, 0.5)
  const to = scene.camera.tileToScreen(1.5, 0.5)
  const send = spyOn(sim, 'send')
  pointer('pointerdown', from.x, from.y, { shiftKey: true })
  pointer('pointermove', to.x, to.y, { shiftKey: true })
  expect(paveStrokeOf(scene)?.short).toEqual([false, false, true, true])
  pointer('pointerup', to.x, to.y, { shiftKey: true })
  expect(send).toHaveBeenCalledWith(1, { type: 'pave', kind: 'road', tiles: [-2, 0, -1, 0], builders: [builder], queue: true })
  expect(scene.targeting).toEqual({ type: 'pave', tool: 'road', from: null })
  controls.destroy()
})

test('пустая добавочная рамка сохраняет ранее выбранное здание', () => {
  const { sim, scene, pointer, controls } = setup()
  const building = placeBuilding(sim.world, CORE, 0, 0, 1)
  scene.selection.add(building)
  pointer('pointerdown', 10, 10, { shiftKey: true })
  pointer('pointermove', 60, 60, { shiftKey: true })
  pointer('pointerup', 60, 60, { shiftKey: true })
  expect([...scene.selection]).toEqual([building])
  controls.destroy()
})

test('исчезновение строителя во время укладки освобождает протяжку вместе с инструментом', () => {
  const { sim, scene, pointer, controls } = setup(false)
  const builder = spawnUnit(sim, 'builder', 1, 0, 0)
  scene.selection.add(builder)
  scene.targeting = { type: 'pave', tool: 'wall', from: null }
  pointer('pointerdown', 80, 80)
  scene.selection.delete(builder)
  controls.update(0)
  pointer('pointerup', 80, 80)
  scene.selection.add(builder)
  window.dispatchEvent(Object.assign(new Event('keydown'), { code: 'Escape' }))
  expect(scene.selection.size).toBe(0)
  controls.destroy()
})

test('конец рамки берётся из отпускания даже если браузер объединил движения между кадрами', () => {
  const { sim, scene, pointer, controls } = setup()
  const unit = spawnUnit(sim, 'infantry', 1, 0, 0)
  pointer('pointerdown', 70, 70)
  pointer('pointermove', 100, 100)
  pointer('pointerup', 250, 230)
  expect([...scene.selection]).toEqual([unit])
  controls.destroy()
})

test('протяжка правой кнопки без промежуточного события не посылает приказ при отпускании', () => {
  const { sim, scene, pointer, controls } = setup()
  const unit = spawnUnit(sim, 'infantry', 1, 0, 0)
  const send = spyOn(sim, 'send')
  scene.selection.add(unit)
  pointer('pointerdown', 100, 100, { button: 2 })
  pointer('pointerup', 170, 140, { button: 2 })
  expect(send).not.toHaveBeenCalled()
  controls.destroy()
})

test('протяжка мышью при выборе складов сохраняет приказ грузовику и не оставляет рамку выделения', () => {
  const { sim, scene, pointer, controls } = setup(false)
  const truck = spawnUnit(sim, 'truck', 1, 0, 0)
  scene.selection.add(truck)
  const send = spyOn(sim, 'send')
  for (const type of ['route', 'serve', 'carry'] as const) {
    const draft = type === 'carry' ? { type, pick: 'source' as const } : { type, buildings: [] }
    scene.targeting = draft
    pointer('pointerdown', 80, 80)
    pointer('pointermove', 220, 220)
    expect(scene.selectionBox).toBeNull()
    pointer('pointerup', 220, 220)
    expect(scene.selectionBox).toBeNull()
    expect(scene.targeting).toEqual(draft)
    expect([...scene.selection]).toEqual([truck])
  }
  expect(send).not.toHaveBeenCalled()
  controls.destroy()
})

test('щелчок по юниту между двумя щелчками по зданию прерывает двойной выбор вида', () => {
  const { sim, scene, pointer, controls } = setup(false)
  const first = placeBuilding(sim.world, 'metalYard', 0, 0, 1)
  const second = placeBuilding(sim.world, 'metalYard', 3, 0, 1)
  const soldier = spawnUnit(sim, 'infantry', 1, -3, 0)
  const click = (tileX: number) => {
    const { x, y } = scene.camera.tileToScreen(tileX + 0.5, 0.5)
    pointer('pointerdown', x, y)
    pointer('pointerup', x, y)
  }
  click(0)
  click(-3)
  expect([...scene.selection]).toEqual([soldier])
  click(0)
  expect([...scene.selection]).toEqual([first])
  click(0)
  expect([...scene.selection]).toEqual([first, second])
  controls.destroy()
})

test('палец выбирает мелкий юнит с допуском, мышь сохраняет точность, второй указатель не завершает чужой жест', () => {
  const { sim, scene, pointer, controls } = setup()
  const unit = spawnUnit(sim, 'infantry', 1, 0, 0)
  scene.camera.zoom = 4
  pointer('pointerdown', 178, 162)
  pointer('pointerup', 178, 162)
  expect(scene.selection.size).toBe(0)
  pointer('pointerdown', 178, 162, { pointerType: 'touch' })
  pointer('pointerup', 178, 162, { pointerType: 'touch' })
  expect([...scene.selection]).toEqual([unit])
  pointer('pointerdown', 100, 100, { pointerId: 3 })
  pointer('pointerup', 100, 100, { pointerType: 'pen', pointerId: 4 })
  expect([...scene.selection]).toEqual([unit])
  pointer('pointerup', 100, 100, { pointerId: 3 })
  expect(scene.selection.size).toBe(0)
  controls.destroy()
})

test('горячая клавиша патруля заменяет незавершённый приказ грузовику из смешанного выделения', () => {
  const { sim, scene, controls } = setup()
  scene.selection.add(spawnUnit(sim, 'infantry', 1, 0, 0))
  scene.selection.add(spawnUnit(sim, 'truck', 1, 2, 0))
  scene.targeting = { type: 'carry', pick: 'source' }
  window.dispatchEvent(Object.assign(new Event('keydown'), { code: 'KeyP' }))
  expect(readHud(scene).mode).toEqual({ kind: 'patrolling' })
  controls.destroy()
})

test('патруль продолжает маршрут с Shift, принимает рамку как выделение и сохраняется при панораме', () => {
  const { sim, scene, pointer, controls } = setup(false)
  const soldier = spawnUnit(sim, 'infantry', 1, 0, 0)
  const other = spawnUnit(sim, 'infantry', 1, 3, 0)
  const send = spyOn(sim, 'send')
  scene.selection.add(soldier)
  scene.targeting = { type: 'patrol' }
  pointer('pointerdown', 80, 80, { shiftKey: true })
  pointer('pointerup', 80, 80, { shiftKey: true })
  expect(send).toHaveBeenLastCalledWith(1, { type: 'patrol', units: [soldier], points: [-3, -3], append: true })
  pointer('pointerdown', 100, 100, { button: 2 })
  pointer('pointerup', 120, 110, { button: 2 })
  expect(scene.targeting).toEqual({ type: 'patrol' })
  const point = scene.camera.tileToScreen(3.5, 0.5)
  pointer('pointerdown', point.x - 12, point.y - 12)
  pointer('pointerup', point.x + 12, point.y + 12)
  expect([...scene.selection]).toEqual([other])
  expect(scene.targeting).toBeNull()
  expect(send).toHaveBeenCalledTimes(1)
  controls.destroy()
})

test('ручная перевозка принимает правый щелчок по складу, отказ слева сохраняет выбор, а справа отменяет', () => {
  const { sim, scene, pointer, controls } = setup(false)
  const truck = spawnUnit(sim, 'truck', 1, -3, -3)
  scene.selection.add(truck)
  const from = placeBuilding(sim.world, 'metalYard', 0, 0, 1)
  const to = placeBuilding(sim.world, 'metalYard', 3, 0, 1)
  const send = spyOn(sim, 'send')
  const click = (tileX: number, button: number) => {
    const { x, y } = scene.camera.tileToScreen(tileX + 0.5, 0.5)
    pointer('pointerdown', x, y, { button })
    pointer('pointerup', x, y, { button })
  }
  scene.targeting = { type: 'carry', pick: 'source' }
  click(-3, 0)
  expect(scene.targeting).toEqual({ type: 'carry', pick: 'source' })
  click(-3, 2)
  expect(scene.targeting).toBeNull()
  scene.targeting = { type: 'carry', pick: 'source' }
  click(0, 2)
  expect(scene.truckMenu).toBe(from)
  expect(scene.targeting).toBeNull()
  scene.targeting = { type: 'carry', pick: { from, resource: 'metal', amount: 3 } }
  click(3, 2)
  expect(send).toHaveBeenCalledTimes(1)
  expect(send).toHaveBeenCalledWith(1, { type: 'carry', units: [truck], from, to, resource: 'metal', amount: 3 })
  controls.destroy()
})

test('при касании ближе к противнику отряд получает приказ в центр видимой цели', () => {
  const { sim, scene, pointer, controls } = setup(false)
  const unit = spawnUnit(sim, 'infantry', 1, 0, 0)
  spawnUnit(sim, 'infantry', 2, 4, 0)
  const send = spyOn(sim, 'send')
  scene.camera.zoom = 4
  scene.selection.add(unit)
  scene.touchQueue = true
  pointer('pointerdown', 176, 171, { pointerType: 'touch' })
  pointer('pointerup', 176, 171, { pointerType: 'touch' })
  expect([...scene.selection]).toEqual([unit])
  expect(send).toHaveBeenCalledWith(1, { type: 'order', units: [unit], x: 4.5, y: 0.5, queue: true })
  controls.destroy()
})

test('касание в тумане сохраняет точку игрока независимо от находящегося рядом противника', () => {
  const { sim, scene, pointer, controls } = setup()
  const unit = spawnUnit(sim, 'infantry', 1, -40, -40)
  const foe = spawnUnit(sim, 'infantry', 2, 4, 0)
  expect(sim.vision.seesEntity(1, foe)).toBe(false)
  const send = spyOn(sim, 'send')
  scene.camera.zoom = 4
  scene.selection.add(unit)
  pointer('pointerdown', 176, 171, { pointerType: 'touch' })
  pointer('pointerup', 176, 171, { pointerType: 'touch' })
  expect(send).toHaveBeenCalledWith(1, { type: 'order', units: [unit], x: 4, y: 2.75, queue: false })
  controls.destroy()
})

test('остановки грузовика набираются по порядку, здания обслуживания отмечаются и снимаются', () => {
  const { sim, scene, controls, pointer } = setup(false)
  const truck = spawnUnit(sim, 'truck', 1, 0, 3)
  scene.selection.add(truck)
  const left = placeBuilding(sim.world, CORE, -4, -2, 1)
  const right = placeBuilding(sim.world, CORE, 2, -2, 1)
  placeBuilding(sim.world, CORE, -4, 2, 2)
  const send = spyOn(sim, 'send')
  const click = (tileX: number, tileY: number, options?: Partial<PointerEvent>) => {
    const { x, y } = scene.camera.tileToScreen(tileX + 0.5, tileY + 0.5)
    pointer('pointerdown', x, y, options)
    pointer('pointerup', x, y, options)
  }
  scene.targeting = { type: 'route', buildings: [] }
  click(-4, -2)
  click(-4, -2)
  click(-4, 2)
  click(2, -2)
  click(-4, -2)
  expect(readHud(scene).mode).toEqual({ kind: 'routing', stops: 3 })
  click(0, 0, { button: 2 })
  expect(send).toHaveBeenLastCalledWith(1, { type: 'route', units: [truck], stops: [left, right, left] })

  scene.targeting = { type: 'serve', buildings: [] }
  for (const tileX of [-4, 2, -4]) click(tileX, -2, { pointerType: 'touch' })
  expect(readHud(scene).mode).toEqual({ kind: 'serving', count: 1 })
  controls.finishMode()
  expect(send).toHaveBeenLastCalledWith(1, { type: 'serve', units: [truck], buildings: [right] })

  scene.targeting = { type: 'route', buildings: [] }
  click(-4, -2)
  window.dispatchEvent(Object.assign(new Event('keydown'), { code: 'Enter' }))
  expect(readHud(scene).mode).toBeNull()
  expect(send).toHaveBeenCalledTimes(2)
  controls.destroy()
})

test('Escape отменяет выбор складов до снятия выделения, потеря грузовика завершает выбор без приказа', () => {
  const { sim, scene, controls } = setup()
  const truck = spawnUnit(sim, 'truck', 1, 0, 0)
  scene.selection.add(truck)
  const send = spyOn(sim, 'send')
  scene.targeting = { type: 'serve', buildings: [] }
  window.dispatchEvent(Object.assign(new Event('keydown'), { code: 'Escape' }))
  expect(scene.targeting).toBeNull()
  expect([...scene.selection]).toEqual([truck])
  scene.targeting = { type: 'route', buildings: [] }
  scene.selection.clear()
  controls.update(0)
  expect(scene.targeting).toBeNull()
  expect(send).not.toHaveBeenCalled()
  controls.destroy()
})

for (const [type, limit] of [['route', ROUTE_LIMIT], ['serve', SERVE_LIMIT]] as const) {
  test(`выбор складов ${type} показывает ровно те здания, которые примет грузовик`, () => {
    const { sim, scene, pointer, controls } = setup(false)
    const truck = spawnUnit(sim, 'truck', 1, 0, 0)
    scene.selection.add(truck)
    scene.camera.zoom = 6
    const stops = Array.from({ length: limit + 1 }, (_, index) => {
      const x = (index % 5) * 4 - 9
      const y = Math.floor(index / 5) * 4 - 7
      const building = placeBuilding(sim.world, 'metalYard', x, y, 1)
      return { building, screen: scene.camera.tileToScreen(x + 0.5, y + 0.5) }
    })
    const click = ({ screen: { x, y } }: typeof stops[number]) => {
      pointer('pointerdown', x, y)
      pointer('pointerup', x, y)
    }
    scene.targeting = { type, buildings: [] }
    for (const stop of stops) click(stop)
    expect(scene.targeting.buildings).toEqual(stops.slice(0, limit).map(stop => stop.building))
    if (type === 'serve') {
      click(stops[0])
      click(stops[limit])
      expect(scene.targeting.buildings).toEqual(stops.slice(1).map(stop => stop.building))
    }
    const selected = [...scene.targeting.buildings]
    controls.finishMode()
    sim.advance(sim.time.step)
    expect(sim.world.get(truck, Hauler)![type]).toEqual(selected)
    controls.destroy()
  })
}

test('панель и выбор группы сохраняют порядок видов при равенстве и исключают потерянных и чужих', () => {
  const { sim, scene, controls } = setup(false)
  try {
    const tank = spawnUnit(sim, 'tank', 1, 0, 0)
    const buggy = spawnUnit(sim, 'buggy', 1, 4, 0)
    const gone = spawnUnit(sim, 'buggy', 1, 7, 0)
    const foreign = spawnUnit(sim, 'buggy', 2, 10, 0)
    const command = placeBuilding(sim.world, 'command', -8, -8, 1)
    sim.world.destroy(gone)
    scene.groups.set('1', [command, foreign, tank, gone, buggy])
    scene.groups.set('2', [foreign, gone])
    controls.selectGroup('1', false)
    expect([...scene.selection]).toEqual([command, tank, buggy])
    expect(scene.groups.get('1')).toEqual([command, tank, buggy])
    expect(readHud(scene).groups).toEqual([{ digit: '1', count: 3, unit: 'tank', building: null, selected: true }])
    controls.selectGroup('2', false)
    expect(scene.groups.has('2')).toBe(false)
    expect([...scene.selection]).toEqual([command, tank, buggy])
  } finally {
    controls.destroy()
    sim.destroy()
  }
})

test('закрытие управления отключает мышь на холсте и клавиши окна', () => {
  const { sim, scene, controls, pointer } = setup()
  const key = () => window.dispatchEvent(Object.assign(new Event('keydown'), { code: 'KeyG', altKey: true }))
  try {
    key()
    expect(scene.grid).toBe(true)
    pointer('pointermove', 8, 12)
    expect(scene.camera.pointer).toEqual({ x: 8, y: 12 })
    controls.destroy()
    controls.destroy()
    key()
    pointer('pointermove', 15, 25)
    expect(scene.grid).toBe(true)
    expect(scene.camera.pointer).toEqual({ x: 8, y: 12 })
  } finally {
    controls.destroy()
    sim.destroy()
  }
})

test('рамка камеры редактора перехватывает нажатие поверх юнита и отпускает угол после изменения масштаба', () => {
  const { sim, scene, controls } = setup()
  const selected = spawnUnit(sim, 'builder', 1, -3, -3)
  spawnUnit(sim, 'tank', 1, 5, 0)
  scene.selection.add(selected)
  setPlayerCamera(sim, 1, { x: 0.5, y: 0.5, zoom: 32 })
  const panel = createEditorPanel({ sim, game: { scene, lookAt() {} }, apply: op => applyEdit(sim, op) })
  try {
    const gesture = scene.edit!
    gesture.press({ x: 5.5, y: 0.5 }, 'down', false)
    gesture.press({ x: 6.5, y: 1.5 }, 'up', false)
    expect(playerCamera(sim, 1)).toEqual({ x: 1.5, y: 1.5, zoom: 32 })
    expect([...scene.selection]).toEqual([selected])

    gesture.press({ x: 6.5, y: 6.5 }, 'down', true)
    gesture.press({ x: 11.5, y: 11.5 }, 'up', true)
    gesture.press({ x: 21.5, y: 21.5 }, 'drag', false)
    expect(playerCamera(sim, 1)).toEqual({ x: 1.5, y: 1.5, zoom: 16 })
    expect(scene.selectionBox).toBeNull()
  } finally {
    panel.destroy()
    controls.destroy()
    sim.destroy()
  }
})
