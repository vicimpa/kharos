import assert from 'node:assert/strict'
import { isPassableAt, type Land, setPeakTile } from '@kharos/engine/terrain'

// Обычный setTile пропускает горы. Проверяем каждую клетку преграды перед измерением обхода.
export function ridgeTile(land: Land, x: number, y: number) {
  setPeakTile(land, x, y, 0, x + 0.5, y + 0.5, 1)
  assert.ok(!isPassableAt(land, x, y, false))
}
