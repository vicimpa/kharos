import type { Pixmap } from '../../render/pixmap'

/** Биты соседних секций стен и труб. Четыре направления дают 16 вариантов от одиночной секции до перекрёстка. */
export const CONNECTION_BITS = { north: 1, east: 2, south: 4, west: 8 } as const

/** Кадров в цикле анимации. Чертёж получает фазу цикла t от 0 до 1 и обязан замыкаться при t = 1. */
export const ART_FRAMES = 16

/**
 * Векторные чертежи зданий. Рисуются на Pixmap в пикселях будущего спрайта: TEXELS_PER_TILE пикселей на тайл,
 * как у местности. Начало координат — левый верхний угол основания; высокие части уходят в y < 0.
 * Растеризация без сглаживания превращает чертёж в пиксель-арт (см. render/pixmap.ts).
 */
export interface BuildingDrawing {
  /** Число вариантов соседства; без поля у здания один общий вид. */
  variants?: number
  /**
   * У здания два вида анимации: в простое (лампы мигают, механизмы стоят) и в работе (working). Без поля — один вид.
   * Работает ли здание, решает проход зданий по тому, что происходит с его складом.
   */
  working?: boolean
  /** light сообщает об огнях кадра; их число и порядок не должны зависеть ни от t, ни от working. */
  draw(g: Pixmap, t: number, light: EmitLight, variant?: number, working?: boolean): void
}

/** Огонь в точке (x, y) чертежа: size — радиус лампы в пикселях, level — яркость от 0 до 1. */
export type EmitLight = (x: number, y: number, size: number, level: number) => void

/** Тона от тёмного к светлому. Свет падает слева сверху. */
export type Tones = readonly [number, number, number, number, number]

export const INK = 0x0b111b

export const STEEL: Tones = [0x1c2b3e, 0x2d4560, 0x41617f, 0x6184a3, 0x9bb9d1]

export const IRON: Tones = [0x1e2024, 0x3a3d43, 0x5b5f66, 0x8b9097, 0xc3c7cc]

export const RUST = [0x5e2f24, 0x9a523a, 0xc47a57] as const

/** Цвет команды: от погашенного огня к горящему. */
export const TEAM = [0x10358f, 0x1f63d8, 0x5aa9ff, 0xe4f4ff] as const

export const TURN = Math.PI * 2

export const DARK = 0x04070b

/** Плавное мигание: 1 при t = offset, 0 через полцикла. */
export const pulse = (t: number, offset = 0) => 0.5 + 0.5 * Math.cos(TURN * (t - offset))

/** Бегущий огонь: вспыхивает при t = offset и быстро гаснет. */
export const chase = (t: number, offset: number) => Math.max(0, 1 - (((t - offset) % 1) + 1) % 1 * 3)

export const teamColor = (level: number) => TEAM[Math.min(TEAM.length - 1, Math.floor(level * TEAM.length))]

/** Плита с обводкой, фаской и передней стенкой высотой wall. Размер h — вместе со стенкой. */
export function slab(g: Pixmap, x: number, y: number, w: number, h: number, wall: number, tones: Tones) {
  const top = h - wall - 2
  g.rect(x, y, w, h, INK)
  g.rect(x + 1, y + 1, w - 2, top, tones[1])
  g.rect(x + 1, y + 1, w - 2, 1, tones[3])
  g.rect(x + 1, y + 2, 1, top - 1, tones[2])
  g.rect(x + w - 2, y + 2, 1, top - 1, tones[0])
  g.rect(x + 1, y + 1 + top, w - 2, wall, tones[0])
}

/** Купол: тон светлеет к левому верхнему краю. */
function dome(g: Pixmap, cx: number, cy: number, r: number, tones: Tones) {
  g.circle(cx, cy, r + 1, INK)
  g.circle(cx, cy, r, tones[0])
  g.circle(cx - r * 0.12, cy - r * 0.12, r * 0.82, tones[1])
  g.circle(cx - r * 0.28, cy - r * 0.28, r * 0.52, tones[2])
  if (r >= 4) g.circle(cx - r * 0.42, cy - r * 0.42, r * 0.2, tones[3])
}

/** Круглая башня: основание в (cx, cy), купол поднят на height. */
export function tower(g: Pixmap, cx: number, cy: number, r: number, height: number, tones: Tones) {
  g.circle(cx, cy, r + 1, INK)
  g.rect(cx - r - 1, cy - height, r * 2 + 2, height, INK)
  g.circle(cx, cy, r, tones[0])
  g.rect(cx - r, cy - height, r * 2, height, tones[0])
  g.rect(cx - r + 1, cy - height, Math.max(1, Math.floor(r / 2)), height + 1, tones[1])
  dome(g, cx, cy - height, r, tones)
}

/** Круглая лампа цвета команды; светит на землю. */
export function lamp(g: Pixmap, light: EmitLight, cx: number, cy: number, r: number, level: number) {
  light(cx, cy, r, level)
  g.circle(cx, cy, r + 1, INK)
  g.circle(cx, cy, r, teamColor(level * 0.74))
  g.circle(cx - r * 0.3, cy - r * 0.3, r * 0.5, teamColor(0.26 + level * 0.74))
}

/** Огонёк 2×2 с левым верхним углом в (x, y). */
export function bulb(g: Pixmap, light: EmitLight, x: number, y: number, level: number) {
  g.rect(x, y, 2, 2, teamColor(level))
  light(x + 1, y + 1, 1, level)
}

/** Материя, которую выдаёт генератор: слитки цвета кредитов. */
export const GOLD = [0xc9962b, 0xf0c95a, 0xfff0b0] as const

/** Труба с обводкой: горизонтальная, длиной w, осью по строке y. */
export function pipe(g: Pixmap, x: number, y: number, w: number) {
  g.rect(x, y - 1, w, 3, INK)
  g.rect(x, y, w, 1, RUST[1])
}

/** Окна цвета команды в ряд: каждое 3×2 с бликом. */
export function windows(g: Pixmap, xs: number[], y: number) {
  for (const x of xs) {
    g.rect(x, y, 3, 2, TEAM[1])
    g.rect(x, y, 1, 1, TEAM[2])
  }
}

/** Три тона цвета: тёмный, основной, светлый — для окраски частей здания цветом его груза. */
export function accent(color: number) {
  const mix = (amount: number) => {
    const channel = (shift: number) => {
      const value = (color >> shift) & 255
      return Math.round(amount > 0 ? value + (255 - value) * amount : value * (1 + amount)) << shift
    }
    return channel(16) | channel(8) | channel(0)
  }
  return [mix(-0.55), mix(-0.15), mix(0.3)] as const
}

/** Огонь печи: от тёмно-красного к белому. */
export const FIRE = [0x6a1a10, 0xc2401a, 0xf08a2a, 0xffd36a, 0xfff4d0] as const

/** Жёлто-чёрные полосы опасности. */
export const HAZARD = [0x1a1608, 0xd9b021] as const

/** Огнеупорный кирпич печей. */
export const BRICK: Tones = [0x2a1a16, RUST[0], RUST[1], RUST[2], 0xe0a080]

/** Электрическая дуга: от синего к белому. */
export const ARC = [0x2f5fd0, 0x8fc0ff, 0xf2f8ff] as const
