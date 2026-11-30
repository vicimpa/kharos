import { expect, test } from 'bun:test'
import { UNITS } from '@kharos/sim/data/units'
import { BUILDINGS } from '@kharos/sim/data/buildings'
import { WEAPONS } from '@kharos/sim/data/weapons'
import { TURRETS } from '@kharos/sim/data/turrets'
import { RESOURCE_SPECS } from '@kharos/sim/data/resources'
import { ORE_SPECS } from '@kharos/sim/data/ores'
import { PRODUCT_SPECS } from '@kharos/sim/data/products'
import { RESEARCH } from '@kharos/sim/data/research'
import { DEPOSIT_KINDS } from '@kharos/sim/data/deposits'
import { rewards } from '@kharos/sim/data/rewards'
import { layers } from '@kharos/sim/data/layers'
import { PIPE_REACH } from '@kharos/sim/buildings'
import { stockedFor } from '@kharos/sim/resources'

test('все числовые параметры каталогов конечны', () => {
  function check(value: unknown, path: string) {
    if (typeof value === 'number') expect(Number.isFinite(value), path).toBe(true)
    else if (value && typeof value === 'object')
      for (const [key, item] of Object.entries(value)) check(item, path + '.' + key)
  }
  check({ UNITS, BUILDINGS, WEAPONS, TURRETS, RESOURCE_SPECS, ORE_SPECS, PRODUCT_SPECS, RESEARCH, DEPOSIT_KINDS, rewards, layers }, 'catalog')
})

test('переработка, цеха, хранилища и турели с патронами держат правила своего рода', () => {
  for (const [type, spec] of Object.entries(BUILDINGS)) {
    if (spec.refines) {
      // Склад переработки — два места по 30: под руду и под готовое.
      const resource = ORE_SPECS[spec.refines].resource
      expect([type, spec.accepts, spec.limits, spec.inventory]).toEqual([type, [spec.refines, resource], { [spec.refines]: 30, [resource]: 30 }, 60])
    }
    if (spec.assembles) {
      // Цех держит сырьё на четыре сборки и 30 готового.
      const limits = { ...stockedFor(spec.assembles), [spec.assembles]: 30 }
      expect(spec.limits, type).toEqual(limits)
      expect(Object.keys(limits), type).toEqual([...(spec.accepts ?? [])])
      expect(spec.inventory, type).toBe(Object.values(limits).reduce((sum, amount) => sum + amount!, 0))
    }
    if (spec.stores) expect([type, spec.accepts?.length]).toEqual([type, 1])
    if (spec.pipe) expect([type, spec.expand]).toEqual([type, PIPE_REACH])
    if (spec.ammo) expect([type, spec.inventory, spec.accepts]).toEqual([type, 120, ['ammo']])
  }
})

test('места в меню строителя не повторяются; у каждого ресурса — своя руда', () => {
  const menu = Object.values(BUILDINGS).flatMap(spec => spec.menu === undefined ? [] : [spec.menu])
  expect(new Set(menu).size).toBe(menu.length)
  expect(Object.keys(RESOURCE_SPECS).sort()).toEqual(Object.values(ORE_SPECS).map(({ resource }) => resource).sort())
})

test('коды месторождений последовательны, а доли каждого биома дают в сумме единицу', () => {
  const codes = Object.values(DEPOSIT_KINDS).map(kind => kind.code).sort((a, b) => a - b)
  expect(codes).toEqual(codes.map((_, index) => index))
  for (const biome of ['erg', 'saltFlats', 'redWastes', 'marsh'] as const)
    expect(Object.values(DEPOSIT_KINDS).reduce((sum, { biomes }) => sum + biomes[biome], 0)).toBeCloseTo(1, 9)
})
