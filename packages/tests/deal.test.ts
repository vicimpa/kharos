import { expect, test } from 'bun:test'
import { createScene } from '@kharos/client/game/game'
import { readHud, type HudState } from '@kharos/client/game/hud'
import { DEFAULT_SETTINGS } from '@kharos/shared/settings'
import { Inventory, WARES, canSell, createSim, offerAlliance, sendFerry, type Command } from '@kharos/sim-ts'
import { placeBuilding } from '@kharos/sim-ts/buildings'
import { addCredits } from '@kharos/sim-ts/economy'
import { sell } from '@kharos/sim-ts/trade'
import { spawnUnit } from '@kharos/sim-ts/units'
import { commandsOf, dealOf, type Deal, type Page } from '@kharos/client/ui/commands'

test('сделка космопорта: ресурс, потом количество шагами в пределах запаса, кредитов и трюма', () => {
  const trade: HudState['trade'] = {
    port: 7,
    order: null,
    transfer: null,
    offers: [{ resource: 'metal', available: 130, here: 130, price: 10 }],
    purchases: [{ resource: 'metal', price: 30, room: 200, research: null }, { resource: 'fuel', price: 36, room: 0, research: null }],
  }
  const state = { trade, credits: 1000, units: [], building: 'spaceport' } as unknown as HudState
  let deal = null as Deal | null
  const sent: Command[] = []
  const nothing = () => {}
  const actions = { send: (command: Command) => void sent.push(command), place: nothing, pave: nothing, route: nothing, serve: nothing, patrol: nothing, aim: nothing, carry: nothing, deploy: nothing, draft: nothing, tech: nothing, open: nothing, pick: (next: Deal | null) => void (deal = next) }
  const grid = (page: 'sell' | 'buy') => commandsOf(state, page, actions, deal)
  const press = (page: 'sell' | 'buy', label: string) => grid(page).find((slot) => slot?.label === label)!.run()

  // Продажа: начинается с полусотни, «+100» упирается в запас, отправка шлёт набранное и закрывает сделку.
  press('sell', 'Металл ×130')
  expect(deal).toEqual({ resource: 'metal', amount: 50 })
  press('sell', '+100')
  expect(deal!.amount).toBe(130)
  press('sell', '−10')
  expect(grid('sell')[8]).toMatchObject({ label: 'Продажа ×120', cost: 1200, gain: true })
  grid('sell')[8]!.run()
  expect(sent).toEqual([{ type: 'sell', port: 7, resource: 'metal', amount: 120 }])
  expect(deal).toBeNull()

  // Закупка: не больше, чем хватает кредитов; ресурс, которому нет места в трюме, не выбрать.
  expect(grid('buy')[1]).toMatchObject({ label: 'Топливо', disabled: true })
  press('buy', 'Металл')
  expect(deal).toEqual({ resource: 'metal', amount: 33 })
  expect(grid('buy')[0]).toMatchObject({ label: '+10', disabled: true })
  expect(grid('buy')[8]).toMatchObject({ label: 'Закупка ×33', cost: 990 })
})

function portScene() {
  const sim = createSim({ size: 128, generator: DEFAULT_SETTINGS.generator, rules: { techTree: false } })
  const scene = createScene(sim, 1, DEFAULT_SETTINGS)
  const port = placeBuilding(sim.world, 'spaceport', 0, 0, 1)
  const yard = placeBuilding(sim.world, 'metalYard', 6, 0, 1)
  sim.world.set(yard, Inventory, { items: { metal: 15 } })
  scene.selection.add(port)
  let page: Page = 'root'
  let deal: Deal | null = null
  const sent: Command[] = []
  const nothing = () => {}
  const actions = {
    send: (command: Command) => void sent.push(command), open: (next: Page) => { page = next }, pick: (next: Deal | null) => { deal = next },
    place: nothing, pave: nothing, route: nothing, serve: nothing, patrol: nothing, aim: nothing, carry: nothing, deploy: nothing, draft: nothing, tech: nothing,
  }
  const grid = () => commandsOf(readHud(scene), page, actions, deal)
  return { sim, scene, port, grid, sent, actions }
}

test('отправленный подарок закрывает покупку и продажу, в том числе ранее набранное количество', () => {
  const { sim, scene, port, grid, actions, sent } = portScene()
  placeBuilding(sim.world, 'command', 28, 0, 2)
  addCredits(sim, 1, 1000)
  addCredits(sim, 2, 0)
  offerAlliance(sim, 1, 2)
  offerAlliance(sim, 2, 1)
  grid()[9]!.run()
  grid().find(slot => slot?.good === 'metal')!.run()
  expect(grid()[8]?.disabled).toBe(false)
  expect(sendFerry(sim, 1, port, 2, 10, {})).toBe(true)
  expect(canSell(sim, 1, port)).toBe(false)
  const hud = readHud(scene)
  expect(dealOf(hud.trade!, hud.credits, true, { resource: 'metal', amount: 3 })).toBeNull()
  expect(grid()[8]).toBeNull()
  grid()[11]!.run()
  expect(grid()[8]?.disabled).toBe(true)
  expect(grid()[9]?.disabled).toBe(true)
  actions.open('sell')
  expect(grid()[8]).toBeNull()
  expect(sent).toEqual([])
  sim.destroy()
})

test('заявка порта даёт отмену на странице продажи, фильтр грузовика и список станции сохраняют свои клавиши', () => {
  const { sim, scene, port, grid, sent, actions } = portScene()
  expect(sell(sim, 1, port, 'metal', 5)).toBe(true)
  const truck = spawnUnit(sim, 'truck', 1, 6, 6)
  scene.selection.add(truck)
  grid()[4]!.run()
  const ware = WARES[9]
  expect(grid()[9]?.good).toBe(ware)
  grid()[9]!.run()
  expect(sent.pop()).toEqual({ type: 'filter', units: [truck], goods: [ware] })
  scene.selection.delete(truck)
  scene.selection.add(placeBuilding(sim.world, 'requestStation', 10, 0, 1))
  actions.open('root')
  actions.open('request')
  expect(grid()[9]?.good).toBe(ware)
  grid()[11]!.run()
  grid()[8]!.run()
  grid()[9]!.run()
  expect(sent.pop()).toEqual({ type: 'closeSale', port })
  sim.destroy()
})
