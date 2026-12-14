import { DEFAULT_CONFIG } from '@kharos/engine/terrain'
import { expect, test } from 'bun:test'
import { lacksOf, runningLow } from '@kharos/web/render/overlays/lacks'
import { createSim } from '@kharos/sim'
import { BUILDINGS, type BuildingType, canPlace, placeBuilding } from '@kharos/sim/base'
import { Assembly, Inventory, Owner, Position, Site } from '@kharos/sim/components'
import { addCredits, grantResearch } from '@kharos/sim/economy'
import { UNITS } from '@kharos/sim/units'
import { seconds } from '../../fixtures/time'

const options = { generator: DEFAULT_CONFIG, size: 1024 }

/** Главное здание, электростанция и здания из списка в ряд, под общей трубой. */
function base(types: BuildingType[]) {
  const sim = createSim(options)
  addCredits(sim, 1, 10000)
  grantResearch(sim, 1)
  const layout: [BuildingType, number][] = [['command', 0], ['generator', 4]]
  let at = 7
  for (const type of types) {
    layout.push([type, at])
    at += BUILDINGS[type].width + 1
  }
  for (let y = -100; y < 100; y++) {
    for (let x = -100; x < 100; x++) {
      const piped = Array.from({ length: at }, (_, dx) => canPlace(sim, 'pipe', x + dx, y - 1)).every(Boolean)
      if (!piped || !layout.every(([type, dx]) => canPlace(sim, type, x + dx, y))) continue
      const buildings = layout.map(([type, dx]) => placeBuilding(sim.world, type, x + dx, y, 1))
      for (let dx = 0; dx < at; dx++) placeBuilding(sim.world, 'pipe', x + dx, y - 1, 1)
      return { sim, buildings: buildings.slice(2) }
    }
  }
  throw new Error('Не нашлось места')
}

test('знак нехватки: завод с заказом без материалов ждёт первый недостающий груз; без заказа и выключенный — не ждут', () => {
  const { sim, buildings: [factory, plant] } = base(['factory', 'blockPlant'])
  seconds(sim, 0.5)
  // Заказа нет — заводу ничего не нужно; цех выключен с постройки.
  expect(lacksOf(sim, 1).size).toBe(0)

  const [material] = Object.keys(UNITS.buggy.materials!)
  sim.send(1, { type: 'produce', producer: factory, unit: 'buggy' })
  seconds(sim, 0.5)
  expect(lacksOf(sim, 1).get(factory)).toBe(material as never)
  // Чужому игроку о наших складах судить не по чему.
  expect(lacksOf(sim, 2).size).toBe(0)

  // Привезли — завод взялся за заказ и больше ничего не ждёт.
  sim.world.get(factory, Inventory)!.items = { ...UNITS.buggy.materials }
  seconds(sim, 0.5)
  expect(lacksOf(sim, 1).has(factory)).toBe(false)

  // Включённый цех без сырья ждёт первое сырьё рецепта; выключенный — нет.
  sim.send(1, { type: 'work', building: plant, on: true })
  seconds(sim, 0.5)
  expect(sim.world.get(plant, Assembly)!.on).toBe(true)
  expect(lacksOf(sim, 1).has(plant)).toBe(true)
  sim.send(1, { type: 'work', building: plant, on: false })
  seconds(sim, 0.5)
  expect(lacksOf(sim, 1).has(plant)).toBe(false)
})

test('знак нехватки: своя стройка без кредитов ждёт кредитов, разбор — нет', () => {
  const sim = createSim(options)
  const site = sim.world.spawn(Position({ x: 0, y: 0 }), Site({ type: 'wall' }), Owner({ player: 1 }))
  expect(lacksOf(sim, 1).get(site)).toBe('credits')
  expect(lacksOf(sim, 2).size).toBe(0)
  addCredits(sim, 1, 100)
  expect(lacksOf(sim, 1).has(site)).toBe(false)
  addCredits(sim, 1, -100)
  sim.world.set(site, Site, { demolish: true })
  expect(lacksOf(sim, 1).has(site)).toBe(false)
})

test('знак нехватки у турели и реактора: пустые — яркий, запас меньше четверти — бледный, полные — без знака', () => {
  // Без тика: иначе грузовики и трубы успели бы подвезти.
  const { sim, buildings: [empty, low, full, cannon, reactor] } = base(['turret', 'turret', 'turret', 'cannonTurret', 'reactor'])
  const ammo = (entity: number, amount: number) => void (sim.world.get(entity as never, Inventory)!.items.ammo = amount)
  ammo(empty, 0)
  ammo(low, 20)
  ammo(full, 120)
  // Пушке нужно 8 на выстрел: с 5 она уже молчит.
  ammo(cannon, 5)
  sim.world.get(reactor, Inventory)!.items.rods = 0
  const lacks = lacksOf(sim, 1)
  const short = runningLow(sim, 1)
  expect(lacks.get(empty)).toBe('ammo')
  expect(lacks.get(cannon)).toBe('ammo')
  expect(lacks.get(reactor)).toBe('rods')
  expect(lacks.has(low)).toBe(false)
  expect(short.get(low)).toBe('ammo')
  expect(short.has(empty)).toBe(false)
  expect(lacks.has(full) || short.has(full)).toBe(false)
})

test('авиазаправка предупреждает о малом остатке керосина только своего игрока', () => {
  const { sim, buildings: [pad] } = base(['fuelPad'])
  try {
    expect(lacksOf(sim, 1).get(pad)).toBe('kerosene')
    expect(lacksOf(sim, 2).has(pad)).toBe(false)
    const inventory = sim.world.get(pad, Inventory)!
    inventory.items.kerosene = 0.5
    expect(lacksOf(sim, 1).has(pad)).toBe(false)
    expect(runningLow(sim, 1).get(pad)).toBe('kerosene')
    expect(runningLow(sim, 2).has(pad)).toBe(false)
    inventory.items.kerosene = 16
    expect(runningLow(sim, 1).has(pad)).toBe(false)
  } finally { sim.destroy() }
})
