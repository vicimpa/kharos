import { TILE_BYTES } from './tile'

export const CHUNK_SIZE = 32
export const TILES_PER_CHUNK = CHUNK_SIZE * CHUNK_SIZE

/** Координата чанка по координате точки в тайлах. Слева от нуля начинается чанк −1. */
export const chunkOf = (value: number) => Math.floor(value / CHUNK_SIZE)

// Размер чанка — степень двойки. Младшие биты дают местный индекс и для отрицательных координат.
const LOCAL_MASK = CHUNK_SIZE - 1
export const tileIndex = (x: number, y: number) =>
  (Math.floor(y) & LOCAL_MASK) * CHUNK_SIZE + (Math.floor(x) & LOCAL_MASK)

export const tileOffset = (x: number, y: number) => tileIndex(x, y) * TILE_BYTES

const AXIS_SIZE = 65536
const AXIS_OFFSET = AXIS_SIZE / 2

/** Две целые координаты от −32768 до 32767 в одном ключе карты. */
export const tileKey = (x: number, y: number) => (y + AXIS_OFFSET) * AXIS_SIZE + x + AXIS_OFFSET
export const keyTile = (key: number) => ({ x: key % AXIS_SIZE - AXIS_OFFSET, y: Math.floor(key / AXIS_SIZE) - AXIS_OFFSET })

/** Прямоугольник чанков: левый верхний чанк и размер, в чанках. */
export interface LandArea {
  left: number
  top: number
  width: number
  height: number
}

/** Чанки, покрывающие прямоугольник тайлов [left, right) × [top, bottom). */
export function areaOf({ left, top, right, bottom }: { left: number; top: number; right: number; bottom: number }): LandArea {
  const fromX = chunkOf(left)
  const fromY = chunkOf(top)
  return { left: fromX, top: fromY, width: Math.ceil(right / CHUNK_SIZE) - fromX, height: Math.ceil(bottom / CHUNK_SIZE) - fromY }
}

/** Номер чанка в области или -1, если чанк вне её. */
export function chunkIndex(area: LandArea | null, chunkX: number, chunkY: number) {
  if (!area) return -1
  const x = chunkX - area.left
  const y = chunkY - area.top
  return x >= 0 && y >= 0 && x < area.width && y < area.height ? y * area.width + x : -1
}
