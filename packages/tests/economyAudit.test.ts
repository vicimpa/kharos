import { expect, test } from 'bun:test'
import type { Entity } from '@kharos/ecs'
import { decodeSave, encodeSave } from '@kharos/protocol/save'
import { DEFAULT_SETTINGS } from '@kharos/shared/settings'
import { Terrain, batchLand, setTile } from '@kharos/shared/terrain'
import { Batch, Building, Drop, Fetch, Health, Inventory, Player, Site, Upgrade, amountOf, createSim, siteAt, type Good, type Sim } from '@kharos/sim-ts'
import { placeBuilding } from '@kharos/sim-ts/buildings'
import { siteTicks } from '@kharos/sim-ts/construction'
import { addCredits } from '@kharos/sim-ts/economy'
import { put, roomFor } from '@kharos/sim-ts/inventory'
import { incomingTo, requestsOf } from '@kharos/sim-ts/logistics'
import { spawnUnit } from '@kharos/sim-ts/units'

function field() {
  const sim = createSim({ generator: { ...DEFAULT_SETTINGS.generator, blank: true }, size: 64, rules: { techTree: false } })
  batchLand(sim.land, () => {
    for (let y = -15; y <= 15; y++) for (let x = -15; x <= 15; x++)
      setTile(sim.land, x, y, { terrain: Terrain.Rock, tier: 1, biome: 0, cliff: false })
  })
  addCredits(sim, 1, 10000)
  return sim
}
function base() {
  const sim = field()
  const core = placeBuilding(sim.world, 'command', 0, 0, 1)
  const builder = spawnUnit(sim, 'builder', 1, 4, 4)
  return { sim, core, builder }
}
function until(sim: Sim, done: () => boolean, ticks = 2400) {
  for (let i = 0; i < ticks && !done(); i++) sim.advance(sim.time.step)
  expect(done()).toBe(true)
}
const reload = async (sim: Sim) => createSim((await decodeSave(await encodeSave(sim.save()))).save)
const held = (sim: Sim, entity: Entity, resource: Good) => amountOf(sim.world.get(entity, Inventory)!, resource)
function dropped(sim: Sim, resource: Good) {
  let total = 0
  for (const [, , inventory] of sim.world.query(Drop, Inventory)) total += amountOf(inventory, resource)
  return total
}
function balance(sim: Sim) {
  for (const [, player] of sim.world.query(Player)) if (player.id === 1) return player.credits + player.earned
  throw new Error('В мире нет игрока 1')
}
function orderPort(sim: Sim, builder: Entity) {
  sim.send(1, { type: 'build', building: 'spaceport', x: 6, y: 1, builders: [builder] })
  sim.advance(sim.time.step)
  const port = siteAt(sim, 6, 1)!
  expect(sim.world.has(port, Site)).toBe(true)
  return port
}

test('стройка получает последние 0,25 металла от отдельного склада после загрузки', async () => {
  const { sim, builder } = base()
  const yard = placeBuilding(sim.world, 'metalYard', 7, 9, 1)
  const last = placeBuilding(sim.world, 'metalYard', -9, 7, 1)
  put(sim.world.get(yard, Inventory)!, 'metal', 19.75)
  put(sim.world.get(last, Inventory)!, 'metal', 0.25)
  const port = orderPort(sim, builder)
  until(sim, () => held(sim, port, 'metal') >= 19.75 - 1e-6)
  const copy = await reload(sim)
  for (const game of [sim, copy]) {
    until(game, () => !game.world.has(port, Site))
    expect(game.world.has(port, Building)).toBe(true)
    expect(held(game, last, 'metal')).toBeCloseTo(0, 6)
    expect(held(game, builder, 'metal')).toBeCloseTo(0, 6)
  }
})

test('отмена площадки во время второго рейса освобождает заявку и прекращает погрузку', async () => {
  const { sim, builder } = base()
  const yard = placeBuilding(sim.world, 'metalYard', 7, 9, 1)
  put(sim.world.get(yard, Inventory)!, 'metal', 20)
  const port = orderPort(sim, builder)
  until(sim, () => held(sim, port, 'metal') >= 10 - 1e-6 && sim.world.get(builder, Fetch)?.full === false)
  const copy = await reload(sim)
  for (const game of [sim, copy]) {
    game.send(1, { type: 'cancelBuild', site: port })
    game.advance(game.time.step)
    expect(incomingTo(game, port, 'metal')).toBe(0)
    expect(game.world.has(builder, Fetch)).toBe(false)
    until(game, () => !game.world.alive(port))
    expect(held(game, yard, 'metal') + held(game, builder, 'metal') + dropped(game, 'metal')).toBeCloseTo(20, 6)
  }
})

test('строитель после смены стройки сдаёт прежний груз и доставляет нужный материал', async () => {
  const { sim, builder } = base()
  const metal = placeBuilding(sim.world, 'metalYard', 7, 9, 1)
  const blocks = placeBuilding(sim.world, 'blockYard', -6, 7, 1)
  put(sim.world.get(metal, Inventory)!, 'metal', 20)
  put(sim.world.get(blocks, Inventory)!, 'blocks', 10)
  const port = orderPort(sim, builder)
  until(sim, () => sim.world.get(builder, Fetch)?.full === true)
  expect(held(sim, builder, 'metal')).toBeCloseTo(10)
  sim.send(1, { type: 'cancelBuild', site: port })
  sim.send(1, { type: 'build', building: 'factory', x: -6, y: 1, builders: [builder] })
  sim.advance(sim.time.step)
  const factory = siteAt(sim, -6, 1)!
  expect(sim.world.has(factory, Site)).toBe(true)
  const copy = await reload(sim)
  for (const game of [sim, copy]) {
    until(game, () => !game.world.has(factory, Site))
    expect(game.world.has(factory, Building)).toBe(true)
    expect(held(game, blocks, 'blocks')).toBeCloseTo(0, 6)
    expect(held(game, metal, 'metal')).toBeCloseTo(20, 6)
  }
})

test('целая труба сохраняет излишек прибывшей пачки при заполнении обоих складов', async () => {
  const sim = field()
  const yard = placeBuilding(sim.world, 'metalYard', -10, 0, 1)
  const station = placeBuilding(sim.world, 'requestStation', 6, 0, 1)
  for (let x = -10; x <= 6; x++) placeBuilding(sim.world, 'pipe', x, -1, 1)
  put(sim.world.get(yard, Inventory)!, 'metal', 5)
  sim.send(1, { type: 'want', buildings: [station], resource: 'metal', amount: 5 })
  sim.advance(sim.time.step)
  const [batch] = Array.from(sim.world.query(Batch), ([, item]) => ({ ...item }))
  expect(batch).toMatchObject({ to: station, from: yard, amount: 5 })
  // Пока груз в пути, другие поставки занимают всё, кроме двух мест у получателя.
  for (const [entity, free] of [[yard, 0], [station, 2]] as const) {
    const inventory = sim.world.get(entity, Inventory)!
    put(inventory, 'metal', roomFor(inventory, 'metal') - free)
  }
  const starting = held(sim, station, 'metal')
  const copy = await reload(sim)
  for (const game of [sim, copy]) {
    until(game, () => game.time.tick === batch.arrive + 1)
    expect(held(game, station, 'metal')).toBeCloseTo(starting + 2, 6)
    expect(dropped(game, 'metal')).toBeCloseTo(3, 6)
    const after = await reload(game)
    after.advance(after.time.step)
    expect(dropped(after, 'metal')).toBeCloseTo(3, 6)
  }
})

test('разбор повреждённого недостроя возвращает стоимость сохранившейся доли', async () => {
  const { sim, core, builder } = base()
  sim.send(1, { type: 'build', building: 'generator', x: 6, y: 1, builders: [builder] })
  sim.advance(sim.time.step)
  const site = siteAt(sim, 6, 1)!
  const ticks = siteTicks('generator', sim.time.step)
  until(sim, () => sim.world.get(site, Site)!.progress >= ticks / 2)
  sim.world.destroy(core)
  const health = sim.world.get(site, Health)!
  health.value = health.max * 0.125
  const starting = balance(sim)
  const copy = await reload(sim)
  for (const game of [sim, copy]) {
    game.send(1, { type: 'cancelBuild', site })
    until(game, () => !game.world.alive(site))
    expect(balance(game) - starting).toBeCloseTo(300 * 0.125, 6)
  }
})

test('двойная отмена улучшения после загрузки возвращает уплаченное по прежней шкале и сбрасывает остаток', async () => {
  const { sim, core, builder } = base()
  const plant = placeBuilding(sim.world, 'generator', 4, 0, 1)
  const yard = placeBuilding(sim.world, 'blockYard', 7, 0, 1)
  for (let x = 0; x <= 7; x++) placeBuilding(sim.world, 'pipe', x, -1, 1)
  sim.rules.upgradeScale = 2
  put(sim.world.get(yard, Inventory)!, 'blocks', 20)
  const starting = balance(sim)
  sim.send(1, { type: 'upgrade', building: plant, builders: [builder] })
  until(sim, () => (sim.world.get(plant, Upgrade)?.progress ?? 0) > 0)
  expect(sim.world.get(plant, Upgrade)?.scale).toBe(2)
  const store = sim.world.get(yard, Inventory)!
  put(store, 'blocks', roomFor(store, 'blocks') - 7)
  const before = held(sim, yard, 'blocks')
  sim.rules.upgradeScale = 1
  sim.world.destroy(core)
  const paid = balance(sim)
  expect(starting - paid).toBeGreaterThan(290)
  const copy = await reload(sim)
  for (const game of [sim, copy]) {
    game.send(1, { type: 'cancelUpgrade', building: plant })
    game.send(1, { type: 'demolish', building: plant, builders: [builder] })
    game.send(1, { type: 'cancelUpgrade', building: plant })
    game.advance(game.time.step)
    expect(game.world.has(plant, Upgrade)).toBe(false)
    expect(balance(game) - paid).toBeCloseTo(300, 6)
    expect(held(game, yard, 'blocks') - before).toBeCloseTo(7, 6)
    expect(dropped(game, 'blocks')).toBeCloseTo(13, 6)
  }
})

for (const mode of ['pipe', 'truck'] as const) {
  test(`последние 0,25 металла доходят до площадки без строителя через ${mode}`, async () => {
    const { sim, builder } = base()
    sim.world.destroy(builder)
    const yard = placeBuilding(sim.world, 'metalYard', -6, -3, 1)
    if (mode === 'pipe') for (let x = -6; x <= 6; x++) placeBuilding(sim.world, 'pipe', x, -4, 1)
    else spawnUnit(sim, 'truck', 1, -3, 5)
    sim.send(1, { type: 'build', building: 'spaceport', x: 6, y: -3, builders: [] })
    sim.advance(sim.time.step)
    const site = siteAt(sim, 6, -3)!
    put(sim.world.get(site, Inventory)!, 'metal', 19.75)
    put(sim.world.get(yard, Inventory)!, 'metal', 0.25)
    const copy = await reload(sim)
    for (const game of [sim, copy]) {
      until(game, () => held(game, site, 'metal') >= 20 - 1e-6)
      expect(held(game, yard, 'metal')).toBeCloseTo(0, 6)
    }
  })
}

test('замена повреждённого недостроенного колодца возвращает точную цену уцелевшего участка', async () => {
  const { sim, core, builder } = base()
  sim.send(1, { type: 'wells', tiles: [6, 1], builders: [builder] })
  sim.advance(sim.time.step)
  const well = siteAt(sim, 6, 1)!
  until(sim, () => sim.world.get(well, Site)!.progress >= siteTicks('well', sim.time.step) * 0.5)
  sim.world.destroy(core)
  sim.world.destroy(builder)
  const health = sim.world.get(well, Health)!
  health.value = health.max * 0.1575
  const starting = balance(sim)
  const copy = await reload(sim)
  for (const game of [sim, copy]) {
    game.send(1, { type: 'pipes', tiles: [6, 1], builders: [] })
    game.advance(game.time.step)
    expect(game.world.alive(well)).toBe(false)
    expect(game.world.get(siteAt(game, 6, 1)!, Site)?.type).toBe('pipe')
    expect(balance(game) - starting).toBeCloseTo(6.3, 6)
  }
})

test('новый урон во время разбора уничтожает часть оставшегося возврата', async () => {
  const { sim, core, builder } = base()
  sim.send(1, { type: 'build', building: 'generator', x: 6, y: 1, builders: [builder] })
  sim.advance(sim.time.step)
  const site = siteAt(sim, 6, 1)!
  const total = siteTicks('generator', sim.time.step)
  until(sim, () => sim.world.get(site, Site)!.progress >= total / 2)
  sim.world.destroy(core)
  sim.send(1, { type: 'cancelBuild', site })
  until(sim, () => sim.world.get(site, Site)!.progress <= total / 4)
  const standing = sim.world.get(site, Site)!.progress / total
  const health = sim.world.get(site, Health)!
  health.value -= 0.1 * health.max
  const before = balance(sim)
  const copy = await reload(sim)
  for (const game of [sim, copy]) {
    until(game, () => !game.world.alive(site))
    expect(balance(game) - before).toBeCloseTo((standing - 0.1) * 300, 6)
  }
})

test('строитель без подходящего склада освобождает кузов для приказанной стройки и сохраняет старый груз', async () => {
  const { sim, builder } = base()
  const plant = placeBuilding(sim.world, 'smelter', 7, 9, 1)
  const blocks = placeBuilding(sim.world, 'blockYard', -6, 7, 1)
  put(sim.world.get(plant, Inventory)!, 'metal', 10)
  put(sim.world.get(blocks, Inventory)!, 'blocks', 10)
  const port = orderPort(sim, builder)
  until(sim, () => sim.world.get(builder, Fetch)?.full === true)
  sim.send(1, { type: 'cancelBuild', site: port })
  sim.send(1, { type: 'build', building: 'factory', x: -6, y: 1, builders: [builder] })
  sim.advance(sim.time.step)
  const factory = siteAt(sim, -6, 1)!
  expect(sim.world.has(factory, Site)).toBe(true)
  const copy = await reload(sim)
  for (const game of [sim, copy]) {
    until(game, () => !game.world.has(factory, Site))
    expect(game.world.has(factory, Building)).toBe(true)
    expect(dropped(game, 'metal')).toBeCloseTo(10, 6)
    expect(held(game, blocks, 'blocks')).toBeCloseTo(0, 6)
  }
})

test('разгрузка последнего рейса лучом не создаёт вторую заявку на уже привезённые доли', async () => {
  const { sim, builder } = base()
  const yard = placeBuilding(sim.world, 'metalYard', 7, 9, 1)
  put(sim.world.get(yard, Inventory)!, 'metal', 50)
  const port = orderPort(sim, builder)
  until(sim, () => held(sim, port, 'metal') > 10.1 && held(sim, port, 'metal') < 19.9)
  const copy = await reload(sim)
  for (const game of [sim, copy]) {
    expect(held(game, port, 'metal') + incomingTo(game, port, 'metal')).toBeCloseTo(20, 6)
    expect(requestsOf(game, 1).some((request) => request.to === port)).toBe(false)
  }
})
