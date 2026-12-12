import { GOOD_COLORS } from '../art/colors'
import { ART_FRAMES, GOLD, HAZARD, INK, IRON, RUST, STEEL, TURN, type Tones, accent, bulb, chase, lamp, pipe, pulse, slab, tower, CONNECTION_BITS, type BuildingDrawing } from './drawing'

/** Космопорт: посадочная площадка с разметкой и бегущими огнями, сбоку — диспетчерская башня. */
export const spaceport: BuildingDrawing = {
  draw(g, t, light) {
    slab(g, 0, 1, 48, 47, 3, STEEL)
    g.rect(3, 4, 42, 38, IRON[0])
    g.rect(4, 5, 41, 37, IRON[1])
    // Посадочный круг с крестом.
    g.ring(22, 24, 15, 2, GOLD[0])
    g.ring(22, 24, 8, 1, IRON[3])
    g.rect(21, 12, 2, 24, IRON[3])
    g.rect(10, 23, 24, 2, IRON[3])
    g.circle(22, 24, 3, INK)
    g.circle(22, 24, 2, GOLD[1])
    // Огни по кругу бегут к центру захода.
    const LIGHTS = 8
    for (let i = 0; i < LIGHTS; i++) {
      const angle = (i / LIGHTS) * TURN
      bulb(g, light, Math.round(22 + Math.cos(angle) * 18) - 1, Math.round(24 + Math.sin(angle) * 17) - 1, chase(t, i / LIGHTS))
    }
    // Диспетчерская.
    tower(g, 41, 12, 4, 9, STEEL)
    lamp(g, light, 41, 2, 2, pulse(t * 2))
  },
}

/** Биржа: табло с золотыми столбцами и огни связи с портами на крыше. */
export const exchange: BuildingDrawing = {
  draw(g, t, light) {
    slab(g, 0, 5, 32, 27, 4, IRON)
    slab(g, 2, 1, 28, 26, 5, STEEL)
    g.rect(4, 4, 24, 16, INK)
    g.rect(5, 5, 22, 14, STEEL[0])
    for (let y = 8; y <= 16; y += 4) g.rect(5, y, 22, 1, STEEL[1])
    for (const [i, height] of [4, 8, 6, 9, 12].entries()) {
      const x = 7 + i * 4
      g.rect(x, 18 - height, 3, height, GOLD[0])
      g.rect(x, 18 - height, 2, height, GOLD[1])
      g.rect(x, 18 - height, 3, 1, GOLD[2])
    }
    for (let i = 0; i < 6; i++) bulb(g, light, 5 + i * 4, 22, chase(t, i / 6))
    g.rect(11, 25, 10, 6, INK)
    g.rect(12, 26, 8, 4, STEEL[2])
    g.rect(12, 26, 8, 1, GOLD[0])
    g.rect(15, 27, 2, 3, STEEL[0])
  },
}

/**
 * Хранилища у каждого ресурса свои, и, как у переработки, силуэт говорит, что в них лежит: штабеля слитков,
 * герметичные боксы, круглые баки, бронированный сейф, поддоны блоков, бункер боеприпасов и шкаф компонентов. Цвет груза — его цвет на складе.
 */

/** Склад металла, 3×2: открытый двор со штабелями слитков и козловым краном над ними. */
export const metalYard: BuildingDrawing = {
  draw(g, t, light) {
    const tint = accent(GOOD_COLORS.metal)
    slab(g, 0, 1, 48, 31, 3, IRON)
    g.rect(2, 3, 44, 24, IRON[1])
    for (let x = 3; x < 46; x += 8) g.rect(x, 26, 4, 1, HAZARD[1])
    // Штабеля: каждый — три ряда слитков.
    for (const sx of [4, 19, 34]) {
      for (let row = 0; row < 3; row++) {
        for (let k = 0; k < 2; k++) {
          const x = sx + k * 5
          const y = 6 + row * 6
          g.rect(x, y, 5, 5, INK)
          g.rect(x + 1, y + 1, 3, 3, tint[1])
          g.rect(x + 1, y + 1, 3, 1, tint[2])
        }
      }
    }
    // Козловой кран ходит над штабелями.
    const x = Math.round(6 + 34 * (0.5 - 0.5 * Math.cos(TURN * t)))
    g.rect(x, 2, 3, 25, INK)
    g.rect(x + 1, 2, 1, 25, HAZARD[1])
    g.rect(x - 1, 12, 5, 3, IRON[3])
    bulb(g, light, 2, 28, pulse(t))
    bulb(g, light, 44, 28, pulse(t, 0.5))
  },
}

/** Склад кремния, 2×2: белый герметичный корпус с боксами под стеклом, чистый воздух гонят фильтры. */
export const siliconStore: BuildingDrawing = {
  draw(g, t, light) {
    const tint = accent(GOOD_COLORS.silicon)
    const WHITE: Tones = [0x6d7680, 0x9aa4ae, 0xc3cbd3, 0xe1e7ec, 0xffffff]
    slab(g, 0, 1, 32, 31, 3, WHITE)
    // Боксы: окна в корпусе, за стеклом — стопки пластин.
    for (const [x, y] of [[3, 4], [17, 4], [3, 15], [17, 15]] as const) {
      g.rect(x, y, 12, 9, INK)
      g.rect(x + 1, y + 1, 10, 7, 0x1a2a38)
      for (let k = 0; k < 3; k++) {
        g.rect(x + 2 + k * 3, y + 3, 2, 4, tint[1])
        g.rect(x + 2 + k * 3, y + 3, 2, 1, tint[2])
      }
      g.rect(x + 1, y + 1, 3, 1, 0x5a7a90)
    }
    // Фильтры на крыше: решётки вентиляторов, огонёк чистоты.
    for (const x of [8, 22]) {
      g.circle(x, 27, 2, INK)
      g.rect(x - 1, 27 - (Math.floor(t * ART_FRAMES) % 2), 2, 1, WHITE[3])
    }
    bulb(g, light, 14, 26, pulse(t))
  },
}

/** Топливные баки, 2×2: два круглых бака сверху, обвязка труб и задвижка. */
export const fuelTank: BuildingDrawing = {
  draw(g, t, light) {
    const tint = accent(GOOD_COLORS.fuel)
    slab(g, 0, 1, 32, 31, 3, STEEL)
    pipe(g, 3, 26, 26)
    for (const [x, y] of [[10, 11], [22, 19]] as const) {
      g.circle(x, y, 8, INK)
      g.circle(x, y, 7, IRON[2])
      g.circle(x - 1, y - 1, 5, IRON[3])
      // Плавающая крыша: кольцо цвета груза, по нему ходит блик.
      g.ring(x, y, 4, 1, tint[1])
      const angle = TURN * t
      g.rect(Math.round(x + Math.cos(angle) * 4), Math.round(y + Math.sin(angle) * 4), 1, 1, tint[2])
      g.circle(x, y, 1, INK)
    }
    // Задвижка между баками.
    g.rect(14, 13, 4, 4, INK)
    g.rect(15, 14, 2, 2, HAZARD[1])
    bulb(g, light, 26, 4, pulse(t))
  },
}

/** Сейф харита, 1×1: бронированный куб с толстой дверью и замком, сквозь щели светится груз. */
export const khariteVault: BuildingDrawing = {
  draw(g, t, light) {
    const tint = accent(GOOD_COLORS.kharite)
    slab(g, 0, 1, 16, 15, 2, IRON)
    g.rect(2, 3, 12, 9, IRON[0])
    g.rect(3, 4, 10, 7, IRON[2])
    g.rect(3, 4, 10, 1, IRON[3])
    // Щели светятся цветом харита.
    const glow = 0.5 + 0.5 * pulse(t)
    g.rect(3, 7, 10, 1, glow > 0.6 ? tint[2] : tint[1])
    light(8, 7, 3, 0.3 + 0.4 * glow)
    // Замок.
    g.circle(8, 7, 2, INK)
    g.circle(8, 7, 1, HAZARD[1])
  },
}

/** Склад стройблоков, 2×2: двор с поддонами кирпичных блоков и погрузчиком, который их развозит. */
export const blockYard: BuildingDrawing = {
  draw(g, t, light) {
    const tint = accent(GOOD_COLORS.blocks)
    slab(g, 0, 1, 32, 31, 3, IRON)
    g.rect(2, 3, 28, 22, IRON[1])
    // Поддоны: деревянная решётка, на ней кладка блоков со швами.
    for (const [x, y] of [[3, 4], [17, 4], [3, 14], [17, 14]] as const) {
      g.rect(x, y, 12, 9, INK)
      g.rect(x + 1, y + 7, 10, 1, RUST[1])
      for (let row = 0; row < 3; row++) {
        for (let k = 0; k < 3; k++) {
          const bx = x + 1 + k * 3 + (row % 2)
          g.rect(bx, y + 1 + row * 2, 3, 2, row === 0 ? tint[2] : tint[1])
          g.rect(bx + 2, y + 1 + row * 2, 1, 2, tint[0])
        }
      }
    }
    // Погрузчик ездит по проходу внизу.
    const x = Math.round(4 + 20 * (0.5 - 0.5 * Math.cos(TURN * t)))
    g.rect(x, 26, 5, 3, INK)
    g.rect(x + 1, 26, 3, 2, HAZARD[1])
    bulb(g, light, 28, 27, pulse(t))
  },
}

/** Бункер боеприпасов, 2×1: заглублённый бетонный каземат с полосами опасности и бронедверью. */
export const ammoBunker: BuildingDrawing = {
  draw(g, t, light) {
    const tint = accent(GOOD_COLORS.ammo)
    slab(g, 0, 1, 32, 15, 2, IRON)
    // Обвалование: земляной вал вокруг крыши.
    g.rect(2, 3, 28, 9, 0x4d4030)
    g.rect(4, 4, 24, 7, IRON[2])
    g.rect(4, 4, 24, 1, IRON[3])
    // Полосы опасности по краю крыши.
    for (let x = 4; x < 28; x += 4) g.rect(x, 10, 2, 1, HAZARD[1])
    // Ящики у входа и бронедверь.
    for (const x of [6, 10]) {
      g.rect(x, 6, 3, 3, INK)
      g.rect(x, 6, 2, 2, tint[1])
      g.rect(x, 6, 2, 1, tint[2])
    }
    g.rect(18, 5, 8, 5, INK)
    g.rect(19, 6, 6, 3, IRON[1])
    g.rect(21, 7, 2, 1, HAZARD[1])
    // Красная лампа «взрывоопасно» мигает.
    const level = pulse(t * 2)
    g.rect(28, 5, 2, 2, level > 0.5 ? 0xff6b5a : 0x6a1a10)
    light(29, 6, 1, level * 0.5)
  },
}

/**
 * Станция поставки, 3×2: бетонная площадка погрузки с разметкой, штабель ящиков с патронами и поворотный кран
 * с излучателем транспортного луча — им станция грузит машины снабжения, вставшие рядом.
 */
export const supplyDepot: BuildingDrawing = {
  draw(g, t, light) {
    const tint = accent(GOOD_COLORS.ammo)
    slab(g, 0, 1, 48, 31, 3, IRON)
    // Площадка погрузки справа: жёлто-чёрная рамка, внутри — бетон.
    g.rect(24, 4, 21, 22, INK)
    g.rect(25, 5, 19, 20, IRON[2])
    for (let i = 0; i < 19; i += 4) {
      g.rect(25 + i, 5, 2, 1, HAZARD[1])
      g.rect(25 + i, 24, 2, 1, HAZARD[1])
    }
    for (let i = 0; i < 20; i += 4) {
      g.rect(25, 5 + i, 1, 2, HAZARD[1])
      g.rect(43, 5 + i, 1, 2, HAZARD[1])
    }
    g.rect(27, 7, 15, 16, IRON[1])
    // Штабель ящиков слева, три ряда по три.
    for (let row = 0; row < 3; row++) {
      for (let col = 0; col < 3; col++) {
        const x = 3 + col * 6
        const y = 4 + row * 7
        g.rect(x, y, 6, 6, INK)
        g.rect(x + 1, y + 1, 4, 4, tint[1])
        g.rect(x + 1, y + 1, 4, 1, tint[2])
        g.rect(x + 2, y + 3, 2, 1, tint[0])
      }
    }
    // Поворотный кран между штабелем и площадкой: стрела ходит над площадкой, на конце — излучатель луча.
    const angle = -Math.PI / 4 + Math.sin(TURN * t) * 0.6
    const baseX = 22
    const baseY = 15
    const tipX = baseX + Math.cos(angle) * 12
    const tipY = baseY + Math.sin(angle) * 12 + 4
    g.line(baseX, baseY, tipX, tipY, 3, INK)
    g.line(baseX, baseY, tipX, tipY, 1, HAZARD[1])
    tower(g, baseX, baseY + 2, 3, 2, STEEL)
    g.circle(tipX, tipY, 2.2, INK)
    g.circle(tipX, tipY, 1.4, 0x5ff2d0)
    light(Math.round(tipX), Math.round(tipY), 2, 0.4 + 0.4 * pulse(t * 2))
    // Огни погрузки по углам площадки бегут по кругу.
    const corners = [[26, 6], [42, 6], [42, 22], [26, 22]] as const
    corners.forEach(([x, y], i) => bulb(g, light, x - 1, y - 1, chase(t, i / corners.length)))
  },
}

/**
 * Станция запроса, 2×2: приёмная площадка с разметкой, на ней ящики разного груза, рядом мачта с антенной — по ней
 * станция зовёт грузовики; огонёк заявки мигает, а табло бегущими огнями показывает приём.
 */
export const requestStation: BuildingDrawing = {
  draw(g, t, light) {
    slab(g, 0, 1, 32, 31, 2, IRON)
    // Приёмная площадка: жёлто-чёрная рамка, внутри — бетон.
    g.rect(2, 10, 20, 18, INK)
    g.rect(3, 11, 18, 16, IRON[2])
    for (let i = 0; i < 18; i += 4) {
      g.rect(3 + i, 11, 2, 1, HAZARD[1])
      g.rect(3 + i, 26, 2, 1, HAZARD[1])
    }
    // Ящики разного груза: металл, стройблоки, патроны, кремний.
    const crates = [[5, 14, GOOD_COLORS.metal], [12, 14, GOOD_COLORS.blocks], [5, 20, GOOD_COLORS.ammo], [12, 20, GOOD_COLORS.silicon]] as const
    for (const [x, y, color] of crates) {
      const tint = accent(color)
      g.rect(x, y, 6, 5, INK)
      g.rect(x + 1, y + 1, 4, 3, tint[1])
      g.rect(x + 1, y + 1, 4, 1, tint[2])
    }
    // Табло приёма над площадкой: огни бегут слева направо.
    g.rect(3, 4, 18, 5, INK)
    g.rect(4, 5, 16, 3, IRON[1])
    for (let i = 0; i < 4; i++) bulb(g, light, 5 + i * 4, 5, chase(t, i / 4))
    // Мачта с антенной справа: огонёк заявки на верхушке мигает.
    tower(g, 26, 26, 3, 16, STEEL)
    g.line(26, 8, 30, 3, 1, STEEL[2])
    g.line(26, 8, 22, 3, 1, STEEL[2])
    const level = pulse(t * 1.5)
    g.circle(26, 4, 1.6, INK)
    g.circle(26, 4, 1, level > 0.5 ? 0x5ff2d0 : 0x1d5a4c)
    light(26, 4, 2, level * 0.5)
  },
}

/** Шкаф компонентов, 1×1: закрытая стойка с ящичками, на каждом — огонёк учёта. */
export const partsLocker: BuildingDrawing = {
  draw(g, t, light) {
    const tint = accent(GOOD_COLORS.parts)
    slab(g, 0, 1, 16, 15, 2, STEEL)
    g.rect(2, 3, 12, 9, INK)
    // Ящички в два столбца, огоньки бегут сверху вниз.
    for (let row = 0; row < 3; row++) {
      for (const x of [3, 9]) {
        g.rect(x, 4 + row * 3, 4, 2, STEEL[2])
        g.rect(x + 1, 4 + row * 3, 2, 1, STEEL[3])
      }
      const level = chase(t, row / 3)
      g.rect(7, 4 + row * 3, 2, 2, level > 0.3 ? tint[2] : tint[0])
    }
    light(8, 7, 2, 0.3 + 0.3 * pulse(t))
  },
}

/**
 * Наземная труба: рукава к соседям по сторонам (трубам и зданиям сети), биты — как у стены (CONNECTION_BITS).
 * Одиночная — короткий обрубок с фланцами.
 */
export const pipeArt: BuildingDrawing = {
  variants: 16,
  draw(g, _t, _light, connections = 0) {
    const north = !!(connections & CONNECTION_BITS.north)
    const east = !!(connections & CONNECTION_BITS.east)
    const south = !!(connections & CONNECTION_BITS.south)
    const west = !!(connections & CONNECTION_BITS.west)
    const lone = !connections
    if (east || west || lone) {
      const left = west ? 0 : 4
      const right = east ? 16 : 12
      g.rect(left, 5, right - left, 6, INK)
      g.rect(left, 6, right - left, 4, IRON[2])
      g.rect(left, 6, right - left, 1, IRON[4])
      g.rect(left, 9, right - left, 1, IRON[0])
    }
    if (north || south) {
      const top = north ? 0 : 4
      const bottom = south ? 16 : 12
      g.rect(5, top, 6, bottom - top, INK)
      g.rect(6, top, 4, bottom - top, IRON[2])
      g.rect(6, top, 1, bottom - top, IRON[4])
      g.rect(9, top, 1, bottom - top, IRON[0])
    }
    // Фланец на стыке: у поворотов и развилок он закрывает наложение рукавов.
    if ((north || south) && (east || west)) {
      g.rect(4, 4, 8, 8, INK)
      g.rect(5, 5, 6, 6, IRON[1])
      g.rect(5, 5, 6, 1, IRON[3])
      g.rect(7, 7, 2, 2, RUST[1])
    }
  },
}

/** Колодец подземной трубы: люк в бетонном кольце, по нему труба уходит под землю. */
export const wellArt: BuildingDrawing = {
  variants: 16,
  draw(g, t, light, connections = 0) {
    const sides: [number, number, number, number][] = []
    if (connections & CONNECTION_BITS.north) sides.push([5, 0, 6, 4])
    if (connections & CONNECTION_BITS.south) sides.push([5, 12, 6, 4])
    if (connections & CONNECTION_BITS.west) sides.push([0, 5, 4, 6])
    if (connections & CONNECTION_BITS.east) sides.push([12, 5, 4, 6])
    for (const [x, y, w, h] of sides) {
      g.rect(x, y, w, h, INK)
      g.rect(x + 1, y + 1, Math.max(1, w - 2), Math.max(1, h - 2), IRON[2])
    }
    g.circle(8, 8, 6, INK)
    g.circle(8, 8, 5, STEEL[2])
    g.ring(8, 8, 4, 1, STEEL[0])
    g.circle(8, 8, 3, IRON[1])
    g.rect(6, 7, 4, 1, IRON[3])
    g.rect(6, 9, 4, 1, IRON[3])
    bulb(g, light, 12, 3, pulse(t))
  },
}

/** Склад лития, 2×1: навес над стеллажом розовых брикетов, погрузочная площадка и огонёк учёта. */
export const lithiumStore: BuildingDrawing = {
  draw(g, t, light) {
    const tint = accent(GOOD_COLORS.lithium)
    slab(g, 0, 1, 32, 15, 2, IRON)
    g.rect(2, 3, 28, 9, IRON[0])
    // Стеллаж: три яруса брикетов.
    for (let x = 3; x < 22; x += 4) {
      for (const y of [4, 7]) {
        g.rect(x, y, 3, 2, tint[1])
        g.rect(x, y, 3, 1, tint[2])
      }
    }
    // Площадка и лампа учёта.
    g.rect(23, 4, 6, 7, IRON[2])
    g.rect(23, 4, 6, 1, IRON[3])
    bulb(g, light, 25, 6, 0.4 + 0.6 * pulse(t))
  },
}

/** Урановый контейнер, 1×1: свинцовый бочонок с крышкой на болтах и зелёной меткой радиации. */
export const uraniumCask: BuildingDrawing = {
  draw(g, t, light) {
    const tint = accent(GOOD_COLORS.uranium)
    slab(g, 0, 1, 16, 15, 2, IRON)
    g.circle(8, 7, 6, INK)
    g.circle(8, 7, 5, IRON[1])
    g.circle(7, 6, 4, IRON[2])
    for (const [x, y] of [[4, 7], [12, 7], [8, 3], [8, 11]] as const) g.rect(x, y, 1, 1, IRON[4])
    const glow = 0.5 + 0.5 * pulse(t)
    g.circle(8, 7, 2, INK)
    g.circle(8, 7, 1.5, glow > 0.6 ? tint[2] : tint[1])
    light(8, 7, 3, 0.2 + 0.3 * glow)
  },
}

/** Стеллаж стержней, 1×1: свинцовый пенал с тремя гнёздами, торцы стержней светятся зелёным. */
export const rodRack: BuildingDrawing = {
  draw(g, t, light) {
    const tint = accent(GOOD_COLORS.rods)
    slab(g, 0, 1, 16, 15, 2, IRON)
    g.rect(2, 3, 12, 9, INK)
    g.rect(3, 4, 10, 7, IRON[1])
    for (let i = 0; i < 3; i++) {
      const x = 4 + i * 3
      g.rect(x, 5, 2, 5, IRON[3])
      g.rect(x, 5, 2, 1, chase(t, i / 3) > 0.3 ? tint[2] : tint[1])
    }
    light(8, 7, 2, 0.2 + 0.3 * pulse(t))
  },
}
