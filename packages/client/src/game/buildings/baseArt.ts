import { GOOD_COLORS } from '../resourceColors'
import { ART_FRAMES, BRICK, DARK, GOLD, HAZARD, INK, IRON, RUST, STEEL, TEAM, TURN, type Tones, accent, bulb, chase, lamp, pulse, slab, teamColor, tower, windows, type BuildingDrawing } from './buildingDrawing'

/**
 * Генератор: реактор под куполом с кольцом огней и два бака с подачей по трубам. Под нагрузкой огни бегут по кругу
 * и по трубам идёт топливо; станция в запасе, которой питать нечего, стоит тёмной и чуть дышит одной лампой.
 */
export const generator: BuildingDrawing = {
  working: true,
  draw(g, t, light, _variant, working = false) {
    slab(g, 0, 1, 32, 31, 3, STEEL)
    g.rect(3, 4, 26, 22, STEEL[0])
    g.rect(4, 5, 25, 21, STEEL[1])
    g.rect(4, 27, 7, 1, RUST[1])
    g.rect(21, 27, 7, 1, RUST[1])

    // Трубы от баков к реактору; под нагрузкой по ним бежит порция топлива.
    const step = Math.floor(t * ART_FRAMES) % 8
    for (const y of [8, 20]) {
      g.rect(8, y - 1, 10, 3, INK)
      g.rect(8, y, 10, 1, RUST[1])
      if (working) g.rect(9 + step, y, 2, 1, TEAM[3])
      tower(g, 6, y + 1, 3, 2, IRON)
    }

    tower(g, 21, 17, 9, 4, STEEL)
    const LIGHTS = 6
    for (let i = 0; i < LIGHTS; i++) {
      const angle = (i / LIGHTS) * TURN
      const x = Math.round(21 + Math.cos(angle) * 6.5)
      const y = Math.round(13 + Math.sin(angle) * 6.5)
      bulb(g, light, x - 1, y - 1, working ? chase(t, i / LIGHTS) : 0)
    }
    lamp(g, light, 21, 13, 3, working ? pulse(t * 2) : 0.12 + 0.1 * pulse(t))
  },
}

/**
 * Машинный завод, 3×3: сборочный цех под ребристой крышей с мостовым краном, ворота на юг и двор с пандусом,
 * где стоит выкаченная машина. Вентилятор на крыше крутится, огни над воротами бегут.
 */
export const factory: BuildingDrawing = {
  draw(g, t, light) {
    slab(g, 0, 2, 48, 46, 3, STEEL)

    // Двор: бетон с разметкой и пандус от ворот.
    g.rect(3, 30, 42, 14, IRON[1])
    g.rect(3, 30, 42, 1, IRON[0])
    for (let x = 5; x < 44; x += 6) g.rect(x, 42, 3, 1, HAZARD[1])
    g.rect(16, 30, 16, 12, IRON[0])
    for (let y = 32; y < 42; y += 3) g.rect(17, y, 14, 1, IRON[2])
    // Выкаченная машина на пандусе: корпус, гусеницы, башня.
    g.rect(19, 33, 10, 8, INK)
    g.rect(19, 33, 2, 8, IRON[0])
    g.rect(27, 33, 2, 8, IRON[0])
    g.rect(21, 34, 6, 6, TEAM[1])
    g.rect(21, 34, 6, 1, TEAM[2])
    g.circle(24, 37, 2, STEEL[3])
    g.rect(24, 31, 1, 4, INK)

    // Цех: длинный корпус с рёбрами крыши, по которой ездит кран.
    slab(g, 2, 0, 44, 30, 4, IRON)
    for (let x = 5; x <= 41; x += 4) {
      g.rect(x, 2, 1, 22, IRON[0])
      g.rect(x + 1, 2, 1, 22, IRON[2])
    }
    // Мостовой кран: балка поперёк цеха ходит вдоль него туда и обратно.
    const crane = Math.round(8 + 28 * (0.5 - 0.5 * Math.cos(TURN * t)))
    g.rect(crane - 1, 2, 4, 22, INK)
    g.rect(crane, 2, 2, 22, HAZARD[1])
    g.rect(crane - 1, 11, 4, 4, IRON[3])
    // Ворота в торце цеха.
    g.rect(16, 23, 16, 7, INK)
    g.rect(17, 24, 14, 6, DARK)
    for (let i = 0; i < 7; i++) g.rect(17 + i * 2, 22, 2, 1, teamColor(chase(t, i / 7)))

    // Вентилятор на крыше: у крыльчатки четыре лопасти, четверть оборота замыкает цикл.
    g.circle(39, 8, 5, INK)
    g.circle(39, 8, 4, IRON[0])
    const angle = t * TURN * 0.25
    for (const turn of [angle, angle + TURN / 4]) {
      const dx = Math.cos(turn) * 3.5
      const dy = Math.sin(turn) * 3.5
      g.line(39 - dx, 8 - dy, 39 + dx, 8 + dy, 1.2, IRON[3])
    }
    lamp(g, light, 7, 36, 2, pulse(t))
    lamp(g, light, 41, 36, 2, pulse(t, 0.5))
  },
}

/**
 * Генератор материи: камера синтеза с пульсирующим ядром в кольце огней, катушки по углам
 * и короткая лента, по которой готовый слиток уезжает в приёмный люк.
 */
export const matter: BuildingDrawing = {
  draw(g, t, light) {
    slab(g, 0, 1, 32, 31, 3, STEEL)

    // Лента от камеры к люку у нижнего края: за цикл по ней проезжает один слиток.
    g.rect(10, 18, 12, 10, INK)
    g.rect(11, 19, 10, 8, IRON[0])
    for (let y = 20; y < 27; y += 2) g.rect(11, y, 10, 1, IRON[1])
    const y = 17 + Math.floor(t * ART_FRAMES) % 8
    g.rect(13, y, 6, 3, INK)
    g.rect(13, y, 6, 2, GOLD[1])
    g.rect(13, y, 3, 1, GOLD[2])
    g.rect(13, y + 2, 6, 1, GOLD[0])
    g.rect(9, 25, 14, 4, INK)
    g.rect(10, 26, 12, 2, DARK)
    g.rect(10, 26, 12, 1, RUST[1])

    // Камера синтеза выше двора и выступает над основанием.
    slab(g, 3, -5, 26, 26, 5, IRON)
    g.circle(16, 6, 10, INK)
    g.circle(16, 6, 9, DARK)
    g.ring(16, 6, 8, 1.5, STEEL[2])
    // Огни кольца бегут навстречу друг другу к ядру: энергия стекается внутрь.
    const LIGHTS = 8
    for (let i = 0; i < LIGHTS; i++) {
      const angle = (i / LIGHTS) * TURN
      const x = Math.round(16 + Math.cos(angle) * 8)
      const lightY = Math.round(6 + Math.sin(angle) * 8)
      bulb(g, light, x - 1, lightY - 1, chase(t * 2, (i % 4) / 4))
    }
    // Ядро: золотое, когда материя готова, и гаснет к следующей порции.
    const glow = pulse(t * 2)
    lamp(g, light, 16, 6, 4, 0.35 + glow * 0.65)
    g.circle(16, 6, 2, GOLD[glow > 0.5 ? 1 : 0])
    if (glow > 0.8) g.rect(15, 5, 1, 1, GOLD[2])

    // Катушки по нижним углам.
    for (const [x, offset] of [[4, 0], [28, 0.5]]) {
      tower(g, x, 26, 2, 4, STEEL)
      bulb(g, light, x - 1, 20, pulse(t * 2, offset))
    }
  },
}

/** Штаб: двухъярусная цитадель с куполом-маяком, угловыми башенками и мачтой связи. */
export const command: BuildingDrawing = {
  draw(g, t, light) {
    slab(g, 0, 2, 48, 46, 3, STEEL)
    g.rect(18, 36, 12, 1, RUST[1])
    g.rect(18, 40, 12, 1, RUST[1])
    g.rect(18, 36, 1, 5, RUST[1])
    g.rect(29, 36, 1, 5, RUST[1])
    for (const [x, offset] of [[5, 0.25], [43, 0.75]]) {
      tower(g, x, 40, 3, 3, IRON)
      bulb(g, light, x - 1, 36, pulse(t, offset))
    }

    slab(g, 6, -2, 36, 36, 8, IRON)
    g.rect(20, 25, 8, 8, INK)
    g.rect(21, 26, 6, 7, DARK)
    windows(g, [9, 14, 31, 36], 27)
    for (let i = 0; i < 4; i++) bulb(g, light, 20 + i * 2, 22, chase(t, i / 4))

    slab(g, 12, -8, 24, 24, 5, STEEL)
    windows(g, [14, 19, 26, 31], 11)
    // Платформа пушки: на ней стоит турель главного здания (см. mounts в sim/buildings.ts).
    g.circle(24, 6, 9.5, INK)
    g.circle(24, 6, 8.5, IRON[1])
    g.circle(24, 6, 7, IRON[0])
    for (const [x, y] of [[17, 6], [31, 6], [24, -1], [24, 13]]) g.rect(x - 0.5, y - 0.5, 1, 1, IRON[2])
    lamp(g, light, 14, -5, 2, pulse(t))

    tower(g, 38, 20, 2, 7, IRON)
    bulb(g, light, 37, 12, chase(t * 2, 0))
  },
}

/**
 * Лаборатория, 2×2: корпус под стеклянным куполом, где висит голограмма — каркас куба, и две колбы с реактивом на
 * пристройке. В работе голограмма вращается и светится ярче, а в колбах поднимаются пузыри; в простое каркас стоит
 * тусклым, и только огонёк над входом мигает.
 */
export const lab: BuildingDrawing = {
  working: true,
  draw(g, t, light, _variant, working = false) {
    slab(g, 0, 2, 32, 30, 3, STEEL)
    // Корпус с окнами и дверью.
    slab(g, 2, 12, 20, 16, 4, IRON)
    windows(g, [4, 17], 19)
    g.rect(9, 19, 6, 6, INK)
    g.rect(10, 20, 4, 5, DARK)
    bulb(g, light, 11, 16, working ? 1 : pulse(t))

    // Стеклянный купол с голограммой.
    const GLASS: Tones = [0x123047, 0x1d4a6b, 0x2f6f96, 0x5aa0c8, 0xb8e2f5]
    g.circle(12, 10, 8, INK)
    g.circle(12, 10, 7, GLASS[0])
    g.circle(11, 9, 6, GLASS[1])
    const angle = working ? t * TURN : TURN / 8
    const corner = (k: number, lift: number) => {
      const a = angle + (k * TURN) / 4
      return [12 + Math.cos(a) * 3.5, 11 + Math.sin(a) * 1.5 - lift] as const
    }
    for (let k = 0; k < 4; k++) {
      const [x1, y1] = corner(k, 0)
      const [x2, y2] = corner(k + 1, 0)
      const [x3, y3] = corner(k, 4)
      const [x4, y4] = corner(k + 1, 4)
      g.line(x1, y1, x2, y2, 1, working ? TEAM[2] : TEAM[0])
      g.line(x3, y3, x4, y4, 1, working ? TEAM[2] : TEAM[0])
      g.line(x1, y1, x3, y3, 1, working ? TEAM[1] : TEAM[0])
    }
    light(12, 9, 3, working ? 0.7 + 0.3 * pulse(t * 2) : 0.15)
    g.rect(8, 5, 2, 1, GLASS[4])
    g.rect(7, 6, 1, 2, GLASS[3])

    // Пристройка с колбами: реактив светится, пока идёт работа, пузыри поднимаются и замыкаются по t.
    slab(g, 23, 14, 8, 14, 3, IRON)
    const LIQUID = [0x2a8f6a, 0x49d39a, 0xa8f5d0] as const
    for (const [x, offset] of [[24, 0], [28, 0.5]] as const) {
      g.rect(x, 7, 3, 9, INK)
      g.rect(x + 1, 8, 1, 7, GLASS[1])
      g.rect(x + 1, 11, 1, 4, working ? LIQUID[1] : LIQUID[0])
      if (working) {
        const rise = ((t * 2 + offset) % 1) * 3
        g.rect(x + 1, Math.round(13 - rise), 1, 1, LIQUID[2])
      }
      g.rect(x, 6, 3, 1, IRON[3])
    }
    light(26, 12, 2, working ? 0.5 + 0.2 * pulse(t, 0.3) : 0)
  },
}

/**
 * Аэродром, 4×3: взлётная полоса с разметкой и бегущими огнями вдоль неё, ангар с полукруглой крышей и открытыми
 * воротами, где стоит самолёт, и диспетчерская вышка с вращающимся маяком.
 */
export const airfield: BuildingDrawing = {
  draw(g, t, light) {
    slab(g, 0, 2, 64, 46, 3, STEEL)

    // Полоса вдоль нижнего края: асфальт, осевая разметка, огни по краям бегут к торцу.
    g.rect(3, 30, 58, 13, INK)
    g.rect(4, 31, 56, 11, 0x23262b)
    for (let x = 7; x < 58; x += 7) g.rect(x, 36, 4, 1, 0xd8d2bf)
    g.rect(5, 32, 1, 9, 0xd8d2bf)
    g.rect(58, 32, 1, 9, 0xd8d2bf)
    const LIGHTS = 8
    for (let i = 0; i < LIGHTS; i++) {
      const x = 7 + i * 7
      bulb(g, light, x, 30, chase(t, i / LIGHTS))
      bulb(g, light, x, 41, chase(t, i / LIGHTS))
    }

    // Ангар: полукруглая крыша с рёбрами и открытые ворота.
    slab(g, 3, 1, 34, 28, 4, IRON)
    for (let x = 6; x < 35; x += 4) {
      g.rect(x, 3, 1, 18, IRON[0])
      g.rect(x + 1, 3, 1, 18, IRON[2])
    }
    g.rect(9, 18, 22, 10, INK)
    g.rect(10, 19, 20, 9, DARK)
    // Самолёт в воротах носом наружу.
    g.rect(19, 20, 2, 8, STEEL[3])
    g.rect(13, 23, 14, 2, STEEL[2])
    g.rect(17, 20, 6, 1, STEEL[2])
    g.rect(19, 27, 2, 1, TEAM[2])

    // Вышка: тонкая башня, остеклённая кабина и маяк на крыше.
    tower(g, 52, 22, 3, 12, STEEL)
    g.rect(46, 4, 13, 7, INK)
    g.rect(47, 5, 11, 5, TEAM[1])
    g.rect(47, 5, 11, 1, TEAM[2])
    const sweep = Math.cos(TURN * t)
    g.rect(52 + Math.round(sweep * 3), 2, 2, 2, TEAM[3])
    lamp(g, light, 52, 1, 1, pulse(t * 2))
    lamp(g, light, 42, 24, 2, pulse(t, 0.5))
  },
}

/** Радар: мачта с вращающейся тарелкой и аппаратная будка. */
export const radar: BuildingDrawing = {
  draw(g, t, light) {
    slab(g, 0, 2, 32, 30, 3, STEEL)
    g.rect(3, 5, 26, 21, STEEL[0])
    g.rect(4, 6, 25, 20, STEEL[1])
    bulb(g, light, 4, 6, chase(t, 0))
    bulb(g, light, 26, 23, chase(t, 0.5))

    slab(g, 3, 15, 11, 12, 4, IRON)
    windows(g, [5, 9], 22)
    lamp(g, light, 8, 18, 1, pulse(t * 2))

    tower(g, 20, 17, 6, 7, IRON)
    // Тарелка видна под наклоном: по вертикали всё сжато.
    const angle = t * TURN
    const [dx, dy] = [Math.cos(angle), Math.sin(angle) * 0.65]
    const [px, py] = [-Math.sin(angle) * 9, Math.cos(angle) * 9 * 0.65]
    const cx = 20
    const cy = 8
    g.line(cx - px, cy - py, cx + px, cy + py, 5, INK)
    g.line(cx - px, cy - py, cx + px, cy + py, 3, IRON[3])
    g.line(cx - px + dx, cy - py + dy, cx + px + dx, cy + py + dy, 1.2, IRON[4])
    g.line(cx, cy, cx + dx * 5, cy + dy * 5, 1.2, IRON[1])
    g.rect(Math.round(cx + dx * 5) - 1, Math.round(cy + dy * 5) - 1, 2, 2, TEAM[3])
  },
}

/** Ветроуловитель: широкая шахта с крыльчаткой. */
export const windtrap: BuildingDrawing = {
  draw(g, t, light) {
    slab(g, 0, 2, 32, 30, 3, STEEL)
    for (const x of [3, 25]) {
      g.rect(x, 5, 4, 1, RUST[1])
      g.rect(x, 26, 4, 1, RUST[1])
    }

    tower(g, 16, 17, 11, 4, STEEL)
    g.circle(16, 13, 8, INK)
    g.circle(16, 13, 7, DARK)
    // Четыре лопасти: четверть оборота замыкает цикл.
    const angle = t * TURN * 0.25
    for (const turn of [angle, angle + TURN / 4]) {
      const dx = Math.cos(turn) * 7
      const dy = Math.sin(turn) * 7
      g.line(16 - dx, 13 - dy, 16 + dx, 13 + dy, 2, IRON[2])
    }
    lamp(g, light, 16, 13, 2, pulse(t * 2))
  },
}

/**
 * Казармы, 3×2: два спальных корпуса с плоскими крышами, между ними штаб со знаменем, перед ними плац
 * с разметкой строя. По плацу ходит часовой.
 */
export const barracks: BuildingDrawing = {
  draw(g, t, light) {
    slab(g, 0, 2, 48, 30, 3, STEEL)

    // Плац: песчаная площадка с точками строя.
    g.rect(3, 19, 42, 9, 0x6b5a3e)
    g.rect(3, 19, 42, 1, 0x4d4030)
    for (let x = 7; x < 44; x += 5) for (const y of [22, 25]) g.rect(x, y, 1, 1, 0x8f7a55)
    // Часовой ходит вдоль плаца туда и обратно.
    const walk = Math.round(6 + 34 * (0.5 - 0.5 * Math.cos(TURN * t)))
    g.rect(walk, 22, 3, 3, INK)
    g.rect(walk + 1, 23, 1, 1, TEAM[2])

    // Спальные корпуса по бокам: крыши с вентиляцией.
    for (const x of [2, 31]) {
      slab(g, x, 3, 15, 15, 3, IRON)
      g.rect(x + 2, 6, 11, 1, IRON[0])
      g.rect(x + 2, 10, 11, 1, IRON[0])
      g.rect(x + 6, 7, 3, 2, IRON[3])
    }
    // Штаб посередине со знаменем команды.
    slab(g, 17, 1, 14, 17, 3, STEEL)
    g.rect(19, 3, 10, 9, TEAM[1])
    g.rect(19, 3, 10, 2, TEAM[2])
    g.rect(23, 6, 2, 3, TEAM[3])
    g.rect(21, 13, 6, 2, INK)
    bulb(g, light, 18, 15, pulse(t))
    bulb(g, light, 28, 15, pulse(t, 0.5))
  },
}

/**
 * Ремонтная станция, 3×3: площадка обслуживания в жёлто-чёрной разметке с поворотным кругом, над ней портал,
 * по балке которого ездит сварочная головка и сыплет искрами; в углу — будка оператора и стойка баллонов.
 */
export const repairStation: BuildingDrawing = {
  draw(g, t, light) {
    slab(g, 0, 2, 48, 46, 3, STEEL)

    // Площадка: разметка по краю и поворотный круг посередине.
    g.rect(3, 12, 32, 31, INK)
    g.rect(4, 13, 30, 29, HAZARD[0])
    for (let i = 0; i < 30; i += 4) {
      g.rect(4 + i, 13, 2, 2, HAZARD[1])
      g.rect(4 + i, 40, 2, 2, HAZARD[1])
    }
    for (let i = 0; i < 26; i += 4) {
      g.rect(4, 15 + i, 2, 2, HAZARD[1])
      g.rect(32, 15 + i, 2, 2, HAZARD[1])
    }
    g.rect(7, 16, 24, 23, IRON[1])
    g.circle(19, 27, 10, INK)
    g.circle(19, 27, 9, IRON[2])
    g.circle(19, 27, 7, IRON[1])
    // Круг медленно поворачивается: по нему бегут четыре метки.
    for (let i = 0; i < 4; i++) {
      const a = TURN * (t + i / 4)
      g.rect(Math.round(19 + Math.cos(a) * 8) - 1, Math.round(27 + Math.sin(a) * 8) - 1, 2, 2, IRON[4])
    }
    g.rect(16, 24, 6, 6, IRON[3])
    g.rect(17, 25, 4, 4, IRON[2])

    // Портал: две стойки и балка поперёк площадки.
    for (const x of [5, 31]) {
      g.rect(x - 1, 8, 4, 30, INK)
      g.rect(x, 9, 2, 28, HAZARD[1])
      g.rect(x, 9, 1, 28, 0xf0d060)
    }
    g.rect(4, 7, 30, 5, INK)
    g.rect(5, 8, 28, 3, IRON[3])
    g.rect(5, 8, 28, 1, IRON[4])
    // Головка ездит по балке туда и обратно; трос опускает её к кругу.
    const head = Math.round(19 + Math.sin(TURN * t) * 9)
    g.rect(head - 3, 6, 6, 6, INK)
    g.rect(head - 2, 7, 4, 4, STEEL[3])
    g.rect(head, 12, 1, 9, IRON[0])
    g.rect(head - 1, 21, 3, 3, INK)
    g.rect(head, 22, 1, 1, TEAM[3])
    // Искры сварки вспыхивают и разлетаются вниз.
    const spark = chase(t * 4, 0)
    light(head, 23, 3, 0.3 + 0.7 * spark)
    if (spark > 0.2) {
      g.rect(head - 2, 24, 1, 1, 0xfff0b0)
      g.rect(head + 2, 25, 1, 1, 0xffd36a)
      g.rect(head - 1, 26, 1, 1, 0xf08a2a)
    }

    // Будка оператора с окном и стойка баллонов.
    slab(g, 36, 6, 10, 16, 4, IRON)
    g.rect(38, 9, 6, 3, TEAM[1])
    g.rect(38, 9, 6, 1, TEAM[2])
    lamp(g, light, 41, 4, 1, pulse(t * 2))
    for (let i = 0; i < 3; i++) {
      tower(g, 38 + i * 3, 38, 1, 8, i === 1 ? BRICK : STEEL)
    }
    for (let i = 0; i < 3; i++) bulb(g, light, 37, 25 + i * 4, chase(t, i / 3))
  },
}

/**
 * Накопитель энергии, 2×2: шесть банок в стойке под общей шиной; по банкам снизу вверх бежит заряд цвета
 * команды, на конце шины мигает огонёк.
 */
export const accumulator: BuildingDrawing = {
  draw(g, t, light) {
    const tint = accent(GOOD_COLORS.lithium)
    slab(g, 0, 2, 32, 30, 3, STEEL)
    // Шина над банками.
    g.rect(3, 4, 26, 3, INK)
    g.rect(4, 5, 24, 1, RUST[2])
    for (let i = 0; i < 6; i++) {
      const x = 4 + (i % 3) * 8
      const y = 8 + Math.floor(i / 3) * 10
      g.rect(x, y, 7, 9, INK)
      g.rect(x + 1, y + 1, 5, 7, STEEL[2])
      g.rect(x + 1, y + 1, 1, 7, STEEL[3])
      g.rect(x + 2, y, 3, 1, tint[1])
      // Заряд: столбик растёт и опадает, у каждой банки со своим сдвигом.
      const level = Math.round(pulse(t, i / 6) * 5)
      if (level > 0) g.rect(x + 3, y + 7 - level, 2, level, teamColor(0.5 + 0.1 * level))
    }
    bulb(g, light, 27, 4, pulse(t * 2))
  },
}

/**
 * Реактор, 3×3: герметичный купол над активной зоной, градирня с паром и щит с полосами опасности. Пока горит
 * стержень, из окна купола идёт синее свечение, огни по кольцу бегут, а градирня парит.
 */
export const reactor: BuildingDrawing = {
  working: true,
  draw(g, t, light, _variant, working = false) {
    const CONCRETE: Tones = [0x5a5650, 0x837e76, 0xa8a299, 0xc8c2b8, 0xe6e1d8]
    const GLOW = [0x1a3a8a, 0x3f8cff, 0xbfe4ff] as const
    slab(g, 0, 2, 48, 46, 4, CONCRETE)
    for (let x = 2; x < 46; x += 4) {
      g.rect(x, 42, 2, 2, HAZARD[1])
      g.rect(x + 2, 42, 2, 2, HAZARD[0])
    }
    // Градирня справа: широкое основание, сужение и пар над ней.
    tower(g, 36, 26, 8, 10, CONCRETE)
    g.circle(36, 16, 6, INK)
    g.circle(36, 16, 5, CONCRETE[0])
    if (working) {
      for (let i = 0; i < 3; i++) {
        const rise = ((t + i / 3) % 1) * 10
        g.circle(36 + (i - 1) * 2, 14 - rise, 3 + rise * 0.3, i % 2 ? 0xdfe6ea : 0xf4f7f9)
      }
    }
    // Купол над активной зоной слева: окно со свечением и кольцо огней.
    tower(g, 16, 26, 12, 4, STEEL)
    const level = working ? 0.6 + 0.4 * pulse(t * 2) : 0.1
    g.rect(13, 18, 7, 5, INK)
    g.rect(14, 19, 5, 3, working ? GLOW[1] : GLOW[0])
    if (working) g.rect(15, 20, 3, 1, GLOW[2])
    light(16, 20, 6, level * 0.8)
    const LIGHTS = 8
    for (let i = 0; i < LIGHTS; i++) {
      const angle = (i / LIGHTS) * TURN
      const x = Math.round(16 + Math.cos(angle) * 9)
      const y = Math.round(22 + Math.sin(angle) * 9)
      bulb(g, light, x - 1, y - 1, working ? chase(t, i / LIGHTS) : 0.1)
    }
    // Трубы от купола к градирне.
    g.rect(27, 30, 4, 3, INK)
    g.rect(27, 31, 4, 1, RUST[1])
    lamp(g, light, 6, 38, 2, pulse(t * (working ? 2 : 1)))
  },
}
