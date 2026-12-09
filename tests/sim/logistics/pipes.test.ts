import { expect, test } from 'bun:test'
import type { Entity } from '@kharos/engine/ecs'
import { DEFAULT_CONFIG } from '@kharos/engine/terrain'
import { type Sim, createSim } from '@kharos/sim'
import { BUILDINGS, freeCredits, placeBuilding, refundOf, siteAt } from '@kharos/sim/base'
import { Assembly, Batch, Building, Builds, Hauler, Inventory, Orders, Site, Trade } from '@kharos/sim/components'
import { type Zone, addCredits, amountOf, gridOf, networkOf, powerSupply, put } from '@kharos/sim/economy'
import { BATCH, pipeFlow, pipeStroke, pipeSwap, wellPartners } from '@kharos/sim/logistics'
import { apply } from '@kharos/sim/orders'
import { spawnUnit } from '@kharos/sim/units'
import { throughJson } from '../../fixtures/throughJson'
import { rock } from '../../fixtures/terrain'
import { ticks } from '../../fixtures/time'

const options = { generator: DEFAULT_CONFIG, size: 1024, rules: { techTree: false } }

/** Наземная труба по ряду y от x до x + length - 1. */
const lay = (sim: Sim, x: number, y: number, length: number, player = 1) => {
  const pipes = []
  for (let i = 0; i < length; i++) pipes.push(placeBuilding(sim.world, 'pipe', x + i, y, player))
  return pipes
}

/** Есть ли в сети ребро между парой зданий: вплотную — ребро стыка, поодаль — через трубу. */
const joined = (zone: Zone, a: Entity, b: Entity) => {
  for (let i = 0; i < zone.edges.length; i += 3) {
    const one = zone.edges[i]
    const two = zone.edges[i + 1]
    if ((one === a && two === b) || (one === b && two === a)) return true
  }
  return false
}

test('здания вплотную — одна сеть, но только одинаковые; по углу и через тайл — разные, труба соединяет', () => {
  const sim = createSim(options)
  const { x, y } = rock(sim.land, 16, 6)
  const one = placeBuilding(sim.world, 'generator', x, y, 1)
  const two = placeBuilding(sim.world, 'generator', x + 2, y, 1)
  expect(networkOf(sim, one)).toBe(networkOf(sim, two))
  expect(joined(networkOf(sim, one)!, one, two)).toBe(true)
  // Разное здание вплотную — не одна сеть: свяжет только труба.
  const lab = placeBuilding(sim.world, 'lab', x + 4, y, 1)
  expect(networkOf(sim, lab)).not.toBe(networkOf(sim, one))
  // По углу не связаны и одинаковые.
  const corner = placeBuilding(sim.world, 'generator', x + 4, y + 2, 1)
  expect(networkOf(sim, corner)).not.toBe(networkOf(sim, one))
  // Через тайл — тоже разные, пока его не займёт труба.
  const gap = placeBuilding(sim.world, 'radar', x + 8, y, 1)
  expect(networkOf(sim, gap)).not.toBe(networkOf(sim, lab))
  const pipes = lay(sim, x + 6, y, 2)
  expect(networkOf(sim, gap)).toBe(networkOf(sim, lab))
  expect(joined(networkOf(sim, gap)!, lab, pipes[0]!)).toBe(true)
  // Чужое здание вплотную в сеть не входит, даже такое же.
  const foreign = placeBuilding(sim.world, 'generator', x, y - 2, 2)
  expect(networkOf(sim, foreign)).not.toBe(networkOf(sim, one))
})

test('стройка вплотную получает материалы без трубы только от здания того же вида', () => {
  const sim = createSim(options)
  const { x, y } = rock(sim.land, 20, 8)
  const core = placeBuilding(sim.world, 'command', x, y, 1)
  const port = placeBuilding(sim.world, 'spaceport', x + 6, y, 1)
  put(sim.world.get(port, Inventory)!, 'metal', 50)
  addCredits(sim, 1, 5000)
  // Стройка вплотную к другому виду — не в сеть: главное здание рядом, а сети у неё нет.
  apply(sim, 1, { type: 'build', building: 'spaceport', x, y: y + 3, builders: [] })
  const lone = siteAt(sim, x, y + 3)!
  expect(networkOf(sim, lone)).toBeUndefined()
  // Своё здание вплотную — одна сеть с ним, и материалы доезжают без трубы.
  apply(sim, 1, { type: 'build', building: 'spaceport', x: x + 6, y: y + 3, builders: [] })
  const site = siteAt(sim, x + 6, y + 3)!
  expect(networkOf(sim, site)).toBe(networkOf(sim, port))
  expect(networkOf(sim, port)).not.toBe(networkOf(sim, core))
  const need = BUILDINGS.spaceport.materials!.metal!
  for (let i = 0; i < 400 && amountOf(sim.world.get(site, Inventory)!, 'metal') < need; i++) sim.advance(1 / 20)
  expect(amountOf(sim.world.get(site, Inventory)!, 'metal')).toBe(need)
  // Которой сети нет, той и материалов не везут.
  expect(amountOf(sim.world.get(lone, Inventory)!, 'metal')).toBe(0)
})

test('энергия идёт по зоне: рядом — и без трубы, вдали — по трубе', () => {
  const sim = createSim(options)
  const { x, y } = rock(sim.land, 24, 4)
  placeBuilding(sim.world, 'generator', x, y, 1)
  const near = placeBuilding(sim.world, 'radar', x + 4, y, 1)
  const far = placeBuilding(sim.world, 'radar', x + 20, y, 1)
  expect(powerSupply(sim).get(near)).toBeGreaterThan(0)
  expect(powerSupply(sim).get(far)).toBe(0)
  lay(sim, x, y + 2, 22)
  expect(powerSupply(sim).get(far)).toBeGreaterThan(0)
})

test('энергосеть доходит до угла на радиусе и распадается при удалении промежуточного здания', () => {
  const sim = createSim(options)
  try {
    const { world } = sim
    // У всех основание 2×2. От центра генератора до ближнего угла первого радара 3 и 4 тайла по осям.
    const generator = placeBuilding(world, 'generator', -8, -8, 1)
    const corner = placeBuilding(world, 'radar', -4, -3, 1)
    const end = placeBuilding(world, 'radar', 2, -3, 1)
    const outside = placeBuilding(world, 'radar', -12, -2, 1)
    const foreign = placeBuilding(world, 'generator', -5, -8, 2)
    const grid = gridOf(sim, generator)!
    expect(grid.buildings).toEqual([generator, corner, end])
    expect(networkOf(sim, generator)).not.toBe(networkOf(sim, corner))
    expect(gridOf(sim, foreign)).not.toBe(grid)
    expect(powerSupply(sim).get(outside)).toBe(0)
    expect(powerSupply(sim).get(end)).toBe(1)
    world.destroy(corner)
    expect(gridOf(sim, corner)).toBeUndefined()
    expect(gridOf(sim, end)).not.toBe(gridOf(sim, generator))
    expect(powerSupply(sim).get(end)).toBe(0)
  } finally { sim.destroy() }
})

test('колодцы связываются подземным отрезком по прямой', () => {
  const sim = createSim(options)
  const { x, y } = rock(sim.land, 16, 4)
  const one = placeBuilding(sim.world, 'well', x, y, 1)
  const two = placeBuilding(sim.world, 'well', x + 8, y, 1)
  expect(networkOf(sim, one)).toBe(networkOf(sim, two))
  const far = placeBuilding(sim.world, 'well', x + 8 + 11, y, 1)
  expect(networkOf(sim, far)).not.toBe(networkOf(sim, two))
})

test('пачка идёт тайл за тик и приходит на склад; следующая — через тик после прихода', () => {
  const sim = createSim(options)
  const { x, y } = rock(sim.land, 24, 6)
  // Хранилище металла и завод стройблоков на одной трубе. Без энергии завод только копит сырьё.
  const yard = placeBuilding(sim.world, 'metalYard', x, y, 1)
  const plant = placeBuilding(sim.world, 'blockPlant', x + 14, y, 1)
  put(sim.world.get(yard, Inventory)!, 'metal', 100)
  lay(sim, x, y + 2, 16)
  const assembly = sim.world.get(plant, Assembly)!
  assembly.on = true
  const step = sim.time.step
  sim.advance(step)
  const batches = []
  for (const [, item] of sim.world.query(Batch)) batches.push({ ...item })
  expect(batches.length).toBe(1)
  const batch = batches[0]
  expect(batch.amount).toBe(BATCH)
  expect(batch.to).toBe(plant)
  const length = batch.arrive - batch.sent
  expect(length).toBeGreaterThan(10)
  const before = amountOf(sim.world.get(plant, Inventory)!, 'metal')
  ticks(sim, length)
  expect(amountOf(sim.world.get(plant, Inventory)!, 'metal')).toBeGreaterThanOrEqual(before + BATCH - 1e-9)
  // Через тик после прихода маршрут свободен и уходит следующая.
  sim.advance(step)
  const next = []
  for (const [, item] of sim.world.query(Batch)) next.push({ ...item })
  expect(next.some((item) => item.sent > batch.sent && item.to === plant)).toBe(true)
})

test('пачка и обратный вывоз проходят одни и те же повороты в противоположном порядке', () => {
  const sim = createSim(options, { systems: list => list.filter(([name]) => name === 'pipeFlow') })
  try {
    const { world } = sim
    const yard = placeBuilding(world, 'metalYard', -1, -2, 1)
    const station = placeBuilding(world, 'requestStation', 6, 5, 1)
    for (const y of [0, 1]) placeBuilding(world, 'pipe', 0, y, 1)
    const row = lay(sim, 0, 2, 7)
    placeBuilding(world, 'pipe', 6, 3, 1)
    const end = placeBuilding(world, 'pipe', 6, 4, 1)
    // У склада первый отрезок прямой, у станции последний шаг к центру идёт по диагонали.
    const path = [yard, row[0], row[6], end, station]
    put(world.get(yard, Inventory)!, 'metal', BATCH)
    const want = (amount: number) => apply(sim, 1, { type: 'want', buildings: [station], resource: 'metal', amount })
    expect(want(BATCH)).toBe(true)
    ticks(sim, 1)
    const batches = () => [...world.query(Batch)].map(([, batch]) => batch)
    const [sent] = batches()
    expect(sent).toMatchObject({ from: yard, to: station, path, push: false, amount: BATCH })
    ticks(sim, sent.arrive - sent.sent)
    expect(amountOf(world.get(station, Inventory)!, 'metal')).toBe(BATCH)
    expect(want(0)).toBe(true)
    ticks(sim, 1)
    expect(batches()).toMatchObject([{ from: station, to: yard, path: [...path].reverse(), push: true, amount: BATCH }])
    expect(sent.path).toEqual(path)
  } finally { sim.destroy() }
})

test('при равной длине труб выбирается первый доступный склад сети с учётом свежего резерва', () => {
  const sim = createSim(options)
  try {
    const { world } = sim
    const right = placeBuilding(world, 'metalYard', 7, 0, 1)
    const left = placeBuilding(world, 'metalYard', -8, 0, 1)
    const station = placeBuilding(world, 'requestStation', 0, 0, 1)
    lay(sim, -6, 2, 14)
    for (const yard of [left, right]) put(world.get(yard, Inventory)!, 'metal', 2 * BATCH)
    expect(apply(sim, 1, { type: 'want', buildings: [station], resource: 'metal', amount: 2 * BATCH })).toBe(true)
    const zone = networkOf(sim, station)
    ticks(sim, 1)
    const [[, first]] = world.query(Batch)
    expect(first.from).toBe(right)
    expect(apply(sim, 1, { type: 'reserve', buildings: [right], amount: BATCH })).toBe(true)
    ticks(sim, first.arrive - first.sent + 1)
    const [[, second]] = world.query(Batch)
    expect(networkOf(sim, station)).toBe(zone)
    expect(second.from).toBe(left)
    expect(second.arrive - second.sent).toBe(first.arrive - first.sent)
    expect(amountOf(world.get(right, Inventory)!, 'metal')).toBe(BATCH)
  } finally { sim.destroy() }
})

test('в той же сети выключенный цех начинает отдавать сырьё своего рецепта', () => {
  const sim = createSim(options)
  try {
    const { world } = sim
    const plant = placeBuilding(world, 'blockPlant', -6, 0, 1)
    const station = placeBuilding(world, 'requestStation', 0, 0, 1)
    lay(sim, -5, 2, 6)
    put(world.get(plant, Inventory)!, 'metal', 4)
    expect(apply(sim, 1, { type: 'want', buildings: [station], resource: 'metal', amount: 3 })).toBe(true)
    const assembly = world.get(plant, Assembly)!
    assembly.on = true
    pipeFlow(sim)
    expect(world.count(Batch)).toBe(0)
    assembly.on = false
    pipeFlow(sim)
    expect([...world.query(Batch)].map(([, batch]) => batch)).toMatchObject([
      { from: plant, to: station, resource: 'metal', amount: 3 },
    ])
  } finally { sim.destroy() }
})

test('равные заявки цехов после смены состава делят последнюю пачку в порядке обхода цехов', () => {
  const sim = createSim(options)
  try {
    const { world } = sim
    const yard = placeBuilding(world, 'metalYard', 0, 0, 1)
    const near = placeBuilding(world, 'blockPlant', 5, 0, 1)
    const far = placeBuilding(world, 'blockPlant', 10, 0, 1)
    lay(sim, 1, 2, 10)
    for (const plant of [near, far]) world.get(plant, Assembly)!.on = true
    pipeFlow(sim)
    expect(world.count(Batch)).toBe(0)
    // У складов прежний порядок, у цехов дальний теперь первый.
    world.remove(near, Assembly)
    world.add(near, Assembly({ on: true, recipe: 'blocks' }))
    put(world.get(yard, Inventory)!, 'metal', BATCH)
    pipeFlow(sim)
    expect([...world.query(Batch)].map(([, batch]) => batch)).toMatchObject([
      { from: yard, to: far, resource: 'metal', amount: BATCH },
    ])
    expect(amountOf(world.get(yard, Inventory)!, 'metal')).toBe(0)
  } finally { sim.destroy() }
})

test('труба отправляет только груз, оставшийся после резерва ручного рейса', () => {
  const sim = createSim(options)
  const { x, y } = rock(sim.land, 24, 6)
  const yard = placeBuilding(sim.world, 'metalYard', x, y, 1)
  const plant = placeBuilding(sim.world, 'blockPlant', x + 14, y, 1)
  const destination = placeBuilding(sim.world, 'metalYard', x, y + 6, 1)
  lay(sim, x, y + 2, 16)
  const truck = spawnUnit(sim, 'truck', 1, x + 2, y + 5)
  put(sim.world.get(yard, Inventory)!, 'metal', 7)
  sim.world.get(plant, Assembly)!.on = true
  expect(apply(sim, 1, { type: 'carry', units: [truck], from: yard, to: destination, resource: 'metal', amount: 5 })).toBe(true)
  expect(sim.world.get(truck, Hauler)!.order?.left).toBe(5)
  pipeFlow(sim)
  expect(amountOf(sim.world.get(yard, Inventory)!, 'metal')).toBe(5)
  const shipments: number[] = []
  for (const [, batch] of sim.world.query(Batch)) if (batch.to === plant) shipments.push(batch.amount)
  expect(shipments).toEqual([2])
})

test('пачки разных ресурсов делят общее место станции в момент отправки', () => {
  const sim = createSim(options)
  const { x, y } = rock(sim.land, 24, 6)
  const yard = placeBuilding(sim.world, 'metalYard', x, y, 1)
  const bunker = placeBuilding(sim.world, 'ammoBunker', x + 7, y + 1, 1)
  const station = placeBuilding(sim.world, 'requestStation', x + 14, y, 1)
  lay(sim, x, y + 2, 16)
  put(sim.world.get(yard, Inventory)!, 'metal', 10)
  put(sim.world.get(bunker, Inventory)!, 'ammo', 10)
  const stock = sim.world.get(station, Inventory)!
  put(stock, 'parts', stock.capacity - 7)
  for (const resource of ['metal', 'ammo'] as const) {
    expect(apply(sim, 1, { type: 'want', buildings: [station], resource, amount: 6 })).toBe(true)
  }
  pipeFlow(sim)
  const shipments: number[] = []
  for (const [, batch] of sim.world.query(Batch)) if (batch.to === station) shipments.push(batch.amount)
  expect(shipments.sort((a, b) => b - a)).toEqual([5, 2])
})

test('вывоз избытка станции оставляет заказанный запас с учётом обещанного рейса', () => {
  const sim = createSim(options)
  const { x, y } = rock(sim.land, 24, 6)
  const yard = placeBuilding(sim.world, 'metalYard', x, y, 1)
  const station = placeBuilding(sim.world, 'requestStation', x + 14, y, 1)
  lay(sim, x, y + 2, 16)
  const truck = spawnUnit(sim, 'truck', 1, x, y + 5)
  put(sim.world.get(station, Inventory)!, 'metal', 40)
  expect(apply(sim, 1, { type: 'want', buildings: [station], resource: 'metal', amount: 33 })).toBe(true)
  expect(apply(sim, 1, { type: 'carry', units: [truck], from: station, to: yard, resource: 'metal', amount: 5 })).toBe(true)
  pipeFlow(sim)
  expect(amountOf(sim.world.get(station, Inventory)!, 'metal')).toBe(38)
})

test('перерезанная труба: пачка на ней пропадает', () => {
  const sim = createSim(options)
  const { x, y } = rock(sim.land, 24, 6)
  const yard = placeBuilding(sim.world, 'metalYard', x, y, 1)
  const plant = placeBuilding(sim.world, 'blockPlant', x + 14, y, 1)
  put(sim.world.get(yard, Inventory)!, 'metal', 100)
  const pipes = lay(sim, x, y + 2, 16)
  sim.world.get(plant, Assembly)!.on = true
  sim.advance(sim.time.step)
  const metal = () => amountOf(sim.world.get(yard, Inventory)!, 'metal') + amountOf(sim.world.get(plant, Inventory)!, 'metal')
  const total = metal()
  sim.world.destroy(pipes[8])
  ticks(sim, 30)
  expect(amountOf(sim.world.get(plant, Inventory)!, 'metal')).toBe(0)
  expect(metal()).toBeLessThanOrEqual(total)
})

test('пачки в пути переживают сохранение', () => {
  const sim = createSim(options)
  const { x, y } = rock(sim.land, 24, 6)
  const yard = placeBuilding(sim.world, 'metalYard', x, y, 1)
  const plant = placeBuilding(sim.world, 'blockPlant', x + 14, y, 1)
  put(sim.world.get(yard, Inventory)!, 'metal', 100)
  lay(sim, x, y + 2, 16)
  sim.world.get(plant, Assembly)!.on = true
  ticks(sim, 3)
  const loaded = createSim(throughJson(sim.save()))
  expect(loaded.world.count(Batch)).toBe(1)
  ticks(loaded, 40)
  expect(amountOf(loaded.world.get(plant, Inventory)!, 'metal')).toBeGreaterThan(0)
})

test('при постройке колодца видно, с какими колодцами он свяжется', () => {
  const sim = createSim(options)
  const { x, y } = rock(sim.land, 16, 4)
  placeBuilding(sim.world, 'well', x, y, 1)
  // Чужой колодец не в счёт, вплотную — не подземная связь.
  placeBuilding(sim.world, 'well', x + 4, y + 2, 2)
  expect(wellPartners(sim, 1, x + 6, y)).toEqual([{ x, y, ready: true }])
  expect(wellPartners(sim, 1, x + 1, y)).toEqual([])
  expect(wellPartners(sim, 1, x + 4, y + 2)).toEqual([])
  expect(wellPartners(sim, 1, x + 11, y)).toEqual([])
})

test('трубу тянут без зоны: цепочка закладывается целиком, строитель проходит её по очереди', () => {
  const sim = createSim(options)
  const { x, y } = rock(sim.land, 40, 4)
  placeBuilding(sim.world, 'command', x, y, 1)
  addCredits(sim, 1, 1000)
  const builder = spawnUnit(sim, 'builder', 1, x + 3, y + 3)
  // От главного здания вправо на 30 тайлов — дальше его зоны (12 от центра).
  const tiles: number[] = []
  for (let tx = x + 3; tx < x + 33; tx++) tiles.push(tx, y + 1)
  expect(pipeStroke(sim, 1, tiles).every(Boolean)).toBe(true)
  // Своя зона не нужна и отдельному тайлу.
  expect(pipeStroke(sim, 1, [x + 30, y + 3])).toEqual([true])
  sim.send(1, { type: 'pipes', tiles, builders: [builder] })
  ticks(sim, 1)
  let sites = 0
  for (const [, site] of sim.world.query(Site)) if (site.type === 'pipe') sites++
  expect(sites).toBe(30)
  ticks(sim, 20 * 90)
  expect(networkOf(sim, sim.occupancy.at(x + 32, y + 1)!)).toBe(networkOf(sim, sim.occupancy.at(x, y)!))
  // В чужой зоне класть нельзя.
  placeBuilding(sim.world, 'command', x + 36, y, 2)
  expect(pipeStroke(sim, 1, [x + 34, y + 3])).toEqual([false])
})

test('«Снять» убирает и трубы: заложенную — сразу с возвратом, готовую разбирают строители', () => {
  const sim = createSim(options)
  const { x, y } = rock(sim.land, 16, 4)
  placeBuilding(sim.world, 'command', x, y, 1)
  addCredits(sim, 1, 1000)
  const builder = spawnUnit(sim, 'builder', 1, x + 3, y + 3)
  const built = placeBuilding(sim.world, 'pipe', x + 3, y + 1, 1)
  sim.send(1, { type: 'pipes', tiles: [x + 10, y + 1], builders: [] })
  ticks(sim, 1)
  const credits = freeCredits(sim, 1)
  sim.send(1, { type: 'unpave', tiles: [x + 3, y + 1, x + 10, y + 1], builders: [builder] })
  ticks(sim, 1)
  // Заложенная отменилась: она ничего не стоила, обещанное ей вернулось в свободные; готовую разбирают.
  expect(siteAt(sim, x + 10, y + 1)).toBeUndefined()
  expect(freeCredits(sim, 1) - credits).toBeGreaterThanOrEqual(5)
  expect(sim.world.get(built, Site)?.demolish).toBe(true)
  ticks(sim, 20 * 10)
  expect(sim.world.alive(built)).toBe(false)
})

test('колодцы кладут парой (по прямой, от 2 до 10 тайлов, оба или ни одного) или по одному', () => {
  const sim = createSim(options)
  const { x, y } = rock(sim.land, 16, 4)
  addCredits(sim, 1, 1000)
  const wells = () => {
    let count = 0
    for (const [, site] of sim.world.query(Site)) if (site.type === 'well') count++
    return count
  }
  // Не по прямой, слишком близко и слишком далеко — не кладут.
  for (const tiles of [[x, y, x + 4, y + 1], [x, y, x + 1, y], [x, y, x + 11, y]]) sim.send(1, { type: 'wells', tiles, builders: [] })
  ticks(sim, 1)
  expect(wells()).toBe(0)
  const credits = freeCredits(sim, 1)
  sim.send(1, { type: 'wells', tiles: [x, y, x + 8, y], builders: [] })
  ticks(sim, 1)
  expect(wells()).toBe(2)
  expect(credits - freeCredits(sim, 1)).toBe(80)
  // И по одному: щелчок без протяжки.
  sim.send(1, { type: 'wells', tiles: [x + 12, y], builders: [] })
  ticks(sim, 1)
  expect(wells()).toBe(3)
  expect(credits - freeCredits(sim, 1)).toBe(120)
})

test('«Разобрать» рамкой разбирает здания, только целиком попавшие в неё', () => {
  const sim = createSim(options)
  const { x, y } = rock(sim.land, 16, 4)
  addCredits(sim, 1, 1000)
  const builder = spawnUnit(sim, 'builder', 1, x + 6, y + 3)
  const inside = placeBuilding(sim.world, 'generator', x, y, 1)
  const half = placeBuilding(sim.world, 'generator', x + 3, y, 1)
  // Рамка 4×2 от (x, y): первая станция целиком, вторая — наполовину.
  const tiles: number[] = []
  for (let ty = y; ty < y + 2; ty++) for (let tx = x; tx < x + 4; tx++) tiles.push(tx, ty)
  sim.send(1, { type: 'unpave', tiles, builders: [builder] })
  ticks(sim, 1)
  expect(sim.world.get(inside, Site)?.demolish).toBe(true)
  expect(sim.world.has(half, Site)).toBe(false)
})

test('протяжка через стоящую трубу пропускает её тайл и тянется дальше, и без кредитов — тоже', () => {
  const pipeSites = (sim: Sim) => {
    let count = 0
    for (const [, site] of sim.world.query(Site)) if (site.type === 'pipe') count++
    return count
  }
  const stroke = (credits: number) => {
    const sim = createSim(options)
    const { x, y } = rock(sim.land, 20, 2)
    placeBuilding(sim.world, 'pipe', x + 4, y, 1)
    addCredits(sim, 1, credits)
    const tiles: number[] = []
    for (let tx = x; tx < x + 15; tx++) tiles.push(tx, y)
    expect(pipeStroke(sim, 1, tiles).filter(Boolean).length).toBe(14)
    sim.send(1, { type: 'pipes', tiles, builders: [] })
    ticks(sim, 1)
    return pipeSites(sim)
  }
  expect(stroke(1000)).toBe(14)
  // Платят по ходу стройки: протяжка ложится целиком и без кредитов.
  expect(stroke(BUILDINGS.pipe.cost * 6)).toBe(14)
})

/** Что лежит в тайле: вид готового здания или заложенной стройки. */
const kindAt = (sim: Sim, x: number, y: number) => {
  const built = sim.occupancy.at(x, y)
  if (built !== undefined && sim.world.alive(built)) return sim.world.get(built, Building)!.type
  const site = siteAt(sim, x, y)
  return site === undefined ? undefined : `${sim.world.get(site, Site)!.type}?`
}

test('колодец кладут вместо своей трубы и трубу вместо колодца: старое убирается с возвратом, новое закладывается', () => {
  const sim = createSim(options)
  const { x, y } = rock(sim.land, 16, 4)
  addCredits(sim, 1, 1000)
  lay(sim, x, y, 3)
  placeBuilding(sim.world, 'well', x + 8, y, 1)
  let credits = freeCredits(sim, 1)
  sim.send(1, { type: 'wells', tiles: [x + 1, y], builders: [] })
  sim.send(2, { type: 'wells', tiles: [x, y], builders: [] })
  ticks(sim, 1)
  expect([kindAt(sim, x, y), kindAt(sim, x + 1, y), kindAt(sim, x + 2, y)]).toEqual(['pipe', 'well?', 'pipe'])
  expect(credits - freeCredits(sim, 1)).toBe(BUILDINGS.well.cost - refundOf('pipe'))
  // Обратно: труба поверх заложенного колодца (возврат целиком) и поверх готового (как за разбор).
  credits = freeCredits(sim, 1)
  sim.send(1, { type: 'pipes', tiles: [x + 1, y, x + 8, y], builders: [] })
  ticks(sim, 1)
  expect([kindAt(sim, x + 1, y), kindAt(sim, x + 8, y)]).toEqual(['pipe?', 'pipe?'])
  expect(credits - freeCredits(sim, 1)).toBe(2 * BUILDINGS.pipe.cost - BUILDINGS.well.cost - refundOf('well'))
  // Колодец на своём колодце и труба на своей трубе — не кладутся.
  placeBuilding(sim.world, 'well', x + 12, y, 1)
  credits = freeCredits(sim, 1)
  sim.send(1, { type: 'wells', tiles: [x + 12, y], builders: [] })
  sim.send(1, { type: 'pipes', tiles: [x, y], builders: [] })
  ticks(sim, 1)
  expect(freeCredits(sim, 1)).toBe(credits)
  // Чужую трубу не заменить.
  placeBuilding(sim.world, 'pipe', x + 5, y + 3, 2)
  ticks(sim, 1)
  expect(pipeSwap(sim, 1, 'well', x + 5, y + 3)).toBeUndefined()
  expect(pipeStroke(sim, 1, [x + 5, y + 3], 'well')).toEqual([false])
})

test('протяжка колодца от своего колодца закладывает только второй, а от своей трубы — заменяет её и кладёт оба', () => {
  const sim = createSim(options)
  const { x, y } = rock(sim.land, 16, 4)
  addCredits(sim, 1, 1000)
  const well = placeBuilding(sim.world, 'well', x, y, 1)
  lay(sim, x, y + 2, 2)
  let credits = freeCredits(sim, 1)
  // От стоящего колодца дальше 10 тайлов и не по прямой — никак; по прямой — один новый.
  sim.send(1, { type: 'wells', tiles: [x, y, x + 11, y], builders: [] })
  sim.send(1, { type: 'wells', tiles: [x, y, x + 6, y + 1], builders: [] })
  ticks(sim, 1)
  expect(freeCredits(sim, 1)).toBe(credits)
  sim.send(1, { type: 'wells', tiles: [x, y, x + 6, y], builders: [] })
  ticks(sim, 1)
  expect(sim.world.alive(well)).toBe(true)
  expect([kindAt(sim, x, y), kindAt(sim, x + 6, y)]).toEqual(['well', 'well?'])
  expect(credits - freeCredits(sim, 1)).toBe(BUILDINGS.well.cost)
  expect(wellPartners(sim, 1, x + 6, y)).toEqual([{ x, y, ready: true }])
  // Оба конца уже колодцы — класть нечего.
  credits = freeCredits(sim, 1)
  sim.send(1, { type: 'wells', tiles: [x, y, x + 6, y], builders: [] })
  ticks(sim, 1)
  expect(freeCredits(sim, 1)).toBe(credits)
  // От трубы: труба уходит, колодцев два.
  sim.send(1, { type: 'wells', tiles: [x + 1, y + 2, x + 9, y + 2], builders: [] })
  ticks(sim, 1)
  expect([kindAt(sim, x, y + 2), kindAt(sim, x + 1, y + 2), kindAt(sim, x + 9, y + 2)]).toEqual(['pipe', 'well?', 'well?'])
  expect(credits - freeCredits(sim, 1)).toBe(2 * BUILDINGS.well.cost - refundOf('pipe'))
})

test('укладка труб не стирает очередь строителя и не срывает его с работы; с Shift встаёт в очередь всем', () => {
  const sim = createSim(options)
  const { x, y } = rock(sim.land, 20, 8)
  addCredits(sim, 1, 5000)
  const busy = spawnUnit(sim, 'builder', 1, x + 1, y + 6)
  const free = spawnUnit(sim, 'builder', 1, x + 3, y + 6)
  // Занятый строит колодец по приказу, и в очереди у него ещё один.
  sim.send(1, { type: 'wells', tiles: [x + 14, y + 6], builders: [busy] })
  ticks(sim, 1)
  const first = siteAt(sim, x + 14, y + 6)!
  sim.send(1, { type: 'wells', tiles: [x + 17, y + 6], builders: [busy], queue: true })
  ticks(sim, 1)
  const second = siteAt(sim, x + 17, y + 6)!
  const queued = () => sim.world.get(busy, Orders)?.list.map((item) => (item.command as { site?: number }).site) ?? []
  expect(sim.world.get(busy, Builds)).toMatchObject({ site: first, ordered: true })
  expect(queued()).toEqual([second])

  sim.send(1, { type: 'pipes', tiles: [x, y, x + 1, y, x + 2, y], builders: [busy, free] })
  ticks(sim, 1)
  const pipe = siteAt(sim, x, y)!
  // Занятый доделывает своё, труба встала ему в конец очереди; свободный поехал сразу.
  expect(sim.world.get(busy, Builds)).toMatchObject({ site: first })
  expect(queued()).toEqual([second, pipe])
  expect(sim.world.get(free, Builds)).toMatchObject({ site: pipe })
  // С Shift — в очередь и свободному; покрытие и снятие — так же.
  sim.send(1, { type: 'pave', kind: 'road', tiles: [x + 5, y + 3], builders: [busy, free], queue: true })
  sim.send(1, { type: 'unpave', tiles: [x + 2, y], builders: [busy], queue: true })
  ticks(sim, 1)
  expect(sim.world.get(free, Builds)).toMatchObject({ site: pipe })
  expect(sim.world.get(free, Orders)!.list.length).toBe(1)
  expect(queued().slice(0, 2)).toEqual([second, pipe])
  expect(queued().length).toBe(3)
  expect(siteAt(sim, x + 2, y)).toBeUndefined()
})

test('резерв хранилища: заводу — только сверх резерва, продаже — всё; резерв переживает сохранение', () => {
  const sim = createSim(options)
  const spot = rock(sim.land, 30, 10)
  const x = spot.x
  const y = spot.y + 6
  const yard = placeBuilding(sim.world, 'metalYard', x, y, 1)
  const plant = placeBuilding(sim.world, 'blockPlant', x + 14, y, 1)
  const port = placeBuilding(sim.world, 'spaceport', x + 20, y + 2 - BUILDINGS.spaceport.height, 1)
  const store = sim.world.get(yard, Inventory)!
  put(store, 'metal', 100)
  lay(sim, x, y + 2, 24)
  expect(networkOf(sim, plant)).toBe(networkOf(sim, yard)!)
  expect(networkOf(sim, port)).toBe(networkOf(sim, yard)!)

  // Не хранилище резерва не получает; больше, чем вмещает хранилище, не поставить.
  expect(apply(sim, 1, { type: 'reserve', buildings: [plant], amount: 10 })).toBe(false)
  expect(apply(sim, 2, { type: 'reserve', buildings: [yard], amount: 10 })).toBe(false)
  apply(sim, 1, { type: 'reserve', buildings: [yard], amount: 1e9 })
  expect(store.reserve).toBe(store.capacity)
  apply(sim, 1, { type: 'reserve', buildings: [yard], amount: 97 })
  expect(createSim(throughJson(sim.save())).world.get(yard, Inventory)!.reserve).toBe(97)

  // Завод просит 8 металла, а получает три — что лежит сверх резерва.
  sim.world.get(plant, Assembly)!.on = true
  ticks(sim, 100)
  expect(amountOf(store, 'metal')).toBeCloseTo(97)
  expect(amountOf(sim.world.get(plant, Inventory)!, 'metal')).toBeCloseTo(3)

  // Продажа — воля игрока: она забирает и резерв.
  expect(apply(sim, 1, { type: 'sell', port, resource: 'metal', amount: 50 })).toBe(true)
  ticks(sim, 400)
  expect(amountOf(store, 'metal')).toBeCloseTo(47)
  expect(amountOf(sim.world.get(plant, Inventory)!, 'metal')).toBeCloseTo(3)

  // Резерв снят — завод добирает своё.
  apply(sim, 1, { type: 'reserve', buildings: [yard], amount: 0 })
  ticks(sim, 100)
  expect(amountOf(sim.world.get(plant, Inventory)!, 'metal')).toBeCloseTo(8)
})

test('металл на продажу грузовик везёт и из другой сети: космопорт без трубы к складу продаёт весь запас', () => {
  const sim = createSim(options)
  const { x, y } = rock(sim.land, 30, 10)
  const yard = placeBuilding(sim.world, 'metalYard', x, y + 6, 1)
  const port = placeBuilding(sim.world, 'spaceport', x + 15, y + 5, 1)
  put(sim.world.get(yard, Inventory)!, 'metal', 30)
  spawnUnit(sim, 'truck', 1, x + 10, y + 9)
  expect(networkOf(sim, port)).not.toBe(networkOf(sim, yard))
  expect(apply(sim, 1, { type: 'sell', port, resource: 'metal', amount: 30 })).toBe(true)
  ticks(sim, 1200)
  expect(amountOf(sim.world.get(yard, Inventory)!, 'metal')).toBeCloseTo(0, 3)
  expect(sim.world.get(port, Trade)?.total ?? 1).toBeGreaterThan(0)
})

for (const { transport, first, second, amount } of [
  { transport: 'трубы', first: 100, second: 4.6, amount: 10 },
  { transport: 'трубы', first: 5.4, second: 4.6, amount: 10 },
  { transport: 'грузовик', first: 0.4, second: 0.6, amount: 1 },
]) {
  test('продажа ровно ' + amount + ' со складов ' + first + ' и ' + second + ' через ' + transport, () => {
    const sim = createSim(options)
    const spot = rock(sim.land, 30, 10)
    const x = spot.x
    const y = spot.y + 6
    const far = placeBuilding(sim.world, 'metalYard', x, y, 1)
    const near = placeBuilding(sim.world, 'metalYard', x + 10, y, 1)
    const port = placeBuilding(sim.world, 'spaceport', x + 20, y + 2 - BUILDINGS.spaceport.height, 1)
    put(sim.world.get(far, Inventory)!, 'metal', first)
    put(sim.world.get(near, Inventory)!, 'metal', second)
    if (transport === 'трубы') lay(sim, x, y + 2, 24)
    else spawnUnit(sim, 'truck', 1, x + 10, y + 3)
    expect(apply(sim, 1, { type: 'sell', port, resource: 'metal', amount })).toBe(true)
    ticks(sim, 1800)
    expect(sim.world.has(port, Trade)).toBe(false)
    const metal = (id: Entity) => amountOf(sim.world.get(id, Inventory)!, 'metal')
    expect(metal(far) + metal(near)).toBeCloseTo(first + second - amount, 8)
    expect(metal(port)).toBeCloseTo(0, 8)
    sim.destroy()
  })
}

test('при достаточном запасе космопорт получает целую пачку и возвращает излишек', () => {
  const sim = createSim(options)
  const { x, y } = rock(sim.land, 30, 10)
  const yard = placeBuilding(sim.world, 'metalYard', x, y + 6, 1)
  const port = placeBuilding(sim.world, 'spaceport', x + 20, y + 8 - BUILDINGS.spaceport.height, 1)
  lay(sim, x, y + 8, 24)
  const stock = sim.world.get(yard, Inventory)!
  put(stock, 'metal', 2)
  put(sim.world.get(port, Inventory)!, 'metal', 0.6)
  expect(apply(sim, 1, { type: 'sell', port, resource: 'metal', amount: 1 })).toBe(true)
  ticks(sim, 1)
  expect(amountOf(stock, 'metal')).toBe(1)
  ticks(sim, 600)
  expect(sim.world.has(port, Trade)).toBe(false)
  expect(amountOf(stock, 'metal')).toBeCloseTo(1.6, 8)
  sim.destroy()
})
