import { DEFAULT_CONFIG } from '@kharos/engine/terrain'
import { createSim, TICKS_PER_SECOND } from '@kharos/sim'
import { BUILDINGS, UNDERGROUND_REACH, placeBuilding } from '@kharos/sim/base'
import { Batch, Inventory } from '@kharos/sim/components'
import { addCredits, amountOf } from '@kharos/sim/economy'
import { ROAD_COST, paveCode } from '@kharos/sim/terrain'
import { UNITS, spawnUnit } from '@kharos/sim/units'
import { printTable, round } from './report'
import { printFreight } from './freight'

interface Line {
  trucks: number
  pipe?: boolean
  road?: boolean
  assigned?: boolean
}

/** Одинаковая площадка для замера и браузерной проверки. Длина между крайними колодцами. */
export function deliveryLine(distance: number, { trucks, pipe, road, assigned }: Line) {
  const sim = createSim({ size: 256, fog: false, generator: { ...DEFAULT_CONFIG, blank: true } })
  const { world } = sim
  addCredits(sim, 1, 10000)
  placeBuilding(world, 'command', -7, -3, 1)
  const yard = placeBuilding(world, 'metalYard', -3, 0, 1)
  const station = placeBuilding(world, 'requestStation', distance + 1, 0, 1)
  world.get(yard, Inventory)!.items.metal = 200
  let cost = trucks * UNITS.truck.cost
  if (pipe) {
    for (let x = 0; x <= distance; x += UNDERGROUND_REACH) {
      placeBuilding(world, 'well', x, 0, 1)
      cost += BUILDINGS.well.cost
    }
  }
  if (road) {
    for (let x = -1; x <= distance + 1; x++) {
      sim.paving.lay(x, 2, paveCode('road', 1))
      cost += ROAD_COST
    }
  }
  for (let i = 0; i < trucks; i++) {
    const truck = spawnUnit(sim, 'truck', 1, -1 - i, 2)
    if (assigned) sim.send(1, { type: 'serve', units: [truck], buildings: [station] })
  }
  return { sim, station, yard, cost }
}

function measure(distance: number, line: Line) {
  const { sim, station, cost } = deliveryLine(distance, line)
  try {
    sim.send(1, { type: 'want', buildings: [station], resource: 'metal', amount: 100 })
    let first = 0, half = 0, piped = 0
    for (let tick = 1; tick <= 300 * TICKS_PER_SECOND; tick++) {
      sim.advance(sim.time.step)
      for (const [, batch] of sim.world.query(Batch)) {
        if (batch.to === station && batch.sent === sim.time.tick - 1) piped += batch.amount
      }
      const stock = amountOf(sim.world.get(station, Inventory)!, 'metal')
      const now = round(tick / TICKS_PER_SECOND)
      if (!first && stock > 0) first = now
      if (!half && stock >= 50) half = now
      if (stock >= 100 - 1e-6) return [distance, cost, first, half, now, piped]
    }
    throw new Error('Станция не получила заказ за 5 минут')
  } finally { sim.destroy() }
}

/** Машина у старой станции. Заказ новой одинаковый, меняется только решение об оставшемся запасе. */
function relocation(release: boolean) {
  const { sim, station, yard } = deliveryLine(60, { trucks: 0 })
  try {
    const { world } = sim
    const old = placeBuilding(world, 'requestStation', 45, 0, 1)
    world.get(yard, Inventory)!.items.metal = 100
    world.get(old, Inventory)!.items.metal = 50
    spawnUnit(sim, 'truck', 1, 44, 2)
    sim.send(1, { type: 'want', buildings: [old], resource: 'metal', amount: 50 })
    sim.advance(sim.time.step)
    sim.send(1, { type: 'want', buildings: [station], resource: 'metal', amount: 20 })
    if (release) sim.send(1, { type: 'want', buildings: [old], resource: 'metal', amount: 30 })
    for (let tick = 1; tick <= 90 * TICKS_PER_SECOND; tick++) {
      sim.advance(sim.time.step)
      if (amountOf(world.get(station, Inventory)!, 'metal') >= 20 - 1e-6) {
        return [release ? 'Освободить 20' : 'Оставить 50', round(tick / TICKS_PER_SECOND),
          amountOf(world.get(old, Inventory)!, 'metal'), amountOf(world.get(yard, Inventory)!, 'metal')]
      }
    }
    throw new Error('Вторая станция не получила заказ за 90 секунд')
  } finally { sim.destroy() }
}

export function runDelivery() {
  const lines: Record<string, Line> = {
    'Труба': { trucks: 0, pipe: true },
    'Машина': { trucks: 1 },
    'Две машины и дорога': { trucks: 2, road: true },
    'Труба и машина': { trucks: 1, pipe: true },
    'То же с дорогой': { trucks: 1, pipe: true, road: true },
    'Труба и закреплённая машина': { trucks: 1, pipe: true, assigned: true },
  }
  console.log('100 металла. Цена линии без склада и станции. Время с момента заказа в секундах.')
  const rows = [1, 2, 4, 6, 9].flatMap(spans => Object.entries(lines).map(([name, line]) =>
    [name, ...measure(spans * UNDERGROUND_REACH, line)]))
  printTable(['Подвоз', 'Тайлы', 'Цена', 'Начало', '50', '100', 'Трубой'], rows, 29)
  console.log('Новой станции нужно 20 металла. Грузовик у старой станции, труб нет.')
  printTable(['Решение', 'Секунды', 'Старая', 'Склад'], [relocation(false), relocation(true)])
  printFreight()
}
