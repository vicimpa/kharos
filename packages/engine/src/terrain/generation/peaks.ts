import type { GeneratorConfig } from './config'
import { hash } from './noise'
import { aboveRockLevel, peakChance } from './surface'

/** Больше нельзя: шейдер ищет вершины только в соседних тайлах (PEAK_SEARCH в terrain.frag). */
export const PEAK_RADIUS_LIMIT = 2

/** Мир поделён на клетки такого размера (в тайлах); в каждой может стоять не больше одной группы вершин. Делит CHUNK_SIZE нацело. */
export const PEAK_CELL = 16
/** Вершины-спутники в группе меньше главной. */
const SATELLITE_MIN_RADIUS = 0.7
const SATELLITE_MAX_RADIUS = 1.4
/** Центры вершин одной группы не ближе этого расстояния, иначе они сольются в одну. */
const PEAK_MIN_SPACING = 1.5
/** Тайл считается горой, если вершина задевает его хотя бы краем: половина диагонали тайла. */
const TILE_REACH = Math.SQRT1_2

export interface Peak {
  /** Центр в тайлах, кратен 0.5. */
  x: number
  y: number
  radius: number
}

/** Вершина должна целиком стоять на плато и не подходить к его краю. */
function fitsOnRock(peak: Peak, config: GeneratorConfig): boolean {
  const reach = peak.radius + 1.5
  for (const [dx, dy] of [[0, 0], [reach, 0], [-reach, 0], [0, reach], [0, -reach]]) {
    const x = peak.x + dx
    const y = peak.y + dy
    if (!aboveRockLevel(x, y, config)) return false
  }
  return true
}

export function peaksInCell(cellX: number, cellY: number, config: GeneratorConfig): Peak[] {
  const random = (salt: number) => hash(cellX, cellY, config.seed + 5003 + salt * 131)
  const cellCenterX = (cellX + 0.5) * PEAK_CELL
  const cellCenterY = (cellY + 0.5) * PEAK_CELL
  if (random(0) >= peakChance(cellCenterX, cellCenterY, config)) return []

  const maxRadius = Math.min(config.peakMaxRadius, PEAK_RADIUS_LIMIT)
  const minRadius = Math.min(config.peakMinRadius, maxRadius)

  // Главная вершина стоит в середине клетки, чтобы вся группа с запасом не вылезала в соседнюю.
  const main: Peak = {
    x: cellX * PEAK_CELL + 5 + Math.round(random(1) * 12) / 2,
    y: cellY * PEAK_CELL + 5 + Math.round(random(2) * 12) / 2,
    radius: minRadius + random(3) * (maxRadius - minRadius),
  }
  if (!fitsOnRock(main, config)) return []
  const peaks = [main]

  const sizeRoll = random(4)
  const count = sizeRoll < config.tripleChance ? 3 : sizeRoll < config.tripleChance + config.doubleChance ? 2 : 1
  for (let i = 1; i < count; i++) {
    const radius = SATELLITE_MIN_RADIUS + random(i * 10 + 5) * (SATELLITE_MAX_RADIUS - SATELLITE_MIN_RADIUS)
    const angle = random(i * 10 + 6) * Math.PI * 2
    // Спутник наполовину утоплен в главную вершину.
    const distance = (main.radius + radius) * 0.6
    const satellite: Peak = {
      x: Math.round((main.x + Math.cos(angle) * distance) * 2) / 2,
      y: Math.round((main.y + Math.sin(angle) * distance) * 2) / 2,
      radius,
    }
    const crowded = peaks.some((other) => Math.hypot(other.x - satellite.x, other.y - satellite.y) < PEAK_MIN_SPACING)
    if (!crowded && fitsOnRock(satellite, config)) peaks.push(satellite)
  }
  return peaks
}

/** При пересечении нескольких вершин тайлу принадлежит ближайшая. */
export function nearestPeak(peaks: Peak[], x: number, y: number) {
  let nearest: Peak | undefined
  let best = Infinity
  for (const peak of peaks) {
    const distance = Math.hypot(peak.x - (x + 0.5), peak.y - (y + 0.5))
    if (distance < peak.radius + TILE_REACH && distance < best) {
      nearest = peak
      best = distance
    }
  }
  return nearest
}
