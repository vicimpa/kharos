import { GOOD_COLORS } from '../art/colors'
import { INK, IRON, STEEL, accent, bulb, chase, lamp, pipe, pulse, slab, tower, type BuildingDrawing } from './drawing'

const cell = accent(GOOD_COLORS.batteries)
const jet = accent(GOOD_COLORS.kerosene)

export const batteryPlant: BuildingDrawing = {
  working: true,
  draw(g, t, light, _, working) {
    slab(g, 0, 0, 32, 32, 4, STEEL)
    slab(g, 2, -2, 28, 12, 3, IRON)
    for (let i = 0; i < 4; i++) {
      const x = 3 + i * 7
      g.rect(x, 10, 5, 15, INK)
      g.rect(x + 1, 8, 3, 2, IRON[4])
      for (let k = 0; k < 4; k++) {
        const filled = working && ((t + i / 4) % 1) * 5 > k
        g.rect(x + 1, 21 - k * 3, 3, 2, cell[filled ? 2 : 0])
      }
      bulb(g, light, x + 1, 2, working ? chase(t, i / 4) : 0.1)
    }
  },
}

export const kerosenePlant: BuildingDrawing = {
  working: true,
  draw(g, t, light, _, working) {
    slab(g, 0, 1, 32, 31, 4, IRON)
    for (const [x, h] of [[6, 12], [16, 20], [26, 8]]) {
      tower(g, x, 18, 4, h, STEEL)
      for (let y = 18 - h + 4; y < 19; y += 5) g.rect(x - 4, y, 8, 2, jet[1])
      g.rect(x - 1, 21, 2, 5, IRON[4])
      bulb(g, light, x - 1, 17 - h, working ? pulse(t, x / 30) : 0.12)
    }
    pipe(g, 3, 25, 26)
  },
}

export const keroseneTank: BuildingDrawing = {
  draw(g, t, light) {
    slab(g, 0, 1, 32, 31, 3, IRON)
    for (const x of [9, 23]) {
      tower(g, x, 19, 6, 12, IRON)
      g.rect(x - 6, 14, 12, 3, jet[1])
      g.rect(x - 4, 14, 3, 3, jet[2])
    }
    pipe(g, 6, 26, 20)
    lamp(g, light, 16, 24, 2, pulse(t))
  },
}

/** Площадки с общей разметкой. Издалека их различают знак в центре и цвет кольца. */
function pad(electric: boolean): BuildingDrawing {
  const tones = electric ? cell : jet
  return {
    draw(g, t, light) {
      slab(g, 0, 1, 32, 31, 3, STEEL)
      g.circle(16, 15, 13, INK)
      g.circle(16, 15, 11, IRON[1])
      g.ring(16, 15, 11, 2, tones[1])
      for (const [i, x, y] of [[0, 2, 3], [1, 28, 3], [2, 28, 24], [3, 2, 24]]) {
        bulb(g, light, x, y, chase(t, i / 4))
      }
      if (electric) {
        g.line(18, 8, 13, 15, 3, tones[2])
        g.line(13, 15, 19, 15, 3, tones[2])
        g.line(19, 15, 14, 22, 3, tones[2])
      } else {
        for (let i = 0; i < 10; i++) g.rect(16 - (i >> 1), 8 + i, 1 + 2 * (i >> 1), 1, tones[1])
        g.circle(16, 17, 4, tones[1])
        g.circle(14, 16, 1.5, tones[2])
      }
    },
  }
}

export const charger = pad(true)
export const fuelPad = pad(false)
