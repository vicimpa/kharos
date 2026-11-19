import { BUILDINGS } from '@kharos/sim-ts/buildings'
import { ARC, DARK, FIRE, GOLD, HAZARD, INK, IRON, RUST, STEEL, TEAM, type Tones, bulb, chase, lamp, pulse, slab, teamColor, tower, windows, CONNECTION_BITS, type BuildingDrawing } from './buildingDrawing'

/** Стена: центральная опора и рукава до соседних секций. */
export const wall: BuildingDrawing = {
  variants: 16,
  draw(g, _t, _light, connections = 0) {
    const north = !!(connections & CONNECTION_BITS.north)
    const east = !!(connections & CONNECTION_BITS.east)
    const south = !!(connections & CONNECTION_BITS.south)
    const west = !!(connections & CONNECTION_BITS.west)

    // Рукава доходят до края тайла только со стороны соседа: две секции встречаются без прозрачного шва.
    if (east || west) {
      const left = west ? 0 : 3
      const right = east ? 16 : 13
      g.rect(left, 4, right - left, 9, INK)
      g.rect(left, 5, right - left, 6, STEEL[1])
      g.rect(left, 5, right - left, 1, STEEL[3])
      g.rect(left, 11, right - left, 1, STEEL[0])
    }
    if (north || south) {
      const top = north ? 0 : 3
      const bottom = south ? 16 : 13
      g.rect(4, top, 9, bottom - top, INK)
      g.rect(5, top, 6, bottom - top, STEEL[1])
      g.rect(5, top, 1, bottom - top, STEEL[3])
      g.rect(11, top, 1, bottom - top, STEEL[0])
    }

    // Центральная опора скрывает наложение рукавов и остаётся у одиночной секции.
    g.rect(3, 3, 10, 10, INK)
    g.rect(4, 4, 8, 8, IRON[1])
    g.rect(4, 4, 8, 1, IRON[3])
    g.rect(4, 11, 8, 1, IRON[0])
    g.rect(4, 5, 1, 6, IRON[2])
    g.rect(11, 5, 1, 6, IRON[0])
    for (const [x, y] of [[5, 5], [10, 5], [5, 10], [10, 10]]) g.rect(x, y, 1, 1, RUST[1])
  },
}

/** Бит вида ворот поверх битов соседей (CONNECTION_BITS): плита опущена. */
export const GATE_OPEN_VARIANT = 16

/**
 * Ворота: плита, выезжающая из земли. Поднятая — та же секция стены с предупредительными полосами: рукава тянутся
 * к соседним секциям ворот и к стене. Опущенная — люк вровень с землёй: рама, щель и зелёные огни по углам;
 * соседние люки сливаются в одну полосу.
 */
export const gate: BuildingDrawing = {
  variants: 32,
  draw(g, t, light, variant = 0) {
    const north = !!(variant & CONNECTION_BITS.north)
    const east = !!(variant & CONNECTION_BITS.east)
    const south = !!(variant & CONNECTION_BITS.south)
    const west = !!(variant & CONNECTION_BITS.west)
    // Одиночная секция и секция в ряду слева направо лежат поперёк; в ряду сверху вниз — вдоль.
    const upright = (north || south) && !east && !west
    const left = west ? 0 : 2
    const right = east ? 16 : 14
    const top = north ? 0 : 2
    const bottom = south ? 16 : 14
    if (variant & GATE_OPEN_VARIANT) {
      // Люк: рама до края тайла со стороны соседа, внутри — тёмная крышка со щелью, куда ушла плита.
      const [x, y, width, height] = upright ? [3, top, 10, bottom - top] : [left, 3, right - left, 10]
      g.rect(x, y, width, height, INK)
      g.rect(x + (upright ? 1 : west ? 0 : 1), y + (upright ? (north ? 0 : 1) : 1), width - (upright ? 2 : (west ? 0 : 1) + (east ? 0 : 1)), height - (upright ? (north ? 0 : 1) + (south ? 0 : 1) : 2), STEEL[0])
      if (upright) {
        g.rect(7, top, 2, bottom - top, INK)
        for (let mark = top + 2; mark + 1 < bottom; mark += 4) g.rect(4, mark, 2, 1, HAZARD[1]), g.rect(10, mark, 2, 1, HAZARD[1])
      } else {
        g.rect(left, 7, right - left, 2, INK)
        for (let mark = left + 2; mark + 1 < right; mark += 4) g.rect(mark, 4, 1, 2, HAZARD[1]), g.rect(mark, 10, 1, 2, HAZARD[1])
      }
      g.rect(7, 7, 2, 2, 0x5fe08a)
      light(8, 8, 1.5, 0.3)
      return
    }
    // Поднятая плита: как секция стены, но сплошная и в полосах.
    const [x, y, width, height] = upright ? [4, top, 9, bottom - top] : [left, 4, right - left, 9]
    g.rect(x, y, width, height, INK)
    if (upright) {
      g.rect(5, top, 6, bottom - top, IRON[1])
      g.rect(5, top, 1, bottom - top, IRON[3])
      g.rect(11, top, 1, bottom - top, IRON[0])
      for (let mark = top + 1; mark + 2 < bottom; mark += 4) g.rect(6, mark, 4, 2, HAZARD[1])
    } else {
      g.rect(left, 5, right - left, 6, IRON[1])
      g.rect(left, 5, right - left, 1, IRON[3])
      g.rect(left, 11, right - left, 1, IRON[0])
      for (let mark = left + 1; mark + 2 < right; mark += 4) g.rect(mark, 7, 2, 3, HAZARD[1])
    }
    g.rect(7, 7, 2, 2, FIRE[2])
    light(8, 8, 1.5, 0.45 + 0.3 * pulse(t))
  },
}

/** Основание оборонительной турели; само вращающееся оружие рисуется поверх отдельной сущностью. */
function emplacement(band: number): BuildingDrawing {
  return {
    draw(g, t, light) {
      slab(g, 0, 1, 16, 15, 2, STEEL)
      g.circle(8, 8, 6, INK)
      g.circle(8, 8, 5, IRON[0])
      g.ring(8, 8, 4, 1, band)
      g.circle(8, 8, 2, IRON[2])
      bulb(g, light, 1, 2, pulse(t))
      bulb(g, light, 13, 2, pulse(t, 0.5))
    },
  }
}

/** Пулемётная турель: серое кольцо наведения. */
export const turret = emplacement(IRON[3])

/** Ракетная турель: ржаво-красное кольцо. */
export const rocketTurret = emplacement(RUST[1])

/** Пушечная турель: золотое кольцо тяжёлого орудия. */
export const cannonTurret = emplacement(GOLD[1])

/** Лазерная турель: голубое кольцо излучателя. */
export const laserTurret = emplacement(ARC[1])

/** Разрядная турель: тёмно-синее кольцо катушки. */
export const arcTurret = emplacement(ARC[0])

/**
 * Генератор щита, 2×2: эмиттер на массивном основании — шар в кольце из четырёх рёбер-излучателей; по рёбрам
 * вверх бегут огни, шар дышит светом цвета команды.
 */
export const shieldGenerator: BuildingDrawing = {
  draw(g, t, light) {
    slab(g, 0, 2, 32, 30, 3, STEEL)
    // Основание: восьмигранная плита с кольцевой канавкой.
    g.circle(16, 17, 12, INK)
    g.circle(16, 17, 11, IRON[1])
    g.circle(16, 17, 9, IRON[0])
    g.circle(16, 17, 8, IRON[2])
    // Четыре ребра-излучателя по углам; огни бегут к шару.
    const corners = [[6, 7], [26, 7], [6, 27], [26, 27]] as const
    for (const [i, [cx, cy]] of corners.entries()) {
      g.line(cx, cy, 16, 15, 3, INK)
      g.line(cx, cy, 16, 15, 1, STEEL[3])
      tower(g, cx, cy, 2, 3, STEEL)
      const k = chase(t * 2, i / 4)
      const along = (t * 2 + i / 4) % 1
      g.rect(Math.round(cx + (16 - cx) * along) - 1, Math.round(cy - 3 + (15 - cy + 3) * along) - 1, 2, 2, teamColor(0.4 + 0.6 * k))
    }
    // Шар: стекло с бликом и свет, который дышит.
    const glow = 0.55 + 0.45 * pulse(t * 2)
    g.circle(16, 13, 7, INK)
    g.circle(16, 13, 6, TEAM[0])
    g.circle(16, 13, 5, teamColor(0.3 + 0.4 * glow))
    g.circle(15, 12, 3, teamColor(0.5 + 0.5 * glow))
    g.rect(13, 10, 2, 1, TEAM[3])
    light(16, 13, 6, glow)
  },
}

/** Сколько ступеней открытия створок у ракетной шахты и сколько ступеней подъёма ракеты в открытом стволе. */
export const SILO_DOOR_STEPS = 8

export const SILO_RISE_STEPS = 4

/**
 * Ракетная шахта, 3×3: бетонная плита в полосах опасности, посередине — ствол под двумя створками, слева — пульт.
 * Вариант — ступень пуска: сначала створки расходятся (до SILO_DOOR_STEPS − 1), потом в открытом стволе поднимается
 * ракета — сверху её нос растёт и светлеет. working — боеголовка готова: лампа пульта зелёная, у пустой — жёлтая.
 */
export const silo: BuildingDrawing = {
  variants: SILO_DOOR_STEPS + SILO_RISE_STEPS,
  working: true,
  draw(g, t, light, variant = 0, working = false) {
    const CONCRETE: Tones = [0x4f4c47, 0x77736b, 0x9d988e, 0xbfb9ae, 0xe0dbd1]
    const open = Math.min(1, variant / (SILO_DOOR_STEPS - 1))
    const rise = Math.max(0, variant - (SILO_DOOR_STEPS - 1)) / SILO_RISE_STEPS
    slab(g, 0, 2, 48, 46, 4, CONCRETE)
    for (let x = 2; x < 46; x += 4) {
      g.rect(x, 4, 2, 2, HAZARD[1])
      g.rect(x + 2, 4, 2, 2, HAZARD[0])
    }
    // Ствол: тёмный колодец с ребрами по стенкам.
    const [left, top, size] = [16, 11, 22]
    g.rect(left - 2, top - 2, size + 4, size + 4, INK)
    g.rect(left, top, size, size, DARK)
    for (let i = 2; i < size; i += 5) g.rect(left + i, top, 1, size, IRON[0])
    // Ракета в стволе: нос сверху — круг с красной макушкой; поднимаясь, он ближе и крупнее.
    if (open > 0.5) {
      const radius = 4 + rise * 3
      const cx = left + size / 2
      const cy = top + size / 2
      g.circle(cx, cy, radius + 1, INK)
      g.circle(cx, cy, radius, IRON[3])
      g.circle(cx - radius * 0.25, cy - radius * 0.25, radius * 0.6, IRON[4])
      g.circle(cx, cy, Math.max(1, radius * 0.3), FIRE[1])
    }
    // Створки уходят под бетон в стороны.
    const shift = Math.round(open * (size / 2))
    const door = (x: number, w: number) => {
      if (w <= 0) return
      g.rect(x, top, w, size, STEEL[1])
      g.rect(x, top, w, 1, STEEL[3])
      for (let y = top + 3; y < top + size; y += 6) g.rect(x, y, w, 2, HAZARD[1])
    }
    door(left, size / 2 - shift)
    door(left + size / 2 + shift, size / 2 - shift)
    if (shift === 0) g.rect(left + size / 2, top, 1, size, INK)
    // Рама ствола поверх створок.
    g.rect(left - 2, top - 2, size + 4, 2, CONCRETE[2])
    g.rect(left - 2, top + size, size + 4, 2, CONCRETE[0])
    g.rect(left - 2, top, 2, size, CONCRETE[2])
    g.rect(left + size, top, 2, size, CONCRETE[0])
    // Пульт слева: будка с окном и лампой готовности.
    slab(g, 2, 14, 11, 16, 4, IRON)
    windows(g, [4, 8], 18)
    const ready = working ? 0x5fe08a : 0xe0b84a
    g.rect(6, 24, 3, 3, INK)
    g.rect(7, 25, 1, 1, ready)
    light(7.5, 25.5, 1.5, working ? 0.6 : 0.25 + 0.2 * pulse(t))
    // Огни по углам ствола: в пуске бегут по кругу.
    const corners = [[left - 3, top - 3], [left + size + 1, top - 3], [left + size + 1, top + size + 1], [left - 3, top + size + 1]]
    corners.forEach(([x, y], i) => bulb(g, light, x, y, open > 0 ? chase(t * 2, i / 4) : 0.1))
    lamp(g, light, 42, 40, 2, pulse(t))
  },
}

/**
 * Перехватчик, 2×2: бетонная плита, на поворотном станке — пакет из четырёх пусковых труб, нацеленный в небо; слева —
 * будка с плоской антенной наведения. Вариант — сколько ракет готово: в торцах заряженных труб виден красный нос,
 * пустые темны. working — есть хоть одна: лампа зелёная, у пустого — жёлтая и мигает.
 */
export const interceptor: BuildingDrawing = {
  variants: BUILDINGS.interceptor.intercept!.capacity + 1,
  working: true,
  draw(g, t, light, variant = 0, working = false) {
    const CONCRETE: Tones = [0x4f4c47, 0x77736b, 0x9d988e, 0xbfb9ae, 0xe0dbd1]
    slab(g, 0, 2, 32, 30, 3, CONCRETE)
    for (let x = 2; x < 30; x += 4) {
      g.rect(x, 27, 2, 1, HAZARD[1])
      g.rect(x + 2, 27, 2, 1, HAZARD[0])
    }
    // Будка наведения и антенна над ней: плоская решётка под наклоном, по ней бежит огонёк.
    slab(g, 2, 13, 10, 12, 3, IRON)
    windows(g, [4], 17)
    g.rect(3, 5, 9, 8, INK)
    g.rect(4, 6, 7, 6, STEEL[1])
    for (let x = 5; x < 11; x += 2) for (let y = 7; y < 12; y += 2) g.rect(x, y, 1, 1, STEEL[3])
    bulb(g, light, 4 + Math.round(chase(t, 0) * 5), 6, chase(t, 0))
    // Станок и пакет труб: смотрит вверх и вправо.
    tower(g, 21, 21, 5, 2, IRON)
    const [fromX, fromY, toX, toY] = [18, 22, 25, 9]
    g.line(fromX, fromY, toX, toY, 11, INK)
    g.line(fromX, fromY, toX, toY, 9, STEEL[1])
    g.line(fromX - 2.5, fromY, toX - 2.5, toY, 2, STEEL[3])
    g.line(fromX + 3, fromY + 0.5, toX + 3, toY + 0.5, 1.5, STEEL[0])
    // Торцы труб — квадратом два на два; заряженные — с носом ракеты, первыми тратятся верхние.
    g.rect(toX - 5, toY - 5, 10, 10, INK)
    g.rect(toX - 4, toY - 4, 8, 8, STEEL[2])
    g.rect(toX - 4, toY - 4, 8, 1, STEEL[3])
    const ports = [[toX - 2, toY - 2], [toX + 2, toY - 2], [toX - 2, toY + 2], [toX + 2, toY + 2]] as const
    ports.forEach(([x, y], i) => {
      const loaded = i >= ports.length - variant
      g.circle(x, y, 1.9, loaded ? IRON[3] : DARK)
      if (loaded) {
        g.circle(x, y, 1.2, FIRE[1])
        g.rect(Math.floor(x) - 1, Math.floor(y) - 1, 1, 1, FIRE[3])
      }
    })
    const ready = working ? 0x5fe08a : 0xe0b84a
    g.rect(14, 22, 3, 3, INK)
    g.rect(15, 23, 1, 1, ready)
    light(15.5, 23.5, 1.5, working ? 0.6 : 0.2 + 0.3 * pulse(t * 2))
  },
}
