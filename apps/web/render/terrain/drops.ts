import { setBlend } from '../../gl'
import { ready, uploadAtlas, type PackedAtlas, type Sprite } from '../art/atlas'
import { Pixmap } from '../art/pixmap'
import { TEXELS_PER_TILE } from '../tileScale'
import type { Pass } from '../renderer'
import { createSpriteProgram, createSprites } from '../sprites'
import { Drop, Inventory, Position } from '@kharos/sim/components'
import { GOODS, type Good, amountOf, loadOf } from '@kharos/sim/economy'
import { GOOD_COLORS } from '../art/colors'
import type { Scene } from '../../game/scene'

const INK = 0x1c1712
/** Сколько ящиков в кучке: от одного до четырёх, по тому, сколько груза лежит. Ящик — на столько единиц. */
const CRATES = 4
const PER_CRATE = 15
/** Ящики кучки: левый верхний угол и сторона в пикселях спрайта; первые кладутся первыми. */
const SPOTS = [
  [4, 7, 7],
  [9, 3, 6],
  [1, 2, 5],
  [10, 10, 5],
] as const

/** Затемняет цвет: доля яркости от 0 до 1. */
const shade = (color: number, level: number) =>
  (Math.round(((color >> 16) & 255) * level) << 16) | (Math.round(((color >> 8) & 255) * level) << 8) | Math.round((color & 255) * level)

/** Кучка ящиков: деревянные короба с полосой цвета груза, count штук. */
function drawPile(good: Good, count: number) {
  const image = new Pixmap(TEXELS_PER_TILE, TEXELS_PER_TILE)
  const band = GOOD_COLORS[good]
  for (let i = 0; i < count; i++) {
    const [x, y, side] = SPOTS[i]
    image.rect(x, y, side, side, INK)
    image.rect(x + 1, y + 1, side - 2, side - 2, 0x7a5a36)
    image.rect(x + 1, y + 1, side - 2, 1, 0x9c7646)
    // Полоса груза поперёк ящика и её тень.
    const middle = y + Math.floor(side / 2)
    image.rect(x + 1, middle - 1, side - 2, 2, band)
    image.rect(x + 1, middle + 1, side - 2, 1, shade(band, 0.6))
  }
  return image
}

/** Кучки ящиков каждого груза. */
export function dropsSprites(): Sprite[] {
  const images = GOODS.flatMap((good) => Array.from({ length: CRATES }, (_, i) => drawPile(good, i + 1)))
  // Над остовом видна связка стальных профилей с яркой перевязью.
  const metal = new Pixmap(TEXELS_PER_TILE, TEXELS_PER_TILE)
  for (const [x, y] of [[2, 9], [5, 6], [3, 3]]) {
    metal.rect(x, y, 10, 5, INK).rect(x + 1, y + 1, 8, 3, 0x566879)
    metal.rect(x + 1, y + 1, 8, 1, 0xd9f4f3).rect(x + 1, y + 3, 8, 1, 0x8397aa)
    metal.rect(x + 3, y, 2, 5, 0xffb534).rect(x + 3, y, 2, 1, 0xffec8e)
  }
  images.push(metal)
  return images.map(ready)
}

/**
 * Проход дропов: брошенный на землю груз — кучка ящиков цвета того груза, которого в ней больше всего. Чем больше
 * груза, тем больше ящиков. Ставить над покрытием и под зданиями.
 */
export function createDropsPass(gl: WebGL2RenderingContext, scene: Scene, art: PackedAtlas): Pass {
  const atlas = uploadAtlas(gl, art)
  const frameOf = (good: Good, count: number) => atlas.frames[GOODS.indexOf(good) * CRATES + count - 1]
  const program = createSpriteProgram(gl)
  const sprites = createSprites(gl, program)

  return {
    draw({ camera, width, height, view }) {
      const halfWidth = width / 2 / camera.zoom + 1
      const halfHeight = height / 2 / camera.zoom + 1
      sprites.clear()
      for (const [, position, pile, inventory] of scene.sim.world.query(Position, Drop, Inventory)) {
        if (Math.abs(position.x - camera.x) > halfWidth || Math.abs(position.y - camera.y) > halfHeight) continue
        const load = loadOf(inventory)
        if (load <= 0) continue
        const main = GOODS.reduce((best, good) => (amountOf(inventory, good) > amountOf(inventory, best) ? good : best), GOODS[0])
        const count = Math.min(CRATES, Math.max(1, Math.ceil(load / PER_CRATE)))
        const frame = pile.expires && main === 'metal' ? atlas.frames[GOODS.length * CRATES] : frameOf(main, count)
        sprites.push(position.x - camera.x, position.y - camera.y, 1, 1, frame.u, frame.v, frame.width, frame.height, 1, 1, 1, 1)
      }
      setBlend(gl, 'alpha')
      program.use(view, { uTexture: atlas.texture })
      sprites.draw()
    },
    destroy() {
      sprites.destroy()
    },
  }
}
