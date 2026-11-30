import { CHUNK_SIZE, TILE_BYTES } from './terrainTile'

/** Прямоугольник чанков: левый верхний чанк и размер, в чанках. */
export interface LandArea {
  left: number
  top: number
  width: number
  height: number
}

/** Чанки, покрывающие прямоугольник тайлов [left, right) × [top, bottom). */
export function areaOf({ left, top, right, bottom }: { left: number; top: number; right: number; bottom: number }): LandArea {
  const fromX = Math.floor(left / CHUNK_SIZE)
  const fromY = Math.floor(top / CHUNK_SIZE)
  return { left: fromX, top: fromY, width: Math.ceil(right / CHUNK_SIZE) - fromX, height: Math.ceil(bottom / CHUNK_SIZE) - fromY }
}

/** Номер чанка в области или -1, если чанк вне её. */
export function chunkIndex(area: LandArea | null, chunkX: number, chunkY: number) {
  if (!area) return -1
  const x = chunkX - area.left
  const y = chunkY - area.top
  return x >= 0 && y >= 0 && x < area.width && y < area.height ? y * area.width + x : -1
}

export function tileOffset(x: number, y: number, chunkX: number, chunkY: number) {
  const localX = x - chunkX * CHUNK_SIZE
  const localY = y - chunkY * CHUNK_SIZE
  return (localY * CHUNK_SIZE + localX) * TILE_BYTES
}
