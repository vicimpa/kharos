import { Biome, MAX_TIER, Terrain, packBiome, primaryBiome } from '../tile'
import type { GeneratorConfig } from './config'
import { fractalNoise } from './noise'

function elevationAt(x: number, y: number, config: GeneratorConfig): number {
  const { seed, zoneScale, zoneWarp } = config
  // Искажаем координаты, чтобы плато и болота были неправильной формы.
  const warpX = (fractalNoise(x / zoneScale, y / zoneScale, seed + 7001, 2) - 0.5) * zoneWarp
  const warpY = (fractalNoise(x / zoneScale, y / zoneScale, seed + 9001, 2) - 0.5) * zoneWarp
  return fractalNoise((x + warpX) / zoneScale, (y + warpY) / zoneScale, seed, 4)
}

const smoothstep = (from: number, to: number, value: number) => {
  const t = Math.max(0, Math.min(1, (value - from) / (to - from)))
  return t * t * (3 - 2 * t)
}

/** Доли биомов в точке, по номерам из Biome; в сумме дают 1. Внутри биома одна из долей равна 1, на стыках они плавно перетекают. */
function biomeWeights(x: number, y: number, config: GeneratorConfig): number[] {
  const { seed, biomeScale } = config
  const heat = fractalNoise(x / biomeScale, y / biomeScale, seed + 11003, 2)
  const wetness = fractalNoise(x / biomeScale, y / biomeScale, seed + 13007, 2)
  const marsh = smoothstep(0.56, 0.64, wetness)
  const red = (1 - marsh) * smoothstep(0.56, 0.64, heat)
  const salt = (1 - marsh) * smoothstep(0.44, 0.36, heat)
  return [1 - marsh - red - salt, salt, red, marsh]
}

/** Уровни болот и скал с поправкой на биом: так в топях больше воды, а в красных пустошах больше скал. */
function zoneLevels(weights: number[], config: GeneratorConfig) {
  const salt = weights[Biome.SaltFlats]
  const red = weights[Biome.RedWastes]
  const marsh = weights[Biome.Marsh]
  return {
    swamp: config.swampLevel + salt * config.saltSwampShift + red * config.redSwampShift + marsh * config.marshSwampShift,
    rock: config.rockLevel + salt * config.saltRockShift + red * config.redRockShift + marsh * config.marshRockShift,
  }
}

export function peakChance(x: number, y: number, config: GeneratorConfig) {
  const weights = biomeWeights(x, y, config)
  const factor =
    weights[Biome.Erg] +
    weights[Biome.SaltFlats] * config.saltPeakFactor +
    weights[Biome.RedWastes] * config.redPeakFactor +
    weights[Biome.Marsh] * config.marshPeakFactor
  return config.peakChance * factor
}

function classify(elevation: number, levels: { swamp: number; rock: number }): Terrain {
  if (elevation < levels.swamp) return Terrain.Swamp
  if (elevation > levels.rock) return Terrain.Rock
  return Terrain.Sand
}

/** Ярус тайла: пески и болота — 0, плато поднимается ступенями по мере роста высоты над уровнем скал. */
function tierOf(elevation: number, levels: { rock: number }, config: GeneratorConfig): number {
  if (elevation <= levels.rock) return 0
  return Math.min(MAX_TIER, 1 + Math.floor((elevation - levels.rock) / config.tierStep))
}

/** Обрывиста ли кромка тайла: обрывы и пологие въезды чередуются участками длиной около cliffScale. */
function isCliff(x: number, y: number, config: GeneratorConfig): boolean {
  return fractalNoise(x / config.cliffScale, y / config.cliffScale, config.seed + 17011, 2) < config.cliffShare * 0.5 + 0.25
}

/** Высота, биом и тип поверхности без гор. Предпросмотру достаточно этих полей. */
function zoneAt(config: GeneratorConfig, x: number, y: number) {
  const elevation = elevationAt(x, y, config)
  const weights = biomeWeights(x, y, config)
  const levels = zoneLevels(weights, config)
  return { elevation, weights, levels, terrain: classify(elevation, levels) }
}

/** Целые чанки и их ещё не загруженные соседи получают одинаковый рельеф. */
export function surfaceAt(config: GeneratorConfig, x: number, y: number) {
  const { elevation, weights, levels, terrain } = zoneAt(config, x, y)
  const tier = tierOf(elevation, levels, config)
  return { terrain, weights, tier, cliff: tier > 0 && isCliff(x, y, config) }
}

/** Проверка для всей площади вершины, включая запас до края плато. */
export function aboveRockLevel(x: number, y: number, config: GeneratorConfig) {
  return elevationAt(x, y, config) > zoneLevels(biomeWeights(x, y, config), config).rock
}

/**
 * Зона и биом тайла (x, y) без чанков и гор: дёшево для схемы всей карты, например для предпросмотра в меню.
 * Совпадает с местностью мира везде, кроме самих гор — они слишком малы для схемы.
 */
export function sampleTerrain(config: GeneratorConfig, x: number, y: number): { terrain: Terrain; biome: Biome } {
  if (config.blank) return { terrain: Terrain.Sand, biome: Biome.Erg }
  const { terrain, weights } = zoneAt(config, x, y)
  return { terrain, biome: primaryBiome(packBiome(weights)) }
}
