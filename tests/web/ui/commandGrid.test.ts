import { createSim } from '@kharos/sim'
import { type BuildingType, placeBuilding } from '@kharos/sim/base'
import { Building, Flight, Inventory } from '@kharos/sim/components'
import { addCredits, grantResearch, type Good, put } from '@kharos/sim/economy'
import { spawnUnit } from '@kharos/sim/units'
import type { Actions } from '@kharos/web/ui/commands/grid'
import { DEFAULT_SETTINGS } from '@kharos/web/settings'
import { expect, test } from 'bun:test'
import { createScene } from '@kharos/web/game/scene'
import { readHud } from '@kharos/web/game/hud/read'
import { commandsOf, type Page } from '@kharos/web/ui/commands/pages'
import { chainOf, sourceOf } from '@kharos/web/ui/commands/sources'

const none = () => {}
const actions: Actions = {
  send: none, route: none, serve: none, freight: none, carry: none, patrol: none, aim: none, deploy: none, pick: none,
  draft: none, tech: none, place: none, pave: none, open: none,
}

test('космопорт показывает биржу и закупку лития только после соответствующих исследований', () => {
  const sim = createSim({ size: 96, generator: DEFAULT_SETTINGS.generator, rules: { techTree: true } })
  try {
    addCredits(sim, 1, 1000)
    grantResearch(sim, 1, ['trade'])
    const scene = createScene(sim, 1, DEFAULT_SETTINGS)
    const port = placeBuilding(sim.world, 'spaceport', 0, 0, 1)
    scene.selection.add(port)
    const grid = (page: Page) => commandsOf(readHud(scene), page, actions)
    expect(grid('root')[1]).toBeNull()
    expect(grid('root')[8]?.label).toBe('Продажа')
    expect(grid('autoSale').some(slot => slot?.good)).toBe(false)
    expect(grid('buy').some(slot => slot?.good === 'lithium')).toBe(false)
    grantResearch(sim, 1, ['lithiumOre'])
    expect(grid('buy').some(slot => slot?.good === 'lithium')).toBe(true)
    expect(grid('root')[1]).toBeNull()
    grantResearch(sim, 1, ['exchange'])
    expect(grid('root')[1]).toMatchObject({ label: 'Нужна биржа', disabled: true })
  } finally { sim.destroy() }
})

test('уровни появляются по мере изучения, включая выделение зданий разных уровней', () => {
  const sim = createSim({ size: 96, generator: DEFAULT_SETTINGS.generator, rules: { techTree: true } })
  try {
    addCredits(sim, 1, 1000)
    const scene = createScene(sim, 1, DEFAULT_SETTINGS)
    const first = placeBuilding(sim.world, 'generator', 0, 0, 1)
    scene.selection.add(first)
    const upgrade = () => commandsOf(readHud(scene), 'root', actions)[7]
    expect(readHud(scene).level).toBeNull()
    expect(upgrade()).toBeNull()
    grantResearch(sim, 1, ['levels2'])
    expect(readHud(scene).level).toMatchObject({ max: 2, next: { level: 2 } })
    expect(upgrade()?.label).toBe('Уровень 2')
    sim.world.set(first, Building, { level: 2 })
    expect(upgrade()).toBeNull()
    const second = placeBuilding(sim.world, 'generator', 4, 0, 1)
    scene.selection.add(second)
    expect(readHud(scene).level?.next?.buildings).toEqual([second])
    scene.selection.delete(second)
    grantResearch(sim, 1, ['levels3'])
    expect(readHud(scene).level).toMatchObject({ max: 3, next: { level: 3 } })
    expect(upgrade()?.label).toBe('Уровень 3')
  } finally { sim.destroy() }
})

test('новый заказ появляется в своей ячейке и не меняет клавиши прежних заказов', () => {
  const sim = createSim({ size: 96, generator: DEFAULT_SETTINGS.generator, rules: { techTree: true } })
  try {
    addCredits(sim, 1, 1000)
    const scene = createScene(sim, 1, DEFAULT_SETTINGS)
    const orders = () => commandsOf(readHud(scene), 'root', actions).slice(0, 4).map(slot => slot?.unit ?? null)
    scene.selection.add(placeBuilding(sim.world, 'airfield', 0, 0, 1))
    expect(orders()).toEqual(['airTruck', 'drone', null, null])
    grantResearch(sim, 1, ['bombing'])
    expect(orders()).toEqual(['airTruck', 'drone', null, 'bomber'])
    grantResearch(sim, 1, ['gunship'])
    expect(orders()).toEqual(['airTruck', 'drone', 'gunship', 'bomber'])
  } finally { sim.destroy() }
})

test('разделы и карточки строителя не перечисляют закрытые здания, уровни и инструменты', () => {
  const sim = createSim({ size: 96, generator: DEFAULT_SETTINGS.generator, rules: { techTree: true } })
  try {
    addCredits(sim, 1, 1000)
    const scene = createScene(sim, 1, DEFAULT_SETTINGS)
    const grid = (page: Page) => commandsOf(readHud(scene), page, actions)
    placeBuilding(sim.world, 'generator', 5, 0, 1)
    scene.selection.add(spawnUnit(sim, 'builder', 1, 9, 0))
    expect(grid('root')[0]?.title).not.toContain('Космопорт')
    expect(grid('economy').find(slot => slot?.building === 'lab')?.about).not.toMatch(/уров/iu)
    grantResearch(sim, 1, ['trade', 'roads'])
    expect(grid('root')[0]?.title).toContain('Космопорт')
    const port = grid('economy').find(slot => slot?.building === 'spaceport')
    expect(port?.about).not.toContain('Биржа')
    placeBuilding(sim.world, 'spaceport', 0, 0, 1)
    expect(grid('economy').some(slot => slot?.building === 'exchange')).toBe(false)
    expect(grid('paving')[1]?.title).not.toMatch(/мост/iu)
    grantResearch(sim, 1, ['exchange', 'bridges'])
    expect(grid('economy').some(slot => slot?.building === 'exchange')).toBe(true)
    expect(grid('paving')[1]?.title).toMatch(/мост/iu)
  } finally { sim.destroy() }
})

test('подсказки месторождения и материалов показывают только известные способы получения', () => {
  const sim = createSim({ size: 96, generator: DEFAULT_SETTINGS.generator, rules: { techTree: true } })
  try {
    addCredits(sim, 1, 1000)
    const scene = createScene(sim, 1, DEFAULT_SETTINGS)
    const tech = () => readHud(scene).tech
    expect(chainOf('metal', tech())).toBe('')
    expect(sourceOf('parts', tech())).toBe('')
    grantResearch(sim, 1, ['metalOre'])
    expect(chainOf('metal', tech())).toContain('Плавильня')
    expect(sourceOf('metal', tech())).not.toContain('Космопорт')
    grantResearch(sim, 1, ['trade', 'parts'])
    expect(sourceOf('parts', tech())).toContain('компонентов')
    expect(sourceOf('metal', tech())).toContain('Космопорт')
    expect(sourceOf('lithium', tech())).toBe('')
  } finally { sim.destroy() }
})

test('станция появляется в меню после изучения плавки и постройки плавильни', () => {
  const sim = createSim({ size: 96, generator: DEFAULT_SETTINGS.generator, rules: { techTree: true } })
  try {
    addCredits(sim, 1, 1000)
    const scene = createScene(sim, 1, DEFAULT_SETTINGS)
    scene.selection.add(spawnUnit(sim, 'builder', 1, 4, 0))
    const station = () => commandsOf(readHud(scene), 'storage', actions).find(slot => slot?.building === 'requestStation')
    placeBuilding(sim.world, 'smelter', 0, 0, 1)
    expect(station()).toBeUndefined()
    grantResearch(sim, 1, ['metalOre'])
    expect(station()?.cost).toBe(250)
  } finally { sim.destroy() }
})

test('каждая технология переработки добавляет строителю свой завод и склад без предварительной стройки', () => {
  const sim = createSim({ size: 96, generator: DEFAULT_SETTINGS.generator, rules: { techTree: true } })
  try {
    addCredits(sim, 1, 1000)
    const scene = createScene(sim, 1, DEFAULT_SETTINGS)
    placeBuilding(sim.world, 'generator', 0, 0, 1)
    scene.selection.add(spawnUnit(sim, 'builder', 1, 4, 0))
    const buildings = (page: Page) => commandsOf(readHud(scene), page, actions).flatMap(slot => slot?.building ?? [])
    expect(buildings('storage')).toEqual([])
    const stores: BuildingType[] = []
    for (const [topic, plant, store] of [
      ['metalOre', 'smelter', 'metalYard'],
      ['siliconOre', 'siliconWorks', 'siliconStore'],
      ['fuelOre', 'distillery', 'fuelTank'],
      ['khariteOre', 'enricher', 'khariteVault'],
      ['lithiumOre', 'evaporator', 'lithiumStore'],
      ['uraniumOre', 'uraniumMill', 'uraniumCask'],
    ] as const) {
      grantResearch(sim, 1, [topic])
      expect(buildings('industry')).toContain(plant)
      stores.push(store)
      expect(buildings('storage')).toEqual(stores)
    }
  } finally { sim.destroy() }
})

test('разделы строительства держат свои ячейки, подсказку шага и действия активного инструмента', () => {
  const sim = createSim({ size: 96, generator: DEFAULT_SETTINGS.generator })
  const state = readHud(createScene(sim, 1, DEFAULT_SETTINGS))
  const buildings: BuildingType[] = ['generator', 'wall', 'gate']
  state.steps = [true, true, false]
  state.construction = {
    options: buildings.map(building => ({ building, cost: 5, idle: 0, power: 0, affordable: true, materials: [] })),
    placing: null,
    paving: { tool: 'gate', cost: 15, tiles: 3, short: 0 },
    tools: ['bridge', 'pipe'],
  }
  const events: unknown[] = []
  let page: Page = 'root'
  const grid = () => commandsOf(state, page, {
    ...actions,
    place: building => events.push(['place', building]),
    pave: tool => events.push(['pave', tool]),
    open: next => {
      page = next
      events.push(['open', next])
    },
  })
  const root = grid()
  expect(root).toHaveLength(12)
  expect(root.slice(0, 8).map(slot => slot?.group ?? null)).toEqual([1, null, null, null, null, 2, null, 1])
  expect(root[0]?.hint).toBe(true)
  expect(root[5]?.hint).toBe(false)
  root[5]!.run()
  const defense = grid()
  expect(defense[0]?.building).toBe('wall')
  expect(defense[1]).toMatchObject({ building: 'gate', cost: 15, active: true })
  defense[1]!.run()
  defense[11]!.run()
  expect(events).toEqual([['open', 'defense'], ['place', null], ['pave', null], ['pave', null], ['place', null], ['open', 'root']])
  sim.destroy()
})

test('при выборе строителя и MCV можно открыть все склады и оборонительные здания', () => {
  const sim = createSim({ size: 96, generator: DEFAULT_SETTINGS.generator, rules: { techTree: false } })
  const scene = createScene(sim, 1, DEFAULT_SETTINGS)
  scene.selection.add(spawnUnit(sim, 'builder', 1, 0, 0))
  scene.selection.add(spawnUnit(sim, 'mcv', 1, 3, 0))
  const state = readHud(scene)
  const chosen: unknown[] = []
  const place = (building: unknown) => chosen.push(building)
  for (const [page, kind] of [['storage', 'partsLocker'], ['defense', 'shieldGenerator']] as const) {
    const grid = commandsOf(state, page, { ...actions, place })
    grid.find(slot => slot?.building === kind)?.run()
  }
  expect(chosen).toEqual(['partsLocker', 'shieldGenerator'])
  sim.destroy()
})

test('на странице запроса кнопка металла открывает заказ даже при выбранном цехе', () => {
  const sim = createSim({ size: 96, generator: DEFAULT_SETTINGS.generator, rules: { techTree: false } })
  const scene = createScene(sim, 1, DEFAULT_SETTINGS)
  scene.selection.add(placeBuilding(sim.world, 'requestStation', 0, 0, 1))
  scene.selection.add(placeBuilding(sim.world, 'ammoPlant', 5, 0, 1))
  const picks: unknown[] = []
  const grid = commandsOf(readHud(scene), 'request', { ...actions, pick: deal => picks.push(deal) })
  grid.find(slot => slot?.good === 'metal')?.run()
  expect(picks).toEqual([{ resource: 'metal', amount: 0 }])
  sim.destroy()
})

test('логистика завода сохраняет все кнопки заказов и отмену при полной сетке', () => {
  const sim = createSim({ size: 96, generator: DEFAULT_SETTINGS.generator, rules: { techTree: false } })
  try {
    addCredits(sim, 1, 2000)
    const scene = createScene(sim, 1, DEFAULT_SETTINGS)
    const factory = placeBuilding(sim.world, 'factory', 0, 0, 1)
    scene.selection.add(factory)
    sim.send(1, { type: 'produce', producer: factory, unit: 'buggy' })
    sim.advance(sim.time.step)
    const sent: unknown[] = []
    const grid = (page: Page) => commandsOf(readHud(scene), page, {
      ...actions, send: command => sent.push(command), open: next => sent.push(next),
    })
    const root = grid('root')
    expect(root[3]?.group).toBe(3)
    root[3]?.run()
    const fleet = grid('factoryHaul')
    expect(fleet.slice(0, 3).map(slot => slot?.unit)).toEqual(['supplier', 'heavyTruck', 'airTender'])
    expect(root[8]?.unit).toBe('mcv')
    fleet[1]?.run()
    fleet[9]?.run()
    fleet[11]?.run()
    expect(sent).toEqual([
      'factoryHaul', { type: 'produce', producer: factory, unit: 'heavyTruck' },
      { type: 'cancelProduction', producer: factory }, 'root',
    ])
  } finally { sim.destroy() }
})

test('названия транспорта и кнопки заказа появляются только после открытия своих тем', () => {
  const sim = createSim({ size: 96, generator: DEFAULT_SETTINGS.generator, rules: { techTree: true } })
  try {
    addCredits(sim, 1, 2000)
    const scene = createScene(sim, 1, DEFAULT_SETTINGS)
    const grid = (page: Page) => commandsOf(readHud(scene), page, actions)
    scene.selection.add(placeBuilding(sim.world, 'factory', 0, 0, 1))
    expect(JSON.stringify(grid('root'))).not.toContain('Большой грузовик')
    expect(grid('factoryHaul').some(slot => slot?.unit === 'heavyTruck')).toBe(false)
    grantResearch(sim, 1, ['vehicles'])
    expect(grid('factoryHaul').some(slot => slot?.unit === 'heavyTruck')).toBe(true)
    scene.selection.clear()
    scene.selection.add(placeBuilding(sim.world, 'airfield', 6, 0, 1))
    grantResearch(sim, 1, ['aviation', 'parts'])
    expect(grid('root')[4]).toBeNull()
    grantResearch(sim, 1, ['airTransport'])
    expect(grid('root')[4]?.unit).toBe('airTransport')
  } finally { sim.destroy() }
})

test('новые товары появляются по одному в заказах, линиях и фильтре только после исследования', () => {
  const sim = createSim({ size: 96, generator: DEFAULT_SETTINGS.generator, rules: { techTree: true } })
  try {
    addCredits(sim, 1, 2000)
    const scene = createScene(sim, 1, DEFAULT_SETTINGS)
    const station = placeBuilding(sim.world, 'requestStation', 0, 0, 1)
    const truck = spawnUnit(sim, 'truck', 1, 5, 0)
    const pages = (expected: Good[]) => {
      for (const [entity, page, more] of [[station, 'request', 'requestMore'], [station, 'lineGoods', 'lineMore'], [truck, 'filter', 'filterMore']] as const) {
        scene.selection.clear()
        scene.selection.add(entity)
        const state = readHud(scene)
        let opened: Page | undefined
        const grid = commandsOf(state, page, { ...actions, open: next => { opened = next } })
        grid[10]?.run()
        if (!expected.length) {
          expect(opened).not.toBe(more)
          continue
        }
        expect(opened).toBe(more)
        const goods = commandsOf(state, more, actions).slice(0, 2).flatMap(slot => slot?.good ? [slot.good] : [])
        expect(goods).toEqual(expected)
      }
    }
    pages([])
    grantResearch(sim, 1, ['batteries'])
    pages(['batteries'])
    grantResearch(sim, 1, ['kerosene'])
    pages(['batteries', 'kerosene'])
  } finally { sim.destroy() }
})

test('авиамастерская показывает только изученные отсеки, приказ пополнения выбирает борта с доступным запасом', () => {
  const sim = createSim({ size: 96, generator: DEFAULT_SETTINGS.generator, rules: { techTree: true } })
  try {
    addCredits(sim, 1, 2000)
    const scene = createScene(sim, 1, DEFAULT_SETTINGS)
    const sent: unknown[] = []
    const grid = (page: Page) => commandsOf(readHud(scene), page, { ...actions, send: command => sent.push(command) })
    grantResearch(sim, 1, ['vehicles'])
    scene.selection.add(placeBuilding(sim.world, 'factory', 0, 0, 1))
    expect(JSON.stringify(grid('root'))).not.toContain('Авиамастерская')
    expect(grid('factoryHaul').some(slot => slot?.unit === 'airTender')).toBe(false)
    grantResearch(sim, 1, ['batteries', 'aviation'])
    expect(grid('factoryHaul')[2]?.unit).toBe('airTender')
    const tender = spawnUnit(sim, 'airTender', 1, 6, 0)
    scene.selection.clear()
    scene.selection.add(tender)
    const bays = () => readHud(scene).tender?.bays.map(bay => bay.resource)
    expect(bays()).toEqual(['batteries'])
    grantResearch(sim, 1, ['kerosene'])
    expect(bays()).toEqual(['batteries', 'kerosene'])
    scene.selection.clear()
    const drone = spawnUnit(sim, 'drone', 1, 10, 0)
    sim.world.get(drone, Flight)!.seconds = 28
    scene.selection.add(drone)
    scene.selection.add(spawnUnit(sim, 'drone', 1, 11, 0))
    const refill = () => grid('root').find(slot => slot?.label === 'Пополнить')
    expect(refill()?.disabled).toBe(true)
    put(sim.world.get(tender, Inventory)!, 'batteries', 1)
    expect(refill()?.disabled).toBe(false)
    refill()?.run()
    expect(sent).toEqual([{ type: 'recall', units: [drone] }])
  } finally { sim.destroy() }
})
