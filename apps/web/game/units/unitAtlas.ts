import { TURN, TURRET_TYPES, UNIT_TYPES, type TurretType, type UnitType } from '@kharos/sim'
import type { PackedAtlas, Sprite } from '../../render/atlas'
import type { Pixmap } from '../../render/pixmap'
import { GAIT_PHASES, MASK_TEAM, TURRET_ART, TURRET_FRAME, UNIT_ART, UNIT_DIRECTIONS, UNIT_FRAME, UNIT_GAITS } from './unitArt'

/** Номера первых кадров. За каждым идут все направления, а у юнита затем и следующие фазы шага. */
interface Sheets {
  units: Record<UnitType, number>
  turrets: Record<TurretType, number>
}

export interface UnitsArt {
  atlas: PackedAtlas
  sheets: Sheets
}

/** Нумерацию кадров получает проход вместе с атласом, в том числе после передачи из воркера. */
export function unitsSprites(): { sprites: Sprite[]; sheets: Sheets } {
  const sprites: Sprite[] = []
  const units = {} as Record<UnitType, number>
  const turrets = {} as Record<TurretType, number>
  const sheet = (frame: number, draw: (image: Pixmap, angle: number) => void) => {
    for (let direction = 0; direction < UNIT_DIRECTIONS; direction++) {
      sprites.push({
        width: frame,
        height: frame,
        draw(image) {
          image.originX = image.originY = frame / 2
          draw(image, (direction / UNIT_DIRECTIONS) * TURN)
        },
      })
    }
  }
  for (const type of UNIT_TYPES) {
    units[type] = sprites.length
    const phases = UNIT_GAITS[type] === 'air' ? 1 : GAIT_PHASES
    for (let phase = 0; phase < phases; phase++) {
      sheet(UNIT_FRAME, (image, angle) => UNIT_ART[type](image, angle, MASK_TEAM, phase))
    }
  }
  for (const type of TURRET_TYPES) {
    turrets[type] = sprites.length
    sheet(TURRET_FRAME, (image, angle) => TURRET_ART[type](image, angle, MASK_TEAM, 0))
  }
  return { sprites, sheets: { units, turrets } }
}
