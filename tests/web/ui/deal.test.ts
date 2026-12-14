import { DEFAULT_SETTINGS } from '@kharos/web/settings'
import { expect, test } from 'bun:test'
import { testHost, join } from '../../fixtures/match'
import { createScene, type Scene } from '@kharos/web/game/scene'
import { readHud, type HudState } from '@kharos/web/game/hud/read'
import { createSim } from '@kharos/sim'
import { placeBuilding } from '@kharos/sim/base'
import { Building, Inventory } from '@kharos/sim/components'
import { WARES, addCredits, canSell, sell, sendFerry } from '@kharos/sim/economy'
import type { Command } from '@kharos/sim/orders'
import { offerAlliance } from '@kharos/sim/players'
import { spawnUnit } from '@kharos/sim/units'
import { commandsOf, dealOf, type Deal, type Page } from '@kharos/web/ui/commands/pages'

test('сделка космопорта: ресурс, потом количество шагами в пределах запаса, кредитов и трюма', () => {
  const trade: HudState['trade'] = {
    port: 7,
    flightSeconds: 20,
    autoSale: { lack: 'missingExchange', rule: null },
    order: null,
    transfer: null,
    offers: [{ resource: 'metal', available: 130, here: 130, price: 10 }],
    purchases: [{ resource: 'metal', price: 30, room: 200 }, { resource: 'fuel', price: 36, room: 0 }],
  }
  const state = { trade, credits: 1000, units: [], building: 'spaceport' } as unknown as HudState
  let deal = null as Deal | null
  const sent: Command[] = []
  const nothing = () => {}
  const actions = { send: (command: Command) => void sent.push(command), place: nothing, pave: nothing, route: nothing, serve: nothing, freight: nothing, patrol: nothing, aim: nothing, carry: nothing, deploy: nothing, draft: nothing, tech: nothing, open: nothing, pick: (next: Deal | null) => void (deal = next) }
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
  return { sim, scene, port, ...portControls(scene) }
}

function portControls(scene: Scene) {
  let page: Page = 'root'
  let deal: Deal | null = null
  const sent: Command[] = []
  const nothing = () => {}
  const actions = {
    send: (command: Command) => void sent.push(command), open: (next: Page) => { page = next; deal = null }, pick: (next: Deal | null) => { deal = next },
    place: nothing, pave: nothing, route: nothing, serve: nothing, freight: nothing, patrol: nothing, aim: nothing, carry: nothing, deploy: nothing, draft: nothing, tech: nothing,
  }
  const grid = () => commandsOf(readHud(scene), page, actions, deal)
  return { grid, sent, actions }
}

test('подсказки космопорта показывают срок рейса текущего уровня без обещания посадки при закупке', () => {
  const { sim, port, grid, actions } = portScene()
  try {
    addCredits(sim, 1, 2000)
    for (const [level, seconds] of [[1, 20], [2, 13.35], [3, 10]]) {
      sim.world.get(port, Building)!.level = level
      actions.open('root')
      expect(grid().find(slot => slot?.label === 'Продажа')?.title).toContain(`${seconds} с`)
      actions.open('buy')
      expect(grid().find(slot => slot?.good === 'metal')?.title).toContain(`доставка через ${seconds} с`)
    }
  } finally { sim.destroy() }
})

test('порог автопродажи задаётся заранее, ноль и отключение — разные приказы', () => {
  const { sim, scene, port, grid, sent } = portScene()
  try {
    expect(grid()[1]).toMatchObject({ label: 'Нужна биржа', disabled: true })
    expect(grid()[8]?.disabled).toBeFalsy()
    const exchange = placeBuilding(sim.world, 'exchange', 0, 4, 1)
    expect(grid()[1]).toMatchObject({ label: 'Биржа без энергии', disabled: true })
    placeBuilding(sim.world, 'generator', -3, 0, 1)
    expect(grid()[1]?.disabled).toBe(false)
    grid()[1]!.run()
    grid().find(slot => slot?.good === 'metal')!.run()
    grid()[1]!.run()
    grid()[8]!.run()
    const rule = { type: 'autoSale', port, resource: 'metal', keep: 100 } as const
    expect(sent.pop()).toEqual(rule)
    sim.send(1, rule)
    sim.advance(sim.time.step)
    expect(readHud(scene).trade?.autoSale?.rule).toMatchObject({ resource: 'metal', keep: 100 })
    expect(grid()[1]?.active).toBe(true)
    grid()[1]!.run()
    grid().find(slot => slot?.good === 'metal')!.run()
    expect(grid()[8]?.label).toBe('Оставлять 100')
    grid()[3]!.run()
    grid()[8]!.run()
    expect(sent.pop()).toEqual({ ...rule, keep: 0 })
    grid()[1]!.run()
    grid().find(slot => slot?.good === 'metal')!.run()
    sim.send(1, { type: 'work', building: exchange, on: false })
    sim.advance(sim.time.step)
    expect(grid()[8]).toBeNull()
    expect(grid().find(slot => slot?.good === 'metal')?.disabled).toBe(true)
    grid()[9]!.run()
    expect(sent.pop()).toEqual({ type: 'stopAutoSale', port })
  } finally { sim.destroy() }
})

test('карточка биржи считает только свои порты в общей энергосети', () => {
  const { sim, scene, port } = portScene()
  try {
    placeBuilding(sim.world, 'generator', -3, 0, 1)
    placeBuilding(sim.world, 'generator', -3, 4, 1)
    const exchange = placeBuilding(sim.world, 'exchange', 0, 4, 1)
    placeBuilding(sim.world, 'spaceport', 4, 4, 1)
    placeBuilding(sim.world, 'spaceport', 32, 0, 1)
    placeBuilding(sim.world, 'spaceport', 0, -4, 2)
    scene.selection.clear()
    scene.selection.add(exchange)
    expect(readHud(scene).exchange).toEqual({ ports: 2, configured: 0 })
    sim.send(1, { type: 'autoSale', port, resource: 'metal', keep: 50 })
    sim.advance(sim.time.step)
    expect(readHud(scene).exchange).toEqual({ ports: 2, configured: 1 })
  } finally { sim.destroy() }
})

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
  expect(dealOf(hud.trade!, hud.credits, 'buy', { resource: 'metal', amount: 3 })).toBeNull()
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

test('продажа в меню и приказе ограничена свободным местом в трюме', () => {
  const { sim, scene, port } = portScene()
  const hold = sim.world.get(port, Inventory)!
  hold.items.silicon = hold.capacity - 2
  expect(readHud(scene).trade!.offers.find(offer => offer.resource === 'metal')?.available).toBe(2)
  expect(sell(sim, 1, port, 'metal', 15)).toBe(true)
  expect(readHud(scene).trade!.order?.wanted).toBe(2)
})

test('выключенный космопорт не предлагает отправить подарок союзнику', () => {
  const sim = createSim({ size: 256, generator: DEFAULT_SETTINGS.generator, rules: { techTree: false } })
  const host = testHost(sim)
  const first = join(host)
  join(host, undefined, 'Петя')
  offerAlliance(sim, 1, 2)
  offerAlliance(sim, 2, 1)
  const port = placeBuilding(sim.world, 'spaceport', 0, 0, 1)
  const scene = createScene(first.sim, first.player, DEFAULT_SETTINGS)
  scene.selection.add(port)
  const { grid } = portControls(scene)
  const tick = () => {
    host.advance(sim.time.step)
    first.sim.advance(sim.time.step)
  }
  tick()
  expect(grid()[0]?.disabled).toBe(false)
  first.sim.send({ type: 'work', building: port, on: false })
  tick()
  expect(grid()[0]?.disabled).toBe(true)
})
