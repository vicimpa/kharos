import { DEFAULT_CONFIG } from '@kharos/engine/terrain'
import { expect, test } from 'bun:test'
import type { Entity } from '@kharos/engine/ecs'
import { type Sim, createSim } from '@kharos/sim'
import {
  BUILDINGS, type BuildingType, MAX_LEVEL, canPlace, isUpgradable, levelFactor, levelOf, placeBuilding, refundOf,
  upgradeCost, upgradeLack,
} from '@kharos/sim/base'
import { Building, Inventory, Position, Site, Trade, Upgrade } from '@kharos/sim/components'
import {
  BUY_SECONDS, type Good, REFINE_RATE, addCredits, amountOf, creditsOf, economyOf, stockOf,
} from '@kharos/sim/economy'
import { resolveOrder } from '@kharos/sim/orders'
import { DEPOSIT_KINDS, depositIn } from '@kharos/sim/terrain'
import { spawnUnit } from '@kharos/sim/units'
import { DEFAULT_SETTINGS } from '@kharos/web/settings'
import { createScene } from '@kharos/web/game/scene'
import { readHud } from '@kharos/web/game/hud/read'
import { throughJson } from '../../fixtures/throughJson'
import { baseWithStores } from '../../fixtures/base'
import { TICK, seconds, until } from '../../fixtures/time'

const options = { generator: DEFAULT_CONFIG, size: 1024, rules: { techTree: false } }
const good = (sim: Sim, entity: Entity, item: Good) => amountOf(sim.world.get(entity, Inventory)!, item)

function base(extra: BuildingType[]) {
  const base = baseWithStores(createSim(options), ['command', ...extra], true)
  const builder = spawnUnit(base.sim, 'builder', 1, base.x + 5, base.y + 4)
  return { ...base, buildings: base.buildings.slice(1), builder }
}

const upgrade = (sim: Sim, building: Entity, builder: Entity) => sim.send(1, { type: 'upgrade', building, builders: [builder] })

test('улучшение электростанции: цена списана сразу из сети, строитель поднимает уровень, выработка растёт в полтора раза', () => {
  const { sim, buildings: [plant], stash, builder } = base(['generator'])
  const price = upgradeCost('generator', 1)
  expect(price).toEqual({ credits: 150, materials: { blocks: 10 } })
  stash({ blocks: 25 })
  expect(economyOf(sim, 1).produced).toBe(10)
  const credits = creditsOf(sim, 1)

  upgrade(sim, plant, builder)
  sim.advance(TICK)
  expect(sim.world.has(plant, Upgrade)).toBe(true)
  expect(credits - creditsOf(sim, 1)).toBe(150)
  expect(stockOf(sim, 1).items.blocks).toBe(15)
  // Пока улучшают, здание работает и второй заказ не берёт.
  expect(economyOf(sim, 1).produced).toBe(10)
  expect(isUpgradable(sim, 1, plant)).toBe(false)

  until(sim, () => levelOf(sim.world, plant) === 2)
  expect(sim.world.has(plant, Upgrade)).toBe(false)
  expect(economyOf(sim, 1).produced).toBe(15)
  // Работа — как стройка на ту же сумму: 150 кредитов одному строителю — 7,5 секунды и дорога.
  expect(sim.time.tick * TICK).toBeGreaterThan(7.5)
  // Разбор возвращает половину цены и вложенного в уровень; уровень переживает сохранение.
  expect(refundOf('generator', 2)).toBe(225)
  const copy = createSim(throughJson(sim.save()))
  expect(levelOf(copy.world, plant)).toBe(2)
  expect(economyOf(copy, 1).produced).toBe(15)
})

test('без готового в сети здания и без кредитов улучшение не заказать; резерв хранилища не трогают', () => {
  const { sim, buildings: [plant], store, stash, builder } = base(['generator'])
  expect(upgradeLack(sim, 1, plant)).toBe('materials')
  upgrade(sim, plant, builder)
  sim.advance(TICK)
  expect(sim.world.has(plant, Upgrade)).toBe(false)

  stash({ blocks: 12 })
  expect(upgradeLack(sim, 1, plant)).toBeUndefined()
  sim.world.get(store('blocks'), Inventory)!.reserve = 5
  expect(upgradeLack(sim, 1, plant)).toBe('materials')
  sim.world.get(store('blocks'), Inventory)!.reserve = 0

  addCredits(sim, 1, 100 - creditsOf(sim, 1))
  expect(upgradeLack(sim, 1, plant)).toBe('credits')
  upgrade(sim, plant, builder)
  sim.advance(TICK)
  expect(sim.world.has(plant, Upgrade)).toBe(false)
  expect(stockOf(sim, 1).items.blocks).toBe(12)
  // Главное здание, заводы и турели не улучшают.
  expect(isUpgradable(sim, 1, plant)).toBe(true)
  for (const [entity, building] of sim.world.query(Building)) if (building.type === 'command') expect(isUpgradable(sim, 1, entity)).toBe(false)
})

test('электростанцию без трубы улучшают с готового её зоны: энергосеть та же, а дальнюю — нет', () => {
  const { sim, stash, builder } = base([])
  let core: Entity | undefined
  for (const [entity, building] of sim.world.query(Building)) if (building.type === 'command') core = entity
  const at = sim.world.get(core!, Position)!
  // Под главным зданием, без трубы: своя сеть из одного здания, но круг главного здания её задевает.
  const plant = placeBuilding(sim.world, 'generator', at.x, at.y + 4, 1)
  stash({ blocks: 12 })
  expect(upgradeLack(sim, 1, plant)).toBeUndefined()
  upgrade(sim, plant, builder)
  sim.advance(TICK)
  expect(sim.world.has(plant, Upgrade)).toBe(true)
  expect(stockOf(sim, 1).items.blocks).toBe(2)
  // Отмена возвращает готовое в хранилища зоны.
  sim.send(1, { type: 'cancelUpgrade', building: plant })
  sim.advance(TICK)
  expect(stockOf(sim, 1).items.blocks).toBe(12)

  // Станция вдали от базы — в своей энергосети, готового там нет.
  let far: Entity | undefined
  for (let dy = 40; dy < 200 && far === undefined; dy++) if (canPlace(sim, 'generator', at.x, at.y + dy)) far = placeBuilding(sim.world, 'generator', at.x, at.y + dy, 1)
  expect(upgradeLack(sim, 1, far!)).toBe('materials')
})

test('отмена улучшения возвращает кредиты и готовое; разбор отменяет его сам', () => {
  const { sim, buildings: [plant, other], stash, builder } = base(['generator', 'generator'])
  stash({ blocks: 20 })
  const credits = creditsOf(sim, 1)
  sim.send(1, { type: 'upgrade', building: plant, builders: [] })
  sim.send(1, { type: 'upgrade', building: other, builders: [] })
  sim.advance(TICK)
  expect(stockOf(sim, 1).items.blocks ?? 0).toBe(0)
  expect(credits - creditsOf(sim, 1)).toBe(300)

  // Щелчок строителем по улучшаемому зданию — приказ улучшать его.
  const at = sim.world.get(plant, Position)!
  expect(resolveOrder(sim, 1, [builder], { x: at.x + 0.5, y: at.y + 0.5 })).toEqual([{ type: 'assist', units: [builder], site: plant }])

  sim.send(1, { type: 'cancelUpgrade', building: plant })
  sim.advance(TICK)
  expect(sim.world.has(plant, Upgrade)).toBe(false)
  expect(stockOf(sim, 1).items.blocks).toBe(10)
  expect(credits - creditsOf(sim, 1)).toBe(150)

  sim.send(1, { type: 'demolish', building: other, builders: [builder] })
  sim.advance(TICK)
  expect(sim.world.has(other, Upgrade)).toBe(false)
  expect(sim.world.get(other, Site)?.demolish).toBe(true)
  expect(stockOf(sim, 1).items.blocks).toBe(20)
  expect(creditsOf(sim, 1)).toBe(credits)
  expect(levelOf(sim.world, other)).toBe(1)
})

test('космопорт до третьего уровня: выше — ещё и компоненты, трюм вдвое больше, рейс вдвое короче, дальше не поднять', () => {
  const { sim, buildings: [, port], stash, builder } = base(['generator', 'spaceport'])
  expect(upgradeCost('spaceport', 2)).toEqual({ credits: 450, materials: { blocks: 30, parts: 8 } })
  stash({ blocks: 45 })
  // Заказы без строителя в списке: свободный рядом берётся за улучшение сам.
  void builder
  sim.send(1, { type: 'upgrade', building: port, builders: [] })
  until(sim, () => levelOf(sim.world, port) === 2)
  expect(sim.world.get(port, Inventory)!.capacity).toBe(BUILDINGS.spaceport.inventory! * 1.5)
  // Блоков на третий уровень хватает, компонентов нет.
  expect(upgradeLack(sim, 1, port)).toBe('materials')
  stash({ parts: 8 })
  sim.send(1, { type: 'upgrade', building: port, builders: [] })
  until(sim, () => levelOf(sim.world, port) === MAX_LEVEL)
  expect(stockOf(sim, 1).items.parts ?? 0).toBe(0)
  expect(sim.world.get(port, Inventory)!.capacity).toBe(BUILDINGS.spaceport.inventory! * 2)
  expect(isUpgradable(sim, 1, port)).toBe(false)
  sim.send(1, { type: 'upgrade', building: port, builders: [] })
  sim.advance(TICK)
  expect(sim.world.has(port, Upgrade)).toBe(false)

  sim.send(1, { type: 'buy', port, resource: 'metal', amount: 10 })
  sim.advance(TICK)
  expect(sim.world.get(port, Trade)!.total).toBe(Math.round(BUY_SECONDS / 2 / TICK))
})

test('уровень ускоряет переработку и добычу и расширяет хранилище', () => {
  const { sim, buildings: [, smelter], store, stash, builder } = base(['generator', 'smelter'])
  // Переработка второго уровня берёт руду в полтора раза быстрее.
  sim.world.get(smelter, Building)!.level = 2
  sim.world.get(smelter, Inventory)!.items.metalOre = 20
  seconds(sim, 2)
  expect(good(sim, smelter, 'metalOre')).toBeCloseTo(20 - REFINE_RATE * levelFactor(2) * 2, 5)

  // Хранилище поднимают по-настоящему: ёмкость растёт, груз на месте.
  const yard = store('metal')
  stash({ blocks: 10, metal: 100 })
  upgrade(sim, yard, builder)
  until(sim, () => levelOf(sim.world, yard) === 2)
  expect(sim.world.get(yard, Inventory)!.capacity).toBe(BUILDINGS.metalYard.inventory! * 1.5)
  expect(good(sim, yard, 'metal')).toBeGreaterThanOrEqual(100)

  // Шахта: добыча с месторождения — по уровню.
  const mined = (level: number) => {
    const world = createSim(options)
    for (let cellY = -5; cellY < 5; cellY++) {
      for (let cellX = -5; cellX < 5; cellX++) {
        const spot = depositIn(world, cellX, cellY)
        if (spot?.kind !== 'metal') continue
        const mine = placeBuilding(world.world, 'mine', spot.x, spot.y, 1)
        world.world.get(mine, Building)!.level = level
        seconds(world, 10)
        return good(world, mine, 'metalOre')
      }
    }
    throw new Error('В мире не нашлось месторождения')
  }
  expect(mined(1)).toBeCloseTo(DEPOSIT_KINDS.metal.rate * 10, 5)
  expect(mined(3)).toBeCloseTo(DEPOSIT_KINDS.metal.rate * 2 * 10, 5)
})

test('группа улучшений расходует общий запас стройблоков только один раз', () => {
  const sim = createSim({ generator: DEFAULT_CONFIG, size: 128, rules: { techTree: false } })
  addCredits(sim, 1, 5000)
  placeBuilding(sim.world, 'command', 0, 0, 1)
  const store = placeBuilding(sim.world, 'blockYard', 4, 0, 1)
  const scene = createScene(sim, 1, DEFAULT_SETTINGS)
  for (const x of [0, 4]) scene.selection.add(placeBuilding(sim.world, 'generator', x, 4, 1))
  const stock = sim.world.get(store, Inventory)!
  stock.items.blocks = 10
  expect(readHud(scene).level?.next?.lack).toBe('materials')
  stock.items.blocks = 20
  expect(readHud(scene).level?.next?.lack).toBeNull()
})
