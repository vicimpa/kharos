import { DEFAULT_CONFIG } from '@kharos/engine/terrain'
import { createSim, TICKS_PER_SECOND } from '@kharos/sim'
import { BUILDINGS, UNDERGROUND_REACH, placeBuilding } from '@kharos/sim/base'
import { Inventory, Position } from '@kharos/sim/components'
import { addCredits, amountOf } from '@kharos/sim/economy'
import { ROAD_COST, paveCode } from '@kharos/sim/terrain'
import { UNITS, spawnUnit } from '@kharos/sim/units'
import { printTable, round } from './report'

type Vehicle = 'truck' | 'heavyTruck' | 'airTruck' | 'airTransport'
type Layout = 'plain' | 'road' | 'detour' | 'pipe'

/** Пять минут непрерывного потока руды между станциями. На каждом тике источник восполняет
 * вывезенное, а получатель расходует всё доставленное. Цены не включают общие станции и материалы. */
function measure(distance: number, layout: Layout, fleet: Vehicle[]) {
  const sim = createSim({ size: 256, fog: false, generator: { ...DEFAULT_CONFIG, blank: true } })
  try {
    const { world } = sim
    addCredits(sim, 1, 10000)
    placeBuilding(world, 'command', -7, -3, 1)
    const from = placeBuilding(world, 'requestStation', -2, 0, 1)
    const to = placeBuilding(world, 'requestStation', distance + 1, 0, 1)
    let cost = 0
    if (layout === 'pipe') {
      for (let x = 0; x <= distance; x += UNDERGROUND_REACH) {
        placeBuilding(world, 'well', x, 0, 1)
        cost += BUILDINGS.well.cost
      }
    }
    if (layout === 'road') {
      // Две полосы для бонуса дороги у крупных колёсных машин.
      for (let x = -2; x <= distance + 2; x++) for (const y of [2, 3]) {
        sim.paving.lay(x, y, paveCode('road', 1))
        cost += ROAD_COST
      }
    }
    if (layout === 'detour') {
      for (let y = -40; y <= 40; y++) placeBuilding(world, 'wall', distance / 2, y, 1)
    }
    const trucks = fleet.map((type, i) => {
      cost += UNITS[type].cost
      return spawnUnit(sim, type, 1, -1.5 + i, 2.5)
    })
    sim.send(1, { type: 'linkSupply', from, to, trucks })
    const source = world.get(from, Inventory)!
    const target = world.get(to, Inventory)!
    const vehicles = trucks.map(id => {
      const pos = world.get(id, Position)!
      return { id, x: pos.x, y: pos.y }
    })
    let first = 0, hundred = 0, total = 0, traveled = 0, empty = 0
    for (let tick = 1; tick <= 300 * TICKS_PER_SECOND; tick++) {
      source.items.metalOre = source.capacity
      sim.advance(sim.time.step)
      total += amountOf(target, 'metalOre')
      target.items.metalOre = 0
      if (!first && total >= 10 - 1e-6) first = round(tick / TICKS_PER_SECOND)
      if (!hundred && total >= 100 - 1e-6) hundred = round(tick / TICKS_PER_SECOND)
      for (const vehicle of vehicles) {
        const { x, y } = world.get(vehicle.id, Position)!
        const step = Math.hypot(x - vehicle.x, y - vehicle.y)
        traveled += step
        if (!amountOf(world.get(vehicle.id, Inventory)!, 'metalOre')) empty += step
        vehicle.x = x
        vehicle.y = y
      }
    }
    if (!total) throw new Error(`Нет поставок за пять минут, линия ${distance}, ${layout}, ${fleet.join(', ')}`)
    return [distance, cost, first || '—', hundred || '—', round(total), traveled ? round(100 * empty / traveled, 1) : '—']
  } finally { sim.destroy() }
}

export function printFreight() {
  const lines: [string, Layout, Vehicle[]][] = [
    ['Колодцы', 'pipe', []],
    ['Грузовик', 'plain', ['truck']],
    ['Два грузовика', 'plain', ['truck', 'truck']],
    ['Большой грузовик', 'plain', ['heavyTruck']],
    ['Два грузовика по дороге', 'road', ['truck', 'truck']],
    ['Большой по дороге', 'road', ['heavyTruck']],
    ['Летающий грузовик', 'plain', ['airTruck']],
    ['Транспортный самолёт', 'plain', ['airTransport']],
  ]
  console.log('Руда между станциями. Время до 10 и 100 единиц в секундах, объём за пять минут и доля пустого пробега.')
  const rows = [10, 60, 120].flatMap(distance => lines.map(([name, layout, fleet]) => [name, ...measure(distance, layout, fleet)]))
  rows.push(['Большой в объезд', ...measure(60, 'detour', ['heavyTruck'])])
  rows.push(['Самолёт над преградой', ...measure(60, 'detour', ['airTransport'])])
  printTable(['Поставка', 'Тайлы', 'Цена', '10', '100', '5 минут', 'Пусто, %'], rows, 26)
}
