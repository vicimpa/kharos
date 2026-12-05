import { DEFAULT_SETTINGS } from '@kharos/web/settings'
import { expect, test } from 'bun:test'
import { createScene } from '@kharos/web/game/scene'
import { readHud } from '@kharos/web/game/hud/read'
import { createSim } from '@kharos/sim'
import { BUILDINGS, placeBuilding } from '@kharos/sim/base'
import { Inventory, Owner, Position, Producer, Site } from '@kharos/sim/components'
import { addCredits } from '@kharos/sim/economy'
import { addDeposit } from '@kharos/sim/terrain'
import { spawnUnit } from '@kharos/sim/units'

test('панель суммирует груз выбранных машин до округления', () => {
  const sim = createSim({ size: 96, generator: DEFAULT_SETTINGS.generator })
  const scene = createScene(sim, 1, DEFAULT_SETTINGS)
  for (const type of ['truck', 'builder', 'supplier'] as const) {
    for (let i = 0; i < 2; i++) {
      const unit = spawnUnit(sim, type, 1, i, 0)
      const resource = type === 'supplier' ? 'ammo' : 'metal'
      sim.world.get(unit, Inventory)!.items = { [resource]: 0.75 }
      scene.selection.add(unit)
    }
  }
  const hud = readHud(scene)
  expect(hud.cargo?.items).toEqual([{ resource: 'metal', amount: 1 }])
  expect(hud.carry?.items).toEqual([{ resource: 'metal', amount: 1 }])
  expect(hud.supplies?.bays[0]?.have).toBe(1)
})

test('при смешанном выделении панель шахты показывает месторождение под её основанием', () => {
  const sim = createSim({ size: 96, generator: DEFAULT_SETTINGS.generator })
  const scene = createScene(sim, 1, DEFAULT_SETTINGS)
  addDeposit(sim, { x: 0, y: 0, kind: 'metal', reserve: 70 })
  addDeposit(sim, { x: 8, y: 8, kind: 'fuel', reserve: 90 })
  scene.selection.add(placeBuilding(sim.world, 'mine', 0, 0, 1))
  const scout = spawnUnit(sim, 'infantry', 1, 8, 8)
  sim.world.set(scout, Position, { x: 8, y: 8 })
  scene.selection.add(scout)
  expect(readHud(scene).deposit).toEqual({ kind: 'metal', left: 70 })
})

test('смешанное выделение берёт резерв первого своего склада и показывает последний свой космопорт', () => {
  const sim = createSim({ size: 96, generator: DEFAULT_SETTINGS.generator })
  const scene = createScene(sim, 1, DEFAULT_SETTINGS)
  const first = placeBuilding(sim.world, 'metalYard', 0, 0, 1)
  const second = placeBuilding(sim.world, 'metalYard', 4, 0, 1)
  const foreign = placeBuilding(sim.world, 'metalYard', 28, 0, 2)
  sim.world.set(first, Inventory, { reserve: 7, capacity: 100, items: { metal: 10 } })
  sim.world.set(second, Inventory, { reserve: 9, capacity: 50, items: { metal: 4 } })
  sim.world.set(foreign, Inventory, { reserve: 23, capacity: 10, items: { metal: 3 } })
  const a = placeBuilding(sim.world, 'spaceport', 0, 5, 1)
  const b = placeBuilding(sim.world, 'spaceport', 4, 5, 1)
  const enemyPort = placeBuilding(sim.world, 'spaceport', 28, 5, 2)
  const unit = spawnUnit(sim, 'infantry', 1, 0, 11)
  for (const entity of [foreign, first, a, unit, second, b, enemyPort]) scene.selection.add(entity)
  let hud = readHud(scene)
  expect(hud.reserve).toEqual({ buildings: [first, second], amount: 7, capacity: 50 })
  expect(hud.trade?.port).toBe(b)
  expect(hud.trade?.offers.find(({ resource }) => resource === 'metal')?.available).toBe(14)
  expect(hud.units).toEqual([{ type: 'infantry', count: 1 }])
  expect(hud.buildings).toBe(6)
  expect(hud.mixed).toBe(true)

  scene.selection.clear()
  for (const entity of [enemyPort, b, a, second, first, foreign]) scene.selection.add(entity)
  hud = readHud(scene)
  expect(hud.trade?.port).toBe(a)
  expect(hud.reserve).toEqual({ buildings: [second, first], amount: 9, capacity: 50 })
})

test('несколько площадок показывают последнюю, порядок кредита стройкам сохраняется', () => {
  const sim = createSim({ size: 96, generator: DEFAULT_SETTINGS.generator })
  const scene = createScene(sim, 1, DEFAULT_SETTINGS)
  const site = (x: number) => sim.world.spawn(Position({ x, y: 1 }), Owner({ player: 1 }), Site({ type: 'generator' }))
  addCredits(sim, 1, BUILDINGS.generator.cost)
  const first = site(5)
  const second = site(12)
  const builder = spawnUnit(sim, 'builder', 1, 0, 10)
  scene.selection.add(first).add(second).add(builder)
  const hud = readHud(scene)
  expect(hud.buildings).toBe(2)
  expect(hud.mixed).toBe(false)
  expect(hud.site).toMatchObject({ entity: second, started: false, broke: true })
  expect(hud.construction).not.toBeNull()
  scene.selection.delete(first)
  scene.selection.add(first)
  expect(readHud(scene).site).toMatchObject({ entity: first, broke: false })
})

test('верхняя полоса берёт первую свою сеть, а панель станции — последнюю выбранную в своей сети', () => {
  const sim = createSim({ size: 192, generator: DEFAULT_SETTINGS.generator })
  const scene = createScene(sim, 1, DEFAULT_SETTINGS)
  placeBuilding(sim.world, 'command', -56, 0, 1)
  const west = placeBuilding(sim.world, 'generator', -50, 0, 1)
  placeBuilding(sim.world, 'command', 52, 0, 1)
  const east = placeBuilding(sim.world, 'generator', 56, 0, 1)
  placeBuilding(sim.world, 'generator', 56, 4, 1)
  const foreign = placeBuilding(sim.world, 'generator', 3, 0, 2)
  scene.selection.add(foreign).add(west).add(east)
  let hud = readHud(scene)
  expect(hud.grid?.produced).toBe(10)
  expect(hud.power?.produced).toBe(20)
  scene.selection.delete(west)
  scene.selection.add(west)
  hud = readHud(scene)
  expect(hud.grid?.produced).toBe(20)
  expect(hud.power?.produced).toBe(10)
})

test('за панелью материалов остаётся последняя своя стройка или производитель с ожидающим заказом', () => {
  const sim = createSim({ size: 96, generator: DEFAULT_SETTINGS.generator })
  const scene = createScene(sim, 1, DEFAULT_SETTINGS)
  const factory = placeBuilding(sim.world, 'factory', 0, 0, 1)
  sim.world.set(factory, Producer, { queue: ['buggy'] })
  sim.world.set(factory, Inventory, { items: { metal: 5.99 } })
  const site = sim.world.spawn(Owner({ player: 1 }), Position({ x: 7, y: 7 }), Site({ type: 'spaceport' }), Inventory({ capacity: 20, accepts: ['metal'] }))
  const other = placeBuilding(sim.world, 'factory', 12, 0, 2)
  sim.world.set(other, Producer, { queue: ['tank'] })
  scene.selection.add(site).add(factory).add(other)
  expect(readHud(scene).materials).toEqual({ items: [{ resource: 'metal', need: 6, have: 5 }], waiting: true })
  sim.world.set(factory, Inventory, { items: { metal: 6 } })
  expect(readHud(scene).materials?.waiting).toBe(false)
  scene.selection.delete(site)
  scene.selection.add(site)
  expect(readHud(scene).materials).toEqual({ items: [{ resource: 'metal', need: 20, have: 0 }], waiting: true })
  sim.world.set(site, Inventory, { items: { metal: 1 } })
  expect(readHud(scene).materials?.waiting).toBe(false)
})

test('при выключенном дереве технологий HUD показывает все открытия доступными', () => {
  const sim = createSim({ size: 96, generator: DEFAULT_SETTINGS.generator, rules: { techTree: false } })
  const { tech } = readHud(createScene(sim, 1, DEFAULT_SETTINGS))
  expect(tech.topics.length).toBeGreaterThan(0)
  expect(tech.topics.every(topic => topic.status === 'done')).toBe(true)
  expect(tech.plan).toEqual([])
  expect(tech.current).toBeNull()
  sim.destroy()
})
