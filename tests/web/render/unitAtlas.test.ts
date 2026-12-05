import { expect, test } from 'bun:test'
import { TURN } from '@kharos/sim'
import { TURRET_TYPES } from '@kharos/sim/combat'
import { UNIT_TYPES } from '@kharos/sim/units'
import { unitsSprites } from '@kharos/web/render/units/atlas'
import {
  GAIT_PHASES, MASK_TEAM, TURRET_ART, TURRET_FRAME, UNIT_ART, UNIT_DIRECTIONS, UNIT_FRAME, UNIT_GAITS, type UnitArt,
} from '@kharos/web/render/units/art'
import { Pixmap } from '@kharos/web/render/art/pixmap'

test('по адресу вида, фазы шага и направления находится кадр его чертежа', () => {
  const { sprites, sheets } = unitsSprites()
  function check(first: number, draw: UnitArt, size: number, phases: number) {
    for (let phase = 0; phase < phases; phase++) {
      for (const direction of [0, UNIT_DIRECTIONS - 1]) {
        const sprite = sprites[first + phase * UNIT_DIRECTIONS + direction]
        const actual = new Pixmap(sprite.width, sprite.height)
        sprite.draw(actual)
        const expected = new Pixmap(size, size)
        expected.originX = expected.originY = size / 2
        draw(expected, TURN * direction / UNIT_DIRECTIONS, MASK_TEAM, phase)
        expect(actual.data).toEqual(expected.data)
      }
    }
  }
  for (const type of UNIT_TYPES) {
    check(sheets.units[type], UNIT_ART[type], UNIT_FRAME, UNIT_GAITS[type] === 'air' ? 1 : GAIT_PHASES)
  }
  for (const type of TURRET_TYPES) check(sheets.turrets[type], TURRET_ART[type], TURRET_FRAME, 1)
})
