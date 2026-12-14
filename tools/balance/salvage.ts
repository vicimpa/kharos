import assert from 'node:assert/strict'
import { DEFAULT_CONFIG } from '@kharos/engine/terrain'
import { createSim } from '@kharos/sim'
import { placeBuilding } from '@kharos/sim/base'
import { Burst, Drop, Flight, Inventory, Position } from '@kharos/sim/components'
import { amountOf } from '@kharos/sim/economy'
import { SCRAP_SECONDS } from '@kharos/sim/logistics'
import { spawnUnit } from '@kharos/sim/units'

// Открытое поле. При ручном сборе следующий щелчок приходится на первый тик после разгрузки.
const sites = [[14, 0], [17, 3], [18, -3], [21, 2], [23, -2]] as const

function collect(type: 'truck' | 'airTruck', count: number, area: boolean) {
  const sim = createSim({ size: 96, fog: false, generator: { ...DEFAULT_CONFIG, blank: true }, rules: { techTree: false, protection: 0 } })
  try {
    const { world, time } = sim
    const yard = placeBuilding(world, 'metalYard', -18, 0, 1)
    const stock = world.get(yard, Inventory)!
    const units = Array.from({ length: count }, (_, i) => spawnUnit(sim, type, 1, -14, 2 * i))
    const positions = units.map(id => world.get(id, Position)!)
    const flight = world.get(units[0], Flight)
    for (const [x, y] of sites) {
      spawnUnit(sim, 'tank', 2, x, y)
      world.spawn(Position({ x: x + 0.5, y: y + 0.5 }), Burst({ damage: 3000, radius: 1.2, core: 1.2 }))
    }
    sim.advance(time.step)
    assert.equal(world.count(Drop), sites.length)
    let orders = 0
    let distance = 0
    let first = 0
    let total = 0
    for (const [, , inv] of world.query(Drop, Inventory)) total += amountOf(inv, 'metal')
    const delivered = () => amountOf(stock, 'metal')
    const start = time.tick
    const charge = flight?.seconds ?? 0
    while (time.tick - start < SCRAP_SECONDS / time.step && delivered() < total - 1e-6) {
      if (area && !orders) {
        sim.send(1, { type: 'salvage', units, x: 18, y: 0 })
        orders++
      } else if (!area && orders < sites.length && delivered() >= orders * total / sites.length - 1e-6) {
        const [x, y] = sites[orders++]
        sim.send(1, { type: 'order', units, x: x + 0.5, y: y + 0.5 })
      }
      const before = positions.map(({ x, y }) => ({ x, y }))
      sim.advance(time.step)
      for (const [i, at] of positions.entries()) distance += Math.hypot(at.x - before[i].x, at.y - before[i].y)
      if (!first && delivered()) first = time.tick - start
    }
    const duration = (time.tick - start) * time.step
    assert.ok(Math.abs(delivered() - total) < 1e-6, `${type} × ${count}: на складе ${delivered()} из ${total}`)
    assert.equal(world.count(Drop), 0)
    return {
      транспорт: `${type} × ${count}`, сбор: area ? 'район' : 'вручную', приказов: orders,
      металл: total, 'первая сдача, с': +(first * time.step).toFixed(2), 'весь груз, с': +duration.toFixed(2),
      'общий путь': +distance.toFixed(1), 'заряд, с': +(charge - (flight?.seconds ?? 0)).toFixed(2),
    }
  } finally { sim.destroy() }
}

export function runSalvage() {
  console.table([collect('truck', 1, false), collect('truck', 1, true), collect('truck', 2, true), collect('airTruck', 1, true)])
}
