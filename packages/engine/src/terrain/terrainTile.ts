export const Terrain = {
  /** Болото: проходимо, но сильно замедляет наземных, см. Rules. */
  Swamp: 0,
  /** Пустыня. */
  Sand: 1,
  /** Скальное плато: только здесь можно строить основные здания. */
  Rock: 2,
  /** Горы: непроходимые вершины посреди плато, одиночные или сросшиеся по две-три. */
  Mountain: 3,
} as const

export type Terrain = (typeof Terrain)[keyof typeof Terrain]

/** Биомы — большие области со своим соотношением зон, палитрой и деталями. Номера передаются в шейдер карты. */
export const Biome = {
  /** Эрг: классическая пустыня с полями барханов. */
  Erg: 0,
  /** Солончаки: светлая растрескавшаяся корка, мало болот и скал, вместо болот — рассол. */
  SaltFlats: 1,
  /** Красные пустоши: много скал и гор, камни на песке, почти нет болот. */
  RedWastes: 2,
  /** Топи: много болот, кочки с растительностью, мало скал. */
  Marsh: 3,
} as const

export type Biome = (typeof Biome)[keyof typeof Biome]

export const CHUNK_SIZE = 32
/**
 * Четыре байта на тайл: [тип местности, биом (2 бита основной, 2 бита соседний, 4 бита доля соседнего), глубина в
 * песках 0..255, рельеф]; у гор третий байт — радиус вершины, четвёртый — смещение до её центра. Рельеф у остальных:
 * 2 младших бита — ярус (0 — пески и болота, 1..3 — ярусы плато), бит CLIFF_BIT — кромка тайла к нижним соседям
 * обрывистая, а не пологая, бит STEP_BIT — рядом перепад ярусов, FOOT_BIT — тайл на кромке обрыва. В таком же виде данные уходят в шейдер.
 */
export const TILE_BYTES = 4

/** Ярусов плато над песками. */
export const MAX_TIER = 3
/** Бит обрывистой кромки в байте рельефа. */
export const CLIFF_BIT = 4
/**
 * Бит «рядом перепад ярусов» в байте рельефа: в соседях тайла от двух выше до одного ниже (и по одному вбок) есть
 * другой ярус. Без него шейдер не ищет обрывы — это дорого, а почти вся карта ровная.
 */
export const STEP_BIT = 8
/**
 * Бит подножия обрыва: хотя бы один из восьми соседей выше яруса тайла, и кромка у того обрывистая. Стенку обрыва
 * шейдер рисует на нижнем тайле, поэтому закрыто подножие, а не верх: сверху к краю подъехать можно, снизу на стенку
 * не заехать. Технике сюда нельзя, пехота лезет медленно (см. isWalkable и terrainSpeed в units.ts). Выводится из
 * соседей, как STEP_BIT.
 */
export const FOOT_BIT = 16
/**
 * Барханы на песке: два бита байта рельефа с DUNE_SHIFT. Природные — как решит шейдер по шуму и глубине песков;
 * их можно убрать или насыпать кистью редактора. У не-песка биты пустые.
 */
export const DUNE_SHIFT = 5
export const Dunes = { Natural: 0, None: 1, Many: 2 } as const
export type Dunes = (typeof Dunes)[keyof typeof Dunes]

/** Радиус хранится в байте как доля от этого значения. */
export const PEAK_RADIUS_SCALE = 4

/** Центр вершины кодируется в половинках тайла, по четыре бита на ось. */
export function peakOffset(x: number, y: number, peakX: number, peakY: number) {
  const dx = Math.round((peakX - (x + 0.5)) * 2 + 8)
  const dy = Math.round((peakY - (y + 0.5)) * 2 + 8)
  if (dx < 0 || dx > 15 || dy < 0 || dy > 15) return -1
  return (dx << 4) | dy
}

export const radiusByte = (radius: number) => Math.round((Math.min(radius, PEAK_RADIUS_SCALE) / PEAK_RADIUS_SCALE) * 255)

/** Биты, которые восстанавливаются по соседям после загрузки. */
export const DERIVED_BITS = STEP_BIT | FOOT_BIT

/** Сохраняемые байты тайла. В правке они идут подряд, в файле карты — в четырёх отдельных плоскостях. */
export function writeStoredTile(chunk: Uint8Array, index: number, output: Uint8Array | number[], at: number, stride: number) {
  const mountain = chunk[index] === Terrain.Mountain
  output[at] = chunk[index]
  output[at + stride] = chunk[index + 1]
  output[at + 2 * stride] = mountain ? chunk[index + 2] : 0
  output[at + 3 * stride] = mountain ? chunk[index + 3] : chunk[index + 3] & ~DERIVED_BITS
}

const AXIS_SIZE = 65536
const AXIS_OFFSET = AXIS_SIZE / 2

/** Две целые координаты от −32768 до 32767 в одном ключе карты. */
export const tileKey = (x: number, y: number) => (y + AXIS_OFFSET) * AXIS_SIZE + x + AXIS_OFFSET
export const keyTile = (key: number) => ({ x: key % AXIS_SIZE - AXIS_OFFSET, y: Math.floor(key / AXIS_SIZE) - AXIS_OFFSET })
