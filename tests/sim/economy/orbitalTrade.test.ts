import { expect, test } from 'bun:test'
import { decodeSave, encodeSave } from '@kharos/session/save'
import { createSim } from '@kharos/sim'
import { applyLevel, placeBuilding } from '@kharos/sim/base'
import { Building, Drop, Inventory, Off, Trade, Transfer } from '@kharos/sim/components'
import { addCredits, amountOf, buy, creditsOf, ferry, put, sendFerry, trade } from '@kharos/sim/economy'
import { offerAlliance } from '@kharos/sim/players'
import { blankWorld } from '../../fixtures/world'

test('после закупки весь оплаченный груз помещается на склад или ложится у космопорта', () => {
  const sim = blankWorld()
  const port = placeBuilding(sim.world, 'spaceport', 0, 0, 1)
  addCredits(sim, 1, 2000)
  expect(buy(sim, 1, port, 'metal', 10)).toBe(true)
  const hold = sim.world.get(port, Inventory)!
  hold.items.silicon = hold.capacity - 4
  sim.world.get(port, Trade)!.left = 1
  trade(sim)
  trade(sim)
  expect(hold.items.metal).toBe(4)
  expect(Array.from(sim.world.query(Drop, Inventory), ([, , inventory]) => inventory.items.metal)).toEqual([6])
  expect(sim.world.has(port, Trade)).toBe(false)
})

test('две орбитальные покупки переживают KHRS в полёте и разгружают оплаченный металл по одному разу', async () => {
  const sim = blankWorld()
  const ports = [placeBuilding(sim.world, 'spaceport', 0, 0, 1), placeBuilding(sim.world, 'spaceport', 8, 0, 1)]
  addCredits(sim, 1, 2000)
  for (const port of ports) sim.send(1, { type: 'buy', port, resource: 'metal', amount: 10 })
  sim.advance(sim.time.step)
  for (const [i, port] of ports.entries()) {
    expect(sim.world.get(port, Trade)?.wanted).toBe(10)
    const hold = sim.world.get(port, Inventory)!
    put(hold, 'silicon', hold.capacity - i * 2.5)
  }
  for (let i = 0; i < 30; i++) sim.advance(sim.time.step)
  const copy = createSim((await decodeSave(await encodeSave(sim.save()))).save)
  const remaining = copy.world.get(ports[0], Trade)!.left
  expect(remaining).toBeGreaterThan(0)
  for (const session of [sim, copy]) {
    for (let i = 0; i < remaining + 3; i++) session.advance(session.time.step)
    expect(ports.every(port => !session.world.has(port, Trade))).toBe(true)
    const delivered = ports.map(port => amountOf(session.world.get(port, Inventory)!, 'metal'))
    const spilled = Array.from(session.world.query(Drop, Inventory), ([, , stock]) => amountOf(stock, 'metal')).sort((a, b) => a - b)
    expect(delivered).toEqual([0, 2.5])
    expect(spilled).toEqual([7.5, 10])
    expect([...delivered, ...spilled].reduce((sum, amount) => sum + amount)).toBe(20)
    session.destroy()
  }
})

test('рейс с подарком сохраняет дробный остаток и выключенный порт отклоняет отправку', () => {
  const sim = blankWorld()
  const port = placeBuilding(sim.world, 'spaceport', 0, 0, 1)
  const yard = placeBuilding(sim.world, 'metalYard', 5, 0, 1)
  placeBuilding(sim.world, 'command', 30, 0, 2)
  addCredits(sim, 1, 100)
  addCredits(sim, 2, 0)
  offerAlliance(sim, 1, 2)
  offerAlliance(sim, 2, 1)
  sim.world.add(port, Off)
  expect(sendFerry(sim, 1, port, 2, 1, {})).toBe(false)
  expect(creditsOf(sim, 1)).toBe(100)
  sim.world.remove(port, Off)
  const stock = sim.world.get(yard, Inventory)!
  stock.items.metal = 0.6
  expect(sendFerry(sim, 1, port, 2, 0, { metal: 1 })).toBe(true)
  expect(stock.items.metal).toBe(0)
  const outbound = sim.world.get(port, Transfer)!
  expect(outbound.goods.metal).toBeCloseTo(0.6)
  outbound.left = 1
  ferry(sim)
  ferry(sim)
  const deposits = Array.from(sim.world.query(Drop, Inventory), ([, , stock]) => stock)
  expect(deposits).toHaveLength(1)
  expect(deposits[0].items.metal).toBeCloseTo(0.6)
})

test('загрузка возвращает вместимость улучшенного склада и космопорта вместе с содержимым', () => {
  const sim = blankWorld()
  const ids = (['metalYard', 'spaceport'] as const).map((type, i) => {
    const entity = placeBuilding(sim.world, type, i * 6, 0, 1)
    sim.world.get(entity, Building)!.level = 2
    applyLevel(sim.world, entity)
    const inventory = sim.world.get(entity, Inventory)!
    inventory.items.metal = inventory.capacity - 10
    return entity
  })
  const resumed = createSim(sim.save())
  for (const entity of ids) {
    const original = sim.world.get(entity, Inventory)!
    expect(resumed.world.get(entity, Inventory)).toMatchObject({ capacity: original.capacity, items: original.items })
  }
})
