import { createSim } from '@kharos/sim'
import { type BuildingType, placeBuilding } from '@kharos/sim/base'
import { spawnUnit } from '@kharos/sim/units'
import type { Actions } from '@kharos/web/ui/commands/grid'
import { DEFAULT_SETTINGS } from '@kharos/web/settings'
import { expect, test } from 'bun:test'
import { createScene } from '@kharos/web/game/scene'
import { readHud } from '@kharos/web/game/hud/read'
import { commandsOf, type Page } from '@kharos/web/ui/commands/pages'

const none = () => {}
const actions: Actions = {
  send: none, route: none, serve: none, carry: none, patrol: none, aim: none, deploy: none, pick: none,
  draft: none, tech: none, place: none, pave: none, open: none,
}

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
