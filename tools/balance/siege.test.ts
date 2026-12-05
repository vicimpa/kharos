import { expect, test } from 'bun:test'
import { UNITS, type UnitType } from '@kharos/sim/units'
import { assault } from './siege'

test('стоимость потерь при осаде соответствует составу смешанного отряда', () => {
  const units: UnitType[] = ['artillery', 'artillery', 'artillery', 'buggy', 'buggy', 'buggy', 'buggy']
  const result = assault({ name: 'Эскорт', units }, 'bare')
  expect(result.deployed).toBe(units.length)
  expect(result.cost).toBe(3 * UNITS.artillery.cost + 4 * UNITS.buggy.cost)
  const possible: number[] = []
  for (let artillery = 0; artillery <= 3; artillery++) {
    const buggies = result.lostUnits - artillery
    if (buggies >= 0 && buggies <= 4) possible.push(artillery * UNITS.artillery.cost + buggies * UNITS.buggy.cost)
  }
  expect(possible).toContain(result.lost)
})
