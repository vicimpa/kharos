import { expect, test } from 'bun:test'
import { createScene } from '@kharos/client/game/game'
import { readHud } from '@kharos/client/game/hud'
import { commandsOf, type Page } from '@kharos/client/ui/commands'
import { DEFAULT_SETTINGS } from '@kharos/shared/settings'
import { createSim, type BuildingType } from '@kharos/sim-ts'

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
  const none = () => {}
  let page: Page = 'root'
  const grid = () => commandsOf(state, page, {
    send: none, route: none, serve: none, carry: none, patrol: none, aim: none, deploy: none, pick: none, draft: none, tech: none,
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
