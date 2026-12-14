import assert from 'node:assert/strict'
import { DEFAULT_CONFIG } from '@kharos/engine/terrain'
import { createSim } from '@kharos/sim'
import { placeBuilding } from '@kharos/sim/base'
import { Flight, Inventory, Position } from '@kharos/sim/components'
import { amountOf, put } from '@kharos/sim/economy'
import { spawnUnit } from '@kharos/sim/units'

// Два дрона начинают на одном рубеже. Сравниваем присутствие на нём, включая простой и перелёты.
function patrolTrial(support: 'base' | 'stock' | 'truck' | 'manual', rear: number) {
  const sim = createSim({ size: 96, fog: false, generator: { ...DEFAULT_CONFIG, blank: true }, rules: { techTree: false } })
  try {
    const { world, time } = sim
    placeBuilding(world, 'command', rear - 6, 0, 1)
    placeBuilding(world, 'generator', rear - 3, 0, 1)
    const charger = placeBuilding(world, 'charger', rear, 0, 1)
    const store = world.get(charger, Inventory)!
    put(store, 'batteries', 30)
    const tender = support === 'base' ? undefined : spawnUnit(sim, 'airTender', 1, 28, 0)
    const bay = tender && world.get(tender, Inventory)
    if (bay) put(bay, 'batteries', 2)
    if (support === 'manual' && tender) sim.send(1, { type: 'autoSupply', units: [tender], resource: 'batteries', on: false })
    const truck = support === 'truck' || support === 'manual' ? spawnUnit(sim, 'truck', 1, rear, -2) : undefined
    const drones = [-1, 1].map(side => {
      const id = spawnUnit(sim, 'drone', 1, 30, side * 10)
      sim.send(1, { type: 'patrol', units: [id], points: [30, -side * 10] })
      return id
    })
    let patrol = 0
    let field = 0
    let base = 0
    let used = 0
    const duration = 300
    const ticks = Math.round(duration / time.step)
    for (let tick = 0; tick < ticks; tick++) {
      const before = bay && amountOf(bay, 'batteries')
      sim.advance(time.step)
      if (bay) used += Math.max(0, before! - amountOf(bay, 'batteries'))
      for (const id of drones) {
        const flight = world.get(id, Flight)!
        if (flight.phase === 'flying' && world.get(id, Position)!.x >= 25) patrol++
        if (flight.phase === 'servicing') {
          if (flight.station === tender) field++
          else base++
        }
      }
    }
    const delivered = 30 - amountOf(store, 'batteries') - (truck ? amountOf(world.get(truck, Inventory)!, 'batteries') : 0)
    if (bay) assert.ok(Math.abs(delivered + 2 - used - amountOf(bay, 'batteries')) < 1e-6)
    return {
      support, rear, duration, coverage: Math.round(patrol * 1000 / ticks / drones.length) / 10,
      fieldSeconds: Math.round(field * time.step), baseSeconds: Math.round(base * time.step),
      cellsSpent: +used.toFixed(2), delivered: +delivered.toFixed(2),
    }
  } finally { sim.destroy() }
}

export function runFieldService() {
  for (const rear of [-30, 18]) {
    const [base, stock, truck] = (['base', 'stock', 'truck'] as const).map(support => patrolTrial(support, rear))
    for (const trial of [base, stock, truck]) console.log(JSON.stringify(trial))
    assert.ok(stock.cellsSpent <= 2 + 1e-6)
    if (rear < 0) {
      assert.ok(truck.delivered > 0 && truck.cellsSpent > 2)
      assert.ok(truck.coverage > base.coverage)
    } else {
      const manual = patrolTrial('manual', rear)
      console.log(JSON.stringify(manual))
      assert.equal(truck.cellsSpent, 0)
      assert.equal(manual.delivered, 0)
      assert.equal(manual.coverage, truck.coverage)
    }
  }
}
