import type { Entity } from '@kharos/engine/ecs'
import type { GameView } from '@kharos/sim'
import { buildingSpec } from '@kharos/sim/base'
import { Building, Position } from '@kharos/sim/components'
import type { Scene } from '../scene'
import type { SoundName } from '../../audio/bank/catalog'

export type SoundScene = Pick<Scene, 'player' | 'camera' | 'sim'> & {
  session?: Pick<NonNullable<Scene['session']>, 'chat'>
}
/** Как далеко за краем экрана слышен обычный источник, в долях полуширины экрана. */
export const HEARING = 0.6
export const NOTICE_VOLUME = 0.4

export interface SoundOutput {
  play(name: SoundName, x: number, y: number, reach?: number, volume?: number): void
  notice(name: SoundName, volume?: number): void
}

export function soundCenter(sim: GameView, entity: Entity) {
  const position = sim.world.get(entity, Position)!
  const building = sim.world.get(entity, Building)
  if (!building) return position
  const spec = buildingSpec(building.type)
  return { x: position.x + spec.width / 2, y: position.y + spec.height / 2 }
}

/** Издалека слышно тише: при таком масштабе (пикселей на тайл) громкость полная, при вдвое меньшем — вдвое тише. */
const NEAR_ZOOM = 32

/**
 * Насколько слышно то, что в (x, y): 1 — на экране вблизи, 0 — далеко за краем или с большой высоты. За краем экрана
 * звук стихает на расстоянии reach, в долях полуширины экрана.
 */
export function nearness(scene: Pick<Scene, 'camera'>, x: number, y: number, reach: number) {
  const { camera } = scene
  const halfWidth = camera.width / 2 / camera.zoom
  const halfHeight = camera.height / 2 / camera.zoom
  const outside = Math.max(0, Math.abs(x - camera.x) - halfWidth, Math.abs(y - camera.y) - halfHeight)
  return Math.max(0, 1 - outside / (halfWidth * reach)) * Math.min(1, camera.zoom / NEAR_ZOOM)
}

/** В какой стороне (x, y): -1 — у левого края экрана, 1 — у правого, дальше — за ними. */
export function sideOf(scene: Pick<Scene, 'camera'>, x: number) {
  const { camera } = scene
  return (x - camera.x) / (camera.width / 2 / camera.zoom)
}
