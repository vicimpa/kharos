import { Terrain, batchLand, setTile, terrainAt, type Land } from '@kharos/engine/terrain'

/** Площадка для строительства. Рельеф соседних чанков рассчитывается после всей заливки. */
export function plateau(land: Land, left: number, top: number, side: number, tier = 1, cliff = false) {
  const tile = { terrain: Terrain.Rock, biome: 0, tier, cliff }
  batchLand(land, () => {
    for (let y = top; y < top + side; y++) {
      for (let x = left; x < left + side; x++) setTile(land, x, y, tile)
    }
  })
}

/** Первое подходящее место для сети зданий на неизменённой карте. */
export function rock(land: Land, width: number, height: number) {
  for (let y = -200; y < 200; y++) {
    next: for (let x = -200; x < 200; x++) {
      for (let ty = y; ty < y + height; ty++) {
        for (let tx = x; tx < x + width; tx++) {
          if (terrainAt(land, tx, ty) !== Terrain.Rock) continue next
        }
      }
      return { x, y }
    }
  }
  throw new Error('Не нашлось скалы')
}
