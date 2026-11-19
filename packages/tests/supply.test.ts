import { expect, test } from 'bun:test'
import type { Entity } from '@kharos/ecs'
import { decodeSave, encodeSave } from '@kharos/protocol/save'
import { DEFAULT_SETTINGS } from '@kharos/shared/settings'
import { Health, Inventory, Path, Position, amountOf, canPlace, createSim, type Rules, type Sim } from '@kharos/sim-ts'
import { placeBuilding } from '@kharos/sim-ts/buildings'
import { Magazine, Tactics } from '@kharos/sim-ts/components'
import { connectAll } from '@kharos/sim-ts/piping'
import { INFANTRY_MAGAZINE_SECONDS, MAGAZINE_SECONDS, isEmpty, magazineOf, shotCost } from '@kharos/sim-ts/supply'
import { freeTilesNear, isWalkable, spawnUnit, type UnitType } from '@kharos/sim-ts/units'
import { WEAPONS } from '@kharos/sim-ts/weapons'

const TICK = 1 / 20
const seconds = (sim: Sim, time: number) => {
  for (let i = 0; i < Math.round(time / TICK); i++) sim.advance(TICK)
}
function until(sim: Sim, done: () => boolean, limit = 60) {
  for (let i = 0; i < limit / TICK; i++) {
    if (done()) return
    sim.advance(TICK)
  }
  throw new Error('Не дождались')
}

/** Главное здание и бункер боеприпасов в одной сети на скале, с запасом ammo; рядом — место для юнитов. */
function base(ammo = 200, rules: Partial<Rules> = {}) {
  const sim = createSim({ generator: DEFAULT_SETTINGS.generator, size: 1024, rules: { protection: 0, ...rules } })
  for (let y = -100; y < 100; y++) {
    for (let x = -100; x < 100; x++) {
      if (!canPlace(sim, 'command', x, y) || !canPlace(sim, 'ammoBunker', x + 5, y)) continue
      // Справа от базы — проходимая полоса: туда отводят юнитов из сети.
      let open = true
      for (let dx = 8; dx <= 40 && open; dx++) open = isWalkable(sim, x + dx, y + 4)
      if (!open) continue
      placeBuilding(sim.world, 'command', x, y, 1)
      const bunker = placeBuilding(sim.world, 'ammoBunker', x + 5, y, 1)
      connectAll(sim, 1)
      sim.world.get(bunker, Inventory)!.items.ammo = ammo
      return { sim, bunker, x, y }
    }
  }
  throw new Error('Не нашлось места')
}

const ammo = (sim: Sim, entity: Entity) => sim.world.get(entity, Magazine)!.ammo
const stock = (sim: Sim, bunker: Entity) => amountOf(sim.world.get(bunker, Inventory)!, 'ammo')
const spawnAt = (sim: Sim, type: UnitType, player: number, x: number, y: number) => {
  const [tx, ty] = freeTilesNear(sim, x, y, 1)
  return spawnUnit(sim, type, player, tx, ty)
}

test('магазин: технике хватает на MAGAZINE_SECONDS огня, пехоте — дольше; лазер стреляет бесплатно', () => {
  const tank = shotCost('tank', WEAPONS.cannon)
  expect((magazineOf('tank') / tank) * WEAPONS.cannon.reload).toBeCloseTo(MAGAZINE_SECONDS)
  const rifle = shotCost('infantry', WEAPONS.rifle)
  expect((magazineOf('infantry') / rifle) * WEAPONS.rifle.reload).toBeCloseTo(INFANTRY_MAGAZINE_SECONDS)
  // Три ракетные турели носителя делят один магазин.
  expect((magazineOf('carrier') / shotCost('carrier', WEAPONS.launcher)) * WEAPONS.launcher.reload).toBeCloseTo(MAGAZINE_SECONDS * 3)
  expect(magazineOf('lancer')).toBe(0)
  expect(shotCost('lancer', WEAPONS.laser)).toBe(0)
})

test('выстрел тратит магазин, пустой юнит молчит', () => {
  const { sim, x, y } = base()
  const tank = spawnAt(sim, 'tank', 1, x + 30, y + 4)
  sim.send(1, { type: 'stance', units: [tank], stance: 'hold' })
  const { x: tx, y: ty } = sim.world.get(tank, Position)!
  const target = placeBuilding(sim.world, 'metalYard', Math.floor(tx) + 3, Math.floor(ty) - 4, 2)
  // На два выстрела.
  sim.world.get(tank, Magazine)!.ammo = shotCost('tank', WEAPONS.cannon) * 2
  until(sim, () => isEmpty(sim, tank))
  seconds(sim, 2)
  const health = sim.world.get(target, Health)!.value
  expect(health).toBeLessThan(1)
  seconds(sim, 10)
  expect(sim.world.get(target, Health)!.value).toBe(health)
})

test('в своей сети магазин пополняется из хранилища', () => {
  const { sim, bunker, x, y } = base()
  const tank = spawnAt(sim, 'tank', 1, x + 4, y + 4)
  sim.world.get(tank, Magazine)!.ammo = 0
  seconds(sim, 10)
  expect(ammo(sim, tank)).toBeCloseTo(magazineOf('tank'))
  expect(stock(sim, bunker)).toBeCloseTo(200 - magazineOf('tank'))
})

test('пустой вне сети сам идёт за боеприпасами и возвращается на место', () => {
  const { sim, bunker, x, y } = base()
  const tank = spawnAt(sim, 'tank', 1, x + 30, y + 4)
  const home = { ...sim.world.get(tank, Position)! }
  sim.world.get(tank, Magazine)!.ammo = 0
  // Пустой ищет снабжение не сразу, а в свой черёд.
  seconds(sim, 3)
  expect(sim.world.get(tank, Tactics)!.resupply).toBe(true)
  // Встав у хранилища, он стоит, пока не наполнит магазин: возвращаться на место ему рано.
  let stood = false
  until(sim, () => {
    if (ammo(sim, tank) > 0 && !sim.world.has(tank, Path)) stood = true
    if (stood) expect(sim.world.has(tank, Path) && ammo(sim, tank) < magazineOf('tank') - 1e-6).toBe(false)
    return ammo(sim, tank) >= magazineOf('tank') - 1e-6
  })
  expect(stood).toBe(true)
  expect(stock(sim, bunker)).toBeCloseTo(200 - magazineOf('tank'))
  until(sim, () => Math.hypot(sim.world.get(tank, Position)!.x - home.x, sim.world.get(tank, Position)!.y - home.y) < 2)
  expect(sim.world.get(tank, Tactics)!.resupply).toBe(false)
})

test('держащий позицию пустой стоит, а без боеприпасов в сетях никто не уходит', () => {
  const { sim, x, y } = base()
  const held = spawnAt(sim, 'tank', 1, x + 30, y + 4)
  sim.send(1, { type: 'stance', units: [held], stance: 'hold' })
  sim.world.get(held, Magazine)!.ammo = 0
  const at = { ...sim.world.get(held, Position)! }
  seconds(sim, 5)
  expect(sim.world.get(held, Position)).toEqual(at)

  const dry = base(0)
  const tank = spawnAt(dry.sim, 'tank', 1, dry.x + 30, dry.y + 4)
  dry.sim.world.get(tank, Magazine)!.ammo = 0
  const from = { ...dry.sim.world.get(tank, Position)! }
  seconds(dry.sim, 5)
  expect(dry.sim.world.get(tank, Position)).toEqual(from)
  expect(dry.sim.world.get(tank, Tactics)?.resupply ?? false).toBe(false)
})

test('приказ идти снимает поход за боеприпасами', () => {
  const { sim, x, y } = base()
  const tank = spawnAt(sim, 'tank', 1, x + 30, y + 4)
  sim.world.get(tank, Magazine)!.ammo = 0
  // Пустой ищет снабжение не сразу, а в свой черёд.
  seconds(sim, 3)
  expect(sim.world.get(tank, Tactics)!.resupply).toBe(true)
  const { x: tx, y: ty } = sim.world.get(tank, Position)!
  sim.send(1, { type: 'move', units: [tank], x: Math.floor(tx) + 5, y: Math.floor(ty) })
  sim.advance(TICK)
  expect(sim.world.get(tank, Tactics)!.resupply).toBe(false)
})

test('с выключенным правилом юниты стреляют бесплатно', () => {
  const { sim, x, y } = base(200, { unitAmmo: false })
  const tank = spawnAt(sim, 'tank', 1, x + 30, y + 4)
  const { x: tx, y: ty } = sim.world.get(tank, Position)!
  placeBuilding(sim.world, 'metalYard', Math.floor(tx) + 3, Math.floor(ty) - 4, 2)
  seconds(sim, 10)
  expect(ammo(sim, tank)).toBe(magazineOf('tank'))
})

const cargo = (sim: Sim, entity: Entity) => amountOf(sim.world.get(entity, Inventory)!, 'ammo')

test('машина снабжения пополняет магазины своих в радиусе со своего склада', () => {
  const { sim, x, y } = base()
  const supplier = spawnAt(sim, 'supplier', 1, x + 30, y + 4)
  sim.world.get(supplier, Inventory)!.items.ammo = 100
  const near = spawnAt(sim, 'tank', 1, x + 33, y + 4)
  const far = spawnAt(sim, 'tank', 1, x + 30 + 12, y + 4)
  for (const tank of [near, far]) {
    sim.send(1, { type: 'stance', units: [tank], stance: 'hold' })
    sim.world.get(tank, Magazine)!.ammo = 0
  }
  seconds(sim, 10)
  expect(ammo(sim, near)).toBeCloseTo(magazineOf('tank'))
  expect(ammo(sim, far)).toBe(0)
  expect(cargo(sim, supplier)).toBeCloseTo(100 - magazineOf('tank'))
})

test('пустой вне сети идёт к машине снабжения, если она ближе хранилища', () => {
  const { sim, bunker, x, y } = base()
  const supplier = spawnAt(sim, 'supplier', 1, x + 40, y + 4)
  sim.send(1, { type: 'stance', units: [supplier], stance: 'hold' })
  sim.world.get(supplier, Inventory)!.items.ammo = 100
  const tank = spawnAt(sim, 'tank', 1, x + 30, y + 4)
  sim.world.get(tank, Magazine)!.ammo = 0
  until(sim, () => ammo(sim, tank) >= magazineOf('tank') - 1e-6)
  expect(stock(sim, bunker)).toBe(200)
  expect(cargo(sim, supplier)).toBeCloseTo(100 - magazineOf('tank'))
})

test('машине снабжения в поле грузовик сам везёт патроны из хранилища', () => {
  const { sim, bunker, x, y } = base()
  const supplier = spawnAt(sim, 'supplier', 1, x + 30, y + 4)
  spawnAt(sim, 'truck', 1, x + 4, y + 5)
  expect(cargo(sim, supplier)).toBe(0)
  until(sim, () => cargo(sim, supplier) > 0, 90)
  until(sim, () => cargo(sim, supplier) >= 25 - 1e-6, 30)
  expect(stock(sim, bunker)).toBeLessThan(200)
})

test('в своей сети машина снабжения грузится из хранилищ, у станции поставки — быстрее', () => {
  const { sim, bunker, x, y } = base(400)
  const supplier = spawnAt(sim, 'supplier', 1, x + 4, y + 5)
  seconds(sim, 5)
  const loaded = cargo(sim, supplier)
  expect(loaded).toBeGreaterThan(30)
  expect(loaded).toBeLessThan(70)
  expect(stock(sim, bunker)).toBeCloseTo(400 - loaded)

  const depotBase = base(0)
  const { x: dx, y: dy } = depotBase
  let depot: Entity | undefined
  for (let oy = -6; oy <= 6 && depot === undefined; oy++) {
    for (let ox = -6; ox <= 10 && depot === undefined; ox++) {
      if (canPlace(depotBase.sim, 'supplyDepot', dx + ox, dy + oy)) depot = placeBuilding(depotBase.sim.world, 'supplyDepot', dx + ox, dy + oy, 1)
    }
  }
  if (depot === undefined) throw new Error('Не нашлось места для станции')
  depotBase.sim.world.get(depot, Inventory)!.items.ammo = 300
  const at = depotBase.sim.world.get(depot, Position)!
  const rig = spawnAt(depotBase.sim, 'supplier', 1, at.x + 1, at.y + 3)
  seconds(depotBase.sim, 5)
  expect(cargo(depotBase.sim, rig)).toBeCloseTo(150)
})

/** Аэродром в сети базы: ближайшее к главному зданию место, подключённое трубами. */
function airfieldNear(sim: Sim, x: number, y: number) {
  for (let r = 6; r < 20; r++) {
    for (let oy = -r; oy <= r; oy++) {
      for (let ox = -r; ox <= r; ox++) {
        if (Math.max(Math.abs(ox), Math.abs(oy)) !== r || !canPlace(sim, 'airfield', x + ox, y + oy)) continue
        const airfield = placeBuilding(sim.world, 'airfield', x + ox, y + oy, 1)
        connectAll(sim, 1)
        return airfield
      }
    }
  }
  throw new Error('Не нашлось места для аэродрома')
}

test('авиация в кругах сети не пополняется, а летит к аэродрому и возвращается', () => {
  const { sim, bunker, x, y } = base()
  const drone = spawnAt(sim, 'drone', 1, x + 4, y + 4)
  sim.world.get(drone, Magazine)!.ammo = 0
  // Без аэродрома ей лететь некуда: в сети она не пополнится и ждёт.
  seconds(sim, 5)
  expect(ammo(sim, drone)).toBe(0)
  expect(sim.world.get(drone, Tactics)?.resupply ?? false).toBe(false)

  airfieldNear(sim, x, y)
  const away = spawnAt(sim, 'drone', 1, x + 30, y + 4)
  const home = { ...sim.world.get(away, Position)! }
  sim.world.get(away, Magazine)!.ammo = 0
  until(sim, () => ammo(sim, drone) >= magazineOf('drone') - 1e-6 && ammo(sim, away) >= magazineOf('drone') - 1e-6)
  expect(stock(sim, bunker)).toBeCloseTo(200 - 2 * magazineOf('drone'))
  until(sim, () => Math.hypot(sim.world.get(away, Position)!.x - home.x, sim.world.get(away, Position)!.y - home.y) < 2)
  expect(sim.world.get(away, Tactics)!.resupply).toBe(false)
})

test('пустая авиация летит к машине снабжения, если та ближе аэродрома', () => {
  const { sim, bunker, x, y } = base()
  airfieldNear(sim, x, y)
  const supplier = spawnAt(sim, 'supplier', 1, x + 40, y + 4)
  sim.send(1, { type: 'stance', units: [supplier], stance: 'hold' })
  sim.world.get(supplier, Inventory)!.items.ammo = 100
  const drone = spawnAt(sim, 'drone', 1, x + 52, y + 4)
  sim.world.get(drone, Magazine)!.ammo = 0
  until(sim, () => ammo(sim, drone) >= magazineOf('drone') - 1e-6)
  expect(stock(sim, bunker)).toBe(200)
  expect(cargo(sim, supplier)).toBeCloseTo(100 - magazineOf('drone'))
})

test('при пустом складе в своей сети машина снабжения заправляет танк рядом с собой', () => {
  const { sim, bunker, x, y } = base(0)
  const supplier = spawnAt(sim, 'supplier', 1, x, y + 4)
  const tank = spawnAt(sim, 'tank', 1, x + 2, y + 4)
  sim.world.get(tank, Magazine)!.ammo = 0
  sim.world.get(supplier, Inventory)!.items.ammo = 23.5
  sim.send(1, { type: 'stance', units: [tank], stance: 'hold' })
  seconds(sim, 6)
  expect(ammo(sim, tank)).toBeCloseTo(23.5)
  expect(cargo(sim, supplier)).toBeCloseTo(0)
  expect(stock(sim, bunker)).toBe(0)
})

test('опустевший на пути склад не запирает частично заправленный танк в режиме снабжения', () => {
  const { sim, x, y } = base(6)
  const tank = spawnAt(sim, 'tank', 1, x + 30, y + 4)
  const home = { ...sim.world.get(tank, Position)! }
  sim.world.get(tank, Magazine)!.ammo = 0
  until(sim, () => !!sim.world.get(tank, Tactics)?.resupply)
  until(sim, () => ammo(sim, tank) >= 6)
  seconds(sim, 40)
  expect(sim.world.get(tank, Tactics)?.resupply).toBe(false)
  const position = sim.world.get(tank, Position)!
  expect(Math.hypot(position.x - home.x, position.y - home.y)).toBeLessThan(2)
})

test('две станции у границы ячеек заполняют последнее место в кузове в порядке тайлов', () => {
  const sim = createSim({ size: 96, generator: { ...DEFAULT_SETTINGS.generator, blank: true } })
  const lower = placeBuilding(sim.world, 'supplyDepot', 18, 17, 1)
  const upper = placeBuilding(sim.world, 'supplyDepot', 13, 14, 1)
  for (const entity of [lower, upper]) sim.world.get(entity, Inventory)!.items.ammo = 10
  const rig = spawnUnit(sim, 'supplier', 1, 16, 16)
  const stock = sim.world.get(rig, Inventory)!
  stock.items.ammo = stock.capacity - 1
  sim.advance(TICK)
  expect(cargo(sim, lower)).toBe(10)
  expect(cargo(sim, upper)).toBe(9)
  expect(cargo(sim, rig)).toBe(stock.capacity)
})

test('после загрузки воздушный отряд у пустого аэродрома получает точный остаток из машины снабжения', async () => {
  const { sim, x, y, bunker } = base(0)
  const field = airfieldNear(sim, x, y)
  const position = sim.world.get(field, Position)!
  const supplier = spawnAt(sim, 'supplier', 1, position.x, position.y)
  const drone = spawnUnit(sim, 'drone', 1, position.x + 1, position.y + 1)
  sim.world.get(drone, Magazine)!.ammo = 0
  sim.world.get(supplier, Inventory)!.items.ammo = 13.5
  sim.send(1, { type: 'stance', units: [drone], stance: 'hold' })
  until(sim, () => ammo(sim, drone) > 0)
  expect(cargo(sim, supplier)).toBeGreaterThan(0)
  const restored = createSim((await decodeSave(await encodeSave(sim.save()))).save)
  for (const match of [sim, restored]) {
    seconds(match, 10)
    expect(ammo(match, drone)).toBeCloseTo(13.5)
    expect(cargo(match, supplier)).toBe(0)
    expect(stock(match, bunker)).toBe(0)
    match.destroy()
  }
})

test('после опустошения склада танк пополняется у другой машины и возвращается на исходную позицию', async () => {
  const { sim, bunker, x, y } = base(6)
  const tank = spawnAt(sim, 'tank', 1, x + 30, y + 4)
  const home = { ...sim.world.get(tank, Position)! }
  sim.world.get(tank, Magazine)!.ammo = 0
  until(sim, () => ammo(sim, tank) === 6)
  expect(sim.world.get(tank, Tactics)?.resupply).toBe(true)
  const rig = spawnAt(sim, 'supplier', 1, x + 40, y + 4)
  sim.world.get(rig, Inventory)!.items.ammo = magazineOf('tank')
  // В прежних файлах поездка сохранялась без списка опробованных источников.
  const saved = sim.save()
  const previous = saved.world.entities.find(([id]) => id === tank)![1]
  delete (previous.Tactics as { supplyTried?: number[] }).supplyTried
  const restored = createSim((await decodeSave(await encodeSave(saved))).save)
  for (const match of [sim, restored]) {
    until(match, () => ammo(match, tank) === magazineOf('tank'))
    expect(stock(match, bunker)).toBe(0)
    expect(cargo(match, rig)).toBeCloseTo(6)
    until(match, () => {
      const at = match.world.get(tank, Position)!
      return Math.hypot(at.x - home.x, at.y - home.y) < 2
    })
    expect(match.world.get(tank, Tactics)?.resupply).toBe(false)
    match.destroy()
  }
})

test('после двух недоступных источников танк находит третий по другую сторону своей позиции', async () => {
  const sim = createSim({ size: 64, generator: { ...DEFAULT_SETTINGS.generator, blank: true } })
  for (let y = sim.bounds.top; y < sim.bounds.bottom; y++) placeBuilding(sim.world, 'wall', 0, y, 1)
  const blocked = [spawnUnit(sim, 'supplier', 1, 9, 0), spawnUnit(sim, 'supplier', 1, 9, 6)]
  const backup = spawnUnit(sim, 'supplier', 1, -25, 0)
  const tank = spawnUnit(sim, 'tank', 1, -4, 0)
  for (const rig of [...blocked, backup]) sim.world.get(rig, Inventory)!.items.ammo = 80
  sim.world.get(tank, Magazine)!.ammo = 0
  until(sim, () => (sim.world.get(tank, Tactics)?.supplyTried.length ?? 0) === 2)
  expect(ammo(sim, tank)).toBe(0)
  const restored = createSim((await decodeSave(await encodeSave(sim.save()))).save)
  for (const match of [sim, restored]) {
    seconds(match, 60)
    expect(ammo(match, tank)).toBeCloseTo(magazineOf('tank'))
    for (const rig of blocked) expect(cargo(match, rig)).toBe(80)
    expect(cargo(match, backup)).toBeCloseTo(80 - magazineOf('tank'))
    expect(match.world.get(tank, Position)!.x).toBeCloseTo(-3.5)
    match.destroy()
  }
})

test('после открытия проезда танк повторно находит прежнюю машину снабжения', () => {
  const sim = createSim({ size: 64, generator: { ...DEFAULT_SETTINGS.generator, blank: true } })
  for (let y = sim.bounds.top; y < sim.bounds.bottom; y++) placeBuilding(sim.world, 'wall', 0, y, 1)
  const rig = spawnUnit(sim, 'supplier', 1, 10, 0)
  const tank = spawnUnit(sim, 'tank', 1, -4, 0)
  sim.world.get(rig, Inventory)!.items.ammo = magazineOf('tank')
  sim.world.get(tank, Magazine)!.ammo = 0
  seconds(sim, 18)
  expect(ammo(sim, tank)).toBe(0)
  expect(cargo(sim, rig)).toBe(magazineOf('tank'))
  for (let y = -1; y <= 1; y++) sim.world.destroy(sim.occupancy.at(0, y)!)
  until(sim, () => ammo(sim, tank) === magazineOf('tank'))
  expect(cargo(sim, rig)).toBe(0)
  sim.destroy()
})
