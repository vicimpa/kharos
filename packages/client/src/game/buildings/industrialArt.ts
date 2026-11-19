import { ORES } from '@kharos/sim-ts/resources'
import { GOOD_COLORS } from '../resourceColors'
import { ARC, ART_FRAMES, BRICK, DARK, FIRE, GOLD, HAZARD, INK, IRON, RUST, STEEL, TURN, type Tones, accent, bulb, chase, lamp, pipe, pulse, slab, tower, type BuildingDrawing } from './buildingDrawing'

const fireColor = (level: number) => FIRE[Math.min(FIRE.length - 1, Math.max(0, Math.floor(level * FIRE.length)))]

/** Воспроизводимое случайное число от 0 до 1 по двум целым: дуги и пузыри скачут, но кадры одинаковы при каждой сборке. */
function hash(a: number, b: number) {
  const value = Math.sin(a * 127.1 + b * 311.7) * 43758.5453
  return value - Math.floor(value)
}

/**
 * Переработки у каждой руды свои, и силуэты у них нарочно непохожие: какую руду завод берёт, видно издалека,
 * а не только по цвету. Цвет ресурса — у того, что завод выдаёт. В простое горят только сигнальные лампы,
 * печь тлеет, механизмы стоят; в работе всё движется и светит.
 */

/**
 * Плавильня, 3×3: открытая ванна жидкого металла — сверху видно раскалённое зеркало с коркой шлака, — жёлоб из неё
 * на конвейер изложниц, где слитки остывают, и штабель готовых слитков.
 */
export const smelter: BuildingDrawing = {
  working: true,
  draw(g, t, light, _variant, working = false) {
    const tint = accent(GOOD_COLORS.metal)
    const frame = Math.floor(t * ART_FRAMES)
    slab(g, 0, 2, 48, 46, 3, IRON)
    g.rect(2, 4, 44, 1, RUST[0])

    // Ванна: кирпичное кольцо, внутри металл. В работе он ярко светится и по нему плывёт шлак; в простое — остывшая корка.
    const cx = 16
    const cy = 18
    g.circle(cx, cy, 14, INK)
    g.circle(cx, cy, 13, BRICK[1])
    g.circle(cx - 1, cy - 1, 12, BRICK[2])
    g.circle(cx, cy, 10, INK)
    g.circle(cx, cy, 9, working ? fireColor(0.55) : fireColor(0.05))
    g.circle(cx - 1, cy - 1, 7, working ? fireColor(0.75) : 0x3a2a26)
    g.circle(cx - 2, cy - 2, 4, working ? fireColor(0.95) : 0x4a3530)
    for (let i = 0; i < 5; i++) {
      // Корка шлака: в работе кружит по зеркалу, в простое лежит и чуть тлеет трещинами.
      const angle = TURN * ((working ? t : 0) + i / 5)
      const reach = 4 + hash(i, 1) * 4
      const x = Math.round(cx + Math.cos(angle) * reach)
      const y = Math.round(cy + Math.sin(angle) * reach)
      g.rect(x, y, 2, 1, working ? FIRE[1] : fireColor(0.25 + 0.15 * pulse(t, i / 5)))
    }
    if (working) {
      // Пузырь лопается в случайном месте каждые пару кадров.
      const bubble = Math.floor(frame / 2)
      g.rect(Math.round(cx - 5 + hash(bubble, 7) * 10), Math.round(cy - 5 + hash(bubble, 9) * 10), 1, 1, FIRE[4])
    }
    light(cx, cy, 8, working ? 0.8 + 0.2 * pulse(t * 2) : 0.15)

    // Жёлоб из ванны вправо, на конвейер.
    g.rect(29, 15, 7, 4, INK)
    g.rect(29, 16, 7, 2, working ? fireColor(0.7 + 0.25 * pulse(t * 4)) : BRICK[0])

    // Конвейер изложниц вдоль правого края: формы едут вниз, металл в них остывает от огня к цвету металла.
    g.rect(35, 5, 10, 38, INK)
    g.rect(36, 6, 8, 36, IRON[0])
    const shift = working ? frame % 6 : 0
    for (let k = 0; k < 7; k++) {
      const y = 6 + k * 6 + shift - 6
      if (y < 6 || y > 38) continue
      g.rect(37, y, 6, 4, IRON[2])
      g.rect(38, y + 1, 4, 2, k < 2 && working ? fireColor(0.9 - k * 0.3) : k < 4 && working ? FIRE[1] : tint[1])
      g.rect(38, y + 1, 4, 1, k < 2 && working ? FIRE[4] : tint[2])
    }

    // Штабель готовых слитков внизу слева.
    for (const [x, y] of [[4, 38], [11, 38], [18, 38], [7, 35], [14, 35], [10, 32]] as const) {
      g.rect(x, y, 7, 4, INK)
      g.rect(x + 1, y + 1, 5, 2, tint[1])
      g.rect(x + 1, y + 1, 5, 1, tint[2])
    }
    lamp(g, light, 29, 40, 2, pulse(t))
  },
}

/**
 * Кремниевый завод, 3×2: дуговая печь — три электрода в тигле, между ними трещат разряды, — две камеры, где
 * из расплава тянут кристаллы, и стопки готовых пластин.
 */
export const siliconWorks: BuildingDrawing = {
  working: true,
  draw(g, t, light, _variant, working = false) {
    const tint = accent(GOOD_COLORS.silicon)
    const frame = Math.floor(t * ART_FRAMES)
    const WHITE: Tones = [0x6d7680, 0x9aa4ae, 0xc3cbd3, 0xe1e7ec, 0xffffff]
    slab(g, 0, 2, 48, 30, 3, WHITE)

    // Тигель печи с расплавом.
    const cx = 14
    const cy = 15
    g.circle(cx, cy, 12, INK)
    g.circle(cx, cy, 11, IRON[1])
    g.circle(cx - 1, cy - 1, 10, IRON[2])
    g.circle(cx, cy, 8, INK)
    // Расплав кварца рыжий от жара: на нём голубые дуги видны, а цвет кремния — у кристаллов и пластин.
    g.circle(cx, cy, 7, working ? fireColor(0.45) : 0x262a30)
    g.circle(cx - 1, cy - 1, 4, working ? fireColor(0.7) : 0x30353c)
    // Три электрода треугольником; в работе между ними и к расплаву бьют дуги, каждые два кадра — новые.
    const electrodes = [0, 1, 2].map((i) => {
      const angle = TURN * (i / 3) - TURN / 4
      return [Math.round(cx + Math.cos(angle) * 5), Math.round(cy + Math.sin(angle) * 5)] as const
    })
    if (working) {
      const beat = Math.floor(frame / 2)
      for (let i = 0; i < 3; i++) {
        const [x0, y0] = electrodes[i]
        const [x1, y1] = electrodes[(i + 1) % 3]
        const bend = (hash(beat, i) - 0.5) * 4
        const mx = (x0 + x1) / 2 + (cx - (x0 + x1) / 2) * 0.3 + bend
        const my = (y0 + y1) / 2 + (cy - (y0 + y1) / 2) * 0.3 - bend
        g.line(x0, y0, mx, my, 1.5, hash(beat, i + 5) > 0.3 ? ARC[2] : ARC[1])
        g.line(mx, my, x1, y1, 1.5, ARC[2])
        g.rect(Math.round(mx), Math.round(my), 1, 1, ARC[2])
      }
    }
    for (const [x, y] of electrodes) {
      g.circle(x, y, 2, INK)
      g.circle(x, y, 1.5, working ? ARC[1] : IRON[4])
    }
    light(cx, cy, 6, working ? 0.6 + 0.4 * hash(Math.floor(frame / 2), 11) : 0)

    // Камеры выращивания: круглые колпаки со смотровым окном, в работе внутри светится тянущийся кристалл.
    for (const [x, y, offset] of [[33, 10, 0], [33, 22, 0.5]] as const) {
      g.circle(x, y, 5, INK)
      g.circle(x, y, 4, WHITE[2])
      g.circle(x - 1, y - 1, 2, WHITE[4])
      g.circle(x, y, 2, working ? tint[1] : WHITE[0])
      if (working) g.rect(x, y - 1 + Math.round(pulse(t, offset)), 1, 1, tint[2])
    }
    // Стопки готовых пластин: тонкие диски цвета кремния.
    for (const [x, y] of [[42, 9], [42, 17], [42, 25]] as const) {
      g.circle(x, y, 3, INK)
      g.circle(x, y, 2, tint[1])
      g.rect(x - 1, y - 2, 2, 1, tint[2])
    }
    lamp(g, light, 26, 26, 1, pulse(t))
  },
}

/** Перегонный завод, 2×3: ректификационная колонна сверху, шаровые баки и факел, где сгорает лишний газ. */
export const distillery: BuildingDrawing = {
  working: true,
  draw(g, t, light, _variant, working = false) {
    const tint = accent(GOOD_COLORS.fuel)
    slab(g, 0, 2, 32, 46, 3, STEEL)
    g.rect(3, 42, 26, 1, RUST[1])

    pipe(g, 4, 30, 24)
    pipe(g, 10, 22, 3)
    for (const x of [8, 22]) {
      g.circle(x, 36, 6, INK)
      g.circle(x, 36, 5, tint[0])
      g.circle(x - 1, 35, 4, tint[1])
      g.rect(x - 3, 33, 2, 1, tint[2])
    }

    // Колонна сверху: толстый круг с кольцевой площадкой; в работе по кольцу бегут огни.
    tower(g, 12, 16, 8, 3, STEEL)
    g.circle(12, 13, 5, INK)
    g.circle(12, 13, 4, STEEL[2])
    g.circle(11, 12, 2, STEEL[3])
    for (let i = 0; i < 6; i++) {
      const angle = (TURN * i) / 6
      bulb(g, light, Math.round(12 + Math.cos(angle) * 6.5) - 1, Math.round(13 + Math.sin(angle) * 6.5) - 1, working ? chase(t, i / 6) : 0)
    }
    pipe(g, 19, 10, 5)

    // Факел сверху: в работе пляшет огонь, в простое тлеет запальник.
    const flame = working ? pulse(t * 4) : 0
    g.circle(25, 10, 4, INK)
    g.circle(25, 10, 3, IRON[2])
    if (working) {
      g.circle(25, 10, 2 + flame, fireColor(0.55 + flame * 0.2))
      g.circle(25, 9, 1 + flame * 0.6, fireColor(0.95))
    } else g.rect(25, 10, 1, 1, fireColor(0.5 + 0.3 * pulse(t)))
    light(25, 9, 4, working ? 0.7 + flame * 0.3 : 0.1)
    lamp(g, light, 27, 24, 1, pulse(t))
  },
}

/** Обогатитель харита, 2×2: круглая центрифуга во всю площадку за полосами опасности, в центре — светящееся ядро. */
export const enricher: BuildingDrawing = {
  working: true,
  draw(g, t, light, _variant, working = false) {
    const tint = accent(GOOD_COLORS.kharite)
    slab(g, 0, 2, 32, 30, 3, IRON)
    for (let x = 2; x < 30; x += 4) {
      g.rect(x, 4, 2, 2, HAZARD[1])
      g.rect(x + 2, 4, 2, 2, HAZARD[0])
    }

    // Центрифуга: в работе капсулы бегут по кольцу, в простое стоят.
    const cx = 16
    const cy = 16
    g.circle(cx, cy, 11, INK)
    g.circle(cx, cy, 10, IRON[2])
    g.circle(cx, cy, 7, INK)
    g.circle(cx, cy, 6, IRON[0])
    for (let i = 0; i < 4; i++) {
      const angle = TURN * ((working ? t : 0.125) + i / 4)
      const x = cx + Math.cos(angle) * 8.5
      const y = cy + Math.sin(angle) * 8.5
      g.line(cx, cy, x, y, 1, IRON[3])
      g.circle(x, y, 2, working ? tint[1] : tint[0])
      g.rect(Math.round(x) - 1, Math.round(y) - 1, 1, 1, tint[2])
    }
    // Ядро: в работе дышит светом харита, в простое едва теплится.
    const core = working ? 0.6 + 0.4 * pulse(t * 2) : 0.15
    g.circle(cx, cy, 4, tint[0])
    g.circle(cx, cy, 3, core > 0.85 ? tint[2] : working ? tint[1] : tint[0])
    light(cx, cy, 5, core)
    lamp(g, light, 28, 26, 2, pulse(t * (working ? 3 : 1)))
  },
}

/**
 * Цеха изделий, как и переработки, нарочно непохожи: что цех делает, видно по силуэту, а цвет изделия — у готового.
 * В простое горит только сигнальная лампа и механизмы стоят; в работе всё движется.
 */

/** Цех стройблоков: бетономешалка с лопастями, формовочный стол, где блок выдавливается из формы, и паллеты кладки. */
export const blockPlant: BuildingDrawing = {
  working: true,
  draw(g, t, light, _variant, working = false) {
    const tint = accent(GOOD_COLORS.blocks)
    const CONCRETE: Tones = [0x4a4844, 0x6e6a63, 0x8f8a80, 0xb1aba0, 0xd4cfc4]
    slab(g, 0, 2, 32, 30, 3, CONCRETE)

    // Мешалка: барабан с лопастями, в работе они крутятся в сером растворе.
    const cx = 10
    const cy = 11
    g.circle(cx, cy, 8, INK)
    g.circle(cx, cy, 7, RUST[1])
    g.circle(cx, cy, 5, INK)
    g.circle(cx, cy, 4, CONCRETE[1])
    for (let i = 0; i < 3; i++) {
      const angle = TURN * ((working ? t : 0) + i / 3)
      g.line(cx, cy, cx + Math.cos(angle) * 4, cy + Math.sin(angle) * 4, 1, CONCRETE[3])
    }
    g.rect(cx, cy, 1, 1, INK)

    // Формовочный стол под мешалкой: блок выдавливается из формы и уезжает вправо.
    g.rect(2, 21, 16, 7, INK)
    g.rect(3, 22, 14, 5, IRON[1])
    g.rect(3, 22, 4, 5, IRON[0])
    const slide = working ? Math.floor(t * ART_FRAMES) % 8 : 0
    if (working) {
      g.rect(4 + slide, 23, 4, 3, INK)
      g.rect(5 + slide, 23, 3, 2, tint[1])
      g.rect(5 + slide, 23, 3, 1, tint[2])
    }

    // Паллеты стройблоков: кладка вперевязку.
    for (const [x, y] of [[20, 5], [20, 17]] as const) {
      g.rect(x, y, 10, 9, INK)
      for (let row = 0; row < 3; row++) {
        const offset = row % 2 ? 2 : 0
        for (let col = -1; col < 3; col++) {
          const bx = x + 1 + offset + col * 4
          const left = Math.max(bx, x + 1)
          const right = Math.min(bx + 3, x + 9)
          if (right <= left) continue
          g.rect(left, y + 1 + row * 3, right - left, 2, tint[1])
          g.rect(left, y + 1 + row * 3, right - left, 1, tint[2])
        }
      }
    }
    lamp(g, light, 18, 3, 1, pulse(t))
    bulb(g, light, 15, 18, working ? chase(t, 0) : 0)
  },
}

/** Патронный цех: бункер пороха, по ленте рядами едут латунные гильзы, на краях — полосы опасности. */
export const ammoPlant: BuildingDrawing = {
  working: true,
  draw(g, t, light, _variant, working = false) {
    const tint = accent(GOOD_COLORS.ammo)
    slab(g, 0, 2, 32, 30, 3, IRON)
    for (let x = 2; x < 30; x += 4) {
      g.rect(x, 26, 2, 2, HAZARD[1])
      g.rect(x + 2, 26, 2, 2, HAZARD[0])
    }

    // Бункер пороха: воронка сверху, тёмная засыпка; в работе из горла сыплется порох.
    g.rect(2, 4, 11, 11, INK)
    g.rect(3, 5, 9, 9, IRON[2])
    g.rect(5, 7, 5, 5, IRON[1])
    g.rect(6, 8, 3, 3, 0x1a1a1a)
    if (working) g.rect(7, 9 + (Math.floor(t * ART_FRAMES) % 2), 1, 1, IRON[3])
    // Подача с бункера на ленту.
    g.rect(13, 8, 4, 3, INK)
    g.rect(13, 9, 4, 1, RUST[1])

    // Лента: три ряда гильз, в работе ползут вниз; донца гильз сверху — латунные кружки.
    g.rect(16, 4, 14, 21, INK)
    g.rect(17, 5, 12, 19, IRON[0])
    const shift = working ? Math.floor(t * ART_FRAMES) % 4 : 0
    for (let row = 0; row < 6; row++) {
      const y = 5 + row * 4 + shift - 2
      if (y < 5 || y > 21) continue
      for (let col = 0; col < 3; col++) {
        const x = 19 + col * 4
        g.circle(x, y + 1, 1.5, tint[0])
        g.rect(x, y + 1, 1, 1, row > 2 ? tint[2] : IRON[3])
      }
    }
    // Готовые ящики с патронами внизу слева.
    for (const x of [3, 9]) {
      g.rect(x, 17, 6, 7, INK)
      g.rect(x + 1, 18, 4, 5, 0x3d4a2a)
      g.rect(x + 1, 20, 4, 1, tint[1])
    }
    lamp(g, light, 29, 3, 1, pulse(t * (working ? 3 : 1)))
    bulb(g, light, 14, 13, working ? chase(t, 0.5) : 0)
  },
}

/** Цех компонентов: чистая комната с зелёной платой, над которой ездит манипулятор и ставит микросхемы. */
export const partsPlant: BuildingDrawing = {
  working: true,
  draw(g, t, light, _variant, working = false) {
    const tint = accent(GOOD_COLORS.parts)
    const WHITE: Tones = [0x6d7680, 0x9aa4ae, 0xc3cbd3, 0xe1e7ec, 0xffffff]
    slab(g, 0, 2, 32, 30, 3, WHITE)

    // Плата: зелёное поле с дорожками и микросхемами.
    const PCB = [0x0d3a22, 0x16603a, 0x2a8c55] as const
    g.rect(3, 5, 26, 18, INK)
    g.rect(4, 6, 24, 16, PCB[1])
    for (let y = 8; y < 21; y += 4) g.rect(5, y, 22, 1, PCB[2])
    for (let x = 9; x < 27; x += 6) g.rect(x, 7, 1, 14, PCB[0])
    for (const [x, y] of [[6, 9], [14, 9], [22, 9], [6, 16], [14, 16]] as const) {
      g.rect(x, y, 4, 3, INK)
      g.rect(x, y, 4, 1, 0x30363c)
    }
    // Светодиоды платы: в работе бегут, в простое тихо.
    for (let i = 0; i < 3; i++) bulb(g, light, 22 + (i % 2) * 3, 15 + i * 2, working ? chase(t, i / 3) : 0)

    // Портал манипулятора: рельс поперёк, каретка ездит туда-сюда и опускает головку.
    const along = working ? 0.5 - 0.5 * Math.cos(TURN * t) : 0
    const hx = Math.round(6 + along * 18)
    g.rect(3, 12, 26, 2, INK)
    g.rect(3, 12, 26, 1, WHITE[3])
    g.rect(hx - 2, 10, 5, 6, INK)
    g.rect(hx - 1, 11, 3, 4, WHITE[2])
    g.rect(hx, 12, 1, 2, working && along > 0.45 && along < 0.55 ? tint[2] : tint[0])

    // Готовые компоненты в лотке внизу.
    g.rect(3, 23, 26, 5, INK)
    g.rect(4, 24, 24, 3, WHITE[1])
    for (let x = 5; x < 27; x += 4) {
      g.rect(x, 24, 3, 2, tint[0])
      g.rect(x, 24, 3, 1, tint[1])
    }
    lamp(g, light, 29, 4, 1, pulse(t))
  },
}

/**
 * Шахта: ствол под копром со шкивом и бункер, куда лента поднимает руду. Руда — цвета своего месторождения: вариант —
 * номер руды в ORES плюс один, 0 — руда неизвестна. В работе шкив крутится, по тросу ходит бадья, по ленте бежит руда,
 * над стволом клубится пыль и мигают огни; стоящая — шкив замер, бадья наверху, лента пуста, огни едва тлеют.
 */
export const mine: BuildingDrawing = {
  variants: ORES.length + 1,
  working: true,
  draw(g, t, light, variant = 0, working = false) {
    const ore = variant ? accent(GOOD_COLORS[ORES[variant - 1]]) : RUST
    slab(g, 0, 1, 32, 31, 3, STEEL)

    // Ствол шахты и лента от него к бункеру: в работе по ней идёт руда.
    g.rect(4, 12, 14, 14, INK)
    g.rect(5, 13, 12, 12, DARK)
    g.rect(5, 13, 12, 1, IRON[1])
    g.rect(17, 19, 7, 5, INK)
    g.rect(17, 20, 7, 3, IRON[0])
    const step = Math.floor(t * ART_FRAMES) % 8
    if (working) {
      for (const at of [step, (step + 4) % 8]) {
        if (at >= 6) continue
        g.rect(17 + at, 20, 2, 2, ore[1])
        g.rect(17 + at, 20, 1, 1, ore[2])
      }
    }

    // Бункер с рудой.
    slab(g, 21, 10, 10, 18, 4, IRON)
    g.rect(23, 12, 6, 9, DARK)
    for (const [x, y] of [[23, 17], [26, 16], [24, 19], [27, 19], [25, 13]]) {
      g.rect(x, y, 2, 2, ore[1])
      g.rect(x, y, 1, 1, ore[2])
    }

    // Пыль над стволом: в работе — клубы, поднимающиеся от устья.
    if (working) {
      for (let i = 0; i < 3; i++) {
        const rise = (Math.floor(t * ART_FRAMES) + i * 5) % 8
        if (rise > 5) continue
        g.rect(6 + i * 4 + (rise % 2), 14 - rise, 2, 1, rise < 3 ? IRON[4] : IRON[3])
      }
    }

    // Копёр: две ноги сходятся к шкиву над стволом.
    for (const x of [5, 16]) {
      g.line(x, 24, 11, -2, 3, INK)
      g.line(x, 24, 11, -2, 1.2, IRON[3])
    }
    g.rect(6, 10, 10, 1, IRON[2])
    g.circle(11, -2, 5, INK)
    g.circle(11, -2, 4, IRON[1])
    // У шкива четыре спицы: четверть оборота замыкает цикл. Стоящая шахта шкив не крутит.
    const angle = working ? t * TURN * 0.25 : TURN / 8
    for (const turn of [angle, angle + TURN / 4]) {
      const dx = Math.cos(turn) * 3.5
      const dy = Math.sin(turn) * 3.5
      g.line(11 - dx, -2 - dy, 11 + dx, -2 + dy, 1.2, IRON[4])
    }
    // Бадья на тросе — поверх копра: в работе ходит по стволу вниз и вверх, поднимая руду, стоящая — поднята.
    const swing = (t * 2) % 1
    const depth = working ? Math.round((swing < 0.5 ? swing * 2 : 2 - swing * 2) * 9) : 0
    g.rect(11, 3, 1, 7 + depth, IRON[2])
    g.rect(8, 9 + depth, 7, 5, INK)
    g.rect(9, 10 + depth, 5, 3, IRON[2])
    g.rect(9, 10 + depth, 5, 1, IRON[3])
    if (working && swing >= 0.5) g.rect(10, 10 + depth, 3, 1, ore[2])

    // Маячок на бункере: в работе мигает жёлтым, стоящая шахта его гасит.
    const beacon = working ? chase(t * 2, 0) : 0
    light(26, 9, 2, beacon * 0.8)
    g.rect(24, 7, 5, 3, INK)
    g.rect(25, 8, 3, 2, beacon > 0.3 ? GOLD[2] : beacon > 0 ? GOLD[1] : GOLD[0] & 0x5f5f5f)
    bulb(g, light, 2, 6, working ? pulse(t) : 0.08)
  },
}

/**
 * Выпарка лития, 3×2: два мелких пруда розового рассола, в работе по ним бегут блики; насосная с трубой
 * к прудам и куча соли, которую подгребает скребок.
 */
export const evaporator: BuildingDrawing = {
  working: true,
  draw(g, t, light, _variant, working = false) {
    const tint = accent(GOOD_COLORS.lithium)
    const SALT: Tones = [0x7a7068, 0xa89e94, 0xd0c8be, 0xe8e2da, 0xffffff]
    slab(g, 0, 2, 48, 30, 3, SALT)
    // Пруды: обваловка, рассол и блики, которые в работе плывут.
    for (const [x, y, offset] of [[3, 5, 0], [3, 16, 0.5]] as const) {
      g.rect(x, y, 26, 10, INK)
      g.rect(x + 1, y + 1, 24, 8, SALT[0])
      g.rect(x + 2, y + 2, 22, 6, tint[0])
      g.rect(x + 2, y + 2, 22, 2, tint[1])
      for (let i = 0; i < 3; i++) {
        const shift = working ? Math.floor(((t + offset + i / 3) % 1) * 18) : i * 6
        g.rect(x + 3 + shift, y + 4 + (i % 2), 3, 1, tint[2])
      }
    }
    // Насосная: короб с трубой к прудам, лампа насоса мигает в такт.
    g.rect(31, 5, 13, 11, INK)
    g.rect(32, 6, 11, 9, IRON[2])
    g.rect(32, 6, 11, 1, IRON[3])
    g.rect(29, 9, 3, 2, IRON[1])
    g.rect(29, 20, 3, 2, IRON[1])
    g.rect(30, 9, 1, 13, IRON[1])
    lamp(g, light, 40, 10, 2, working ? pulse(t * 4) : 0.2)
    // Куча соли и скребок, который её подгребает.
    g.circle(38, 23, 5, INK)
    g.circle(38, 23, 4, SALT[3])
    g.circle(37, 22, 2, SALT[4])
    g.rect(37, 20, 2, 1, tint[2])
    const reach = working ? Math.round(pulse(t) * 3) : 0
    g.rect(31 + reach, 27, 4, 2, INK)
    g.rect(31 + reach, 27, 3, 1, HAZARD[1])
  },
}

/**
 * Урановая фабрика, 2×2: бак выщелачивания с мешалкой и зелёным раствором, рядом линия бочек с жёлтым кеком;
 * полосы опасности по краю и лампа радиации.
 */
export const uraniumMill: BuildingDrawing = {
  working: true,
  draw(g, t, light, _variant, working = false) {
    const tint = accent(GOOD_COLORS.uranium)
    slab(g, 0, 2, 32, 30, 3, IRON)
    for (let x = 2; x < 30; x += 4) {
      g.rect(x, 4, 2, 2, HAZARD[1])
      g.rect(x + 2, 4, 2, 2, HAZARD[0])
    }
    // Бак: раствор светится, мешалка крутится в работе.
    const cx = 12
    const cy = 16
    g.circle(cx, cy, 9, INK)
    g.circle(cx, cy, 8, IRON[3])
    g.circle(cx, cy, 6, INK)
    g.circle(cx, cy, 5, working ? tint[1] : tint[0])
    const angle = TURN * (working ? t : 0.1)
    g.line(cx - Math.cos(angle) * 4, cy - Math.sin(angle) * 4, cx + Math.cos(angle) * 4, cy + Math.sin(angle) * 4, 1, IRON[4])
    g.circle(cx, cy, 1.5, IRON[4])
    light(cx, cy, 5, working ? 0.4 + 0.3 * pulse(t * 2) : 0.1)
    // Бочки с кеком: в работе по одной загорается крышка — бочка наполнена.
    for (let i = 0; i < 3; i++) {
      const y = 9 + i * 6
      g.rect(23, y, 6, 5, INK)
      g.rect(24, y + 1, 4, 3, HAZARD[1])
      g.rect(24, y + 1, 4, 1, working && chase(t, i / 3) > 0.3 ? tint[2] : 0xf0d860)
    }
    lamp(g, light, 27, 27, 2, pulse(t * (working ? 3 : 1)))
  },
}

/**
 * Завод стержней, 2×2: пресс набивает таблетки урана в трубки, трубки лежат в кассете; зелёный огонёк
 * на прессе в работе мигает с каждым ходом, лампа радиации — по краю.
 */
export const rodPlant: BuildingDrawing = {
  working: true,
  draw(g, t, light, _variant, working = false) {
    const tint = accent(GOOD_COLORS.rods)
    slab(g, 0, 2, 32, 30, 3, IRON)
    for (let x = 2; x < 30; x += 4) {
      g.rect(x, 4, 2, 2, HAZARD[1])
      g.rect(x + 2, 4, 2, 2, HAZARD[0])
    }
    // Пресс: станина и шток, который в работе ходит вниз-вверх.
    g.rect(4, 8, 11, 14, INK)
    g.rect(5, 9, 9, 12, IRON[2])
    g.rect(5, 9, 9, 1, IRON[3])
    const stroke = working ? Math.round(pulse(t * 2) * 4) : 0
    g.rect(8, 10, 3, 5 + stroke, INK)
    g.rect(9, 10, 1, 5 + stroke, IRON[4])
    bulb(g, light, 11, 18, working ? pulse(t * 2) : 0.15)
    // Кассета: трубки со стержнями, в работе по одной загорается торец.
    g.rect(17, 8, 12, 19, INK)
    g.rect(18, 9, 10, 17, IRON[1])
    for (let i = 0; i < 4; i++) {
      const x = 19 + i * 2
      g.rect(x, 10, 1, 15, IRON[3])
      g.rect(x, 10, 1, 1, working && chase(t, i / 4) > 0.3 ? tint[2] : tint[0])
    }
    g.rect(4, 24, 11, 3, IRON[1])
    lamp(g, light, 27, 28, 1, pulse(t))
  },
}
