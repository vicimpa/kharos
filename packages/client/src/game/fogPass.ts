import { createTexture, setBlend, type Texture } from '../gl'
import type { Pass } from '../render/renderer'
import { createSpriteProgram, createSprites } from '../render/sprites'
import type { Scene } from './scene'
import type { VisionField } from '@kharos/sim-ts/vision'

/** Насколько тёмен тайл: не разведанный, разведанный и тот, что виден сейчас. */
const FOG_ALPHA = [240, 128, 0] as const
/** Рамка вокруг карты в текстуре, в тайлах: вечно неразведанное. */
const FRAME = 1

/**
 * Туман войны: чего игрок не видит, затемнено — разведанное наполовину, остальное почти дочерна. Тайл — пиксель
 * текстуры, а сглаживание между пикселями даёт мягкий край обзора. За краем карты — тот же неразведанный туман,
 * только он не рассеивается никогда: в текстуре вокруг карты рамка неразведанных тайлов, а дальше её растягивает
 * CLAMP_TO_EDGE. Поэтому и край мира размыт так же, как край обзора. Без тумана (витрина) тёмен только край мира.
 * Рисуется одним спрайтом на весь экран. Ставить над миром, под выделением и курсором.
 */
export function createFogPass(gl: WebGL2RenderingContext, scene: Scene): Pass {
  const program = createSpriteProgram(gl)
  const sprites = createSprites(gl, program)
  let texture: Texture | null = null
  let size = { width: 0, height: 0 }
  let pixels = new Uint8Array(0)
  /** Что уже лежит в текстуре: номер изменения обзора и записанный прямоугольник. */
  let written = { changed: -1, left: 0, top: 0, right: 0, bottom: 0, field: null as VisionField | null }

  return {
    draw({ camera, width, height, view }) {
      const { sim, player } = scene
      const { bounds } = sim
      const mapWidth = bounds.right - bounds.left
      const mapHeight = bounds.bottom - bounds.top
      const textureWidth = mapWidth + FRAME * 2
      const textureHeight = mapHeight + FRAME * 2
      if (!texture || size.width !== mapWidth || size.height !== mapHeight) {
        texture?.destroy()
        // Всё неразведано, пока не записано иное: рамка такой и останется.
        const blank = new Uint8Array(textureWidth * textureHeight * 4)
        for (let i = 3; i < blank.length; i += 4) blank[i] = FOG_ALPHA[0]
        texture = createTexture(gl, { width: textureWidth, height: textureHeight, data: blank, filter: 'linear' })
        size = { width: mapWidth, height: mapHeight }
        written = { ...written, changed: -1 }
      }
      const field = sim.vision.field(player)
      const { changed } = field

      // В текстуру пишется только видимая часть карты с запасом в тайл: сглаживанию нужны соседи.
      const halfWidth = width / 2 / camera.zoom
      const halfHeight = height / 2 / camera.zoom
      const left = Math.max(bounds.left, Math.floor(camera.x - halfWidth) - 1)
      const right = Math.min(bounds.right, Math.ceil(camera.x + halfWidth) + 1)
      const top = Math.max(bounds.top, Math.floor(camera.y - halfHeight) - 1)
      const bottom = Math.min(bounds.bottom, Math.ceil(camera.y + halfHeight) + 1)
      const moved = left < written.left || right > written.right || top < written.top || bottom > written.bottom
      if (right > left && bottom > top && (changed !== written.changed || moved || field !== written.field)) {
        const dirty = moved || field !== written.field ? bounds : field.dirtySince(written.changed)
        if (dirty) {
          const x0 = Math.max(left, dirty.left)
          const y0 = Math.max(top, dirty.top)
          const w = Math.min(right, dirty.right) - x0
          const h = Math.min(bottom, dirty.bottom) - y0
          if (w > 0 && h > 0) {
            if (pixels.length < w * h * 4) pixels = new Uint8Array(w * h * 4)
            for (let y = 0; y < h; y++) {
              const row = (y + y0 - bounds.top) * mapWidth + x0 - bounds.left
              for (let x = 0; x < w; x++) pixels[(y * w + x) * 4 + 3] = FOG_ALPHA[field.at(row + x)]
            }
            texture.write(pixels.subarray(0, w * h * 4), x0 - bounds.left + FRAME, y0 - bounds.top + FRAME, w, h)
          }
        }
        written = { changed, left, top, right, bottom, field }
      }

      // Спрайт — весь экран с запасом в тайл; кадр выходит за текстуру там, где экран выходит за рамку.
      const fromX = camera.x - halfWidth - 1
      const fromY = camera.y - halfHeight - 1
      const spanX = halfWidth * 2 + 2
      const spanY = halfHeight * 2 + 2
      const originX = bounds.left - FRAME
      const originY = bounds.top - FRAME
      sprites.clear()
      sprites.push(
        fromX - camera.x,
        fromY - camera.y,
        spanX,
        spanY,
        (fromX - originX) / textureWidth,
        (fromY - originY) / textureHeight,
        spanX / textureWidth,
        spanY / textureHeight,
        1,
        1,
        1,
        1,
      )
      setBlend(gl, 'alpha')
      program.use(view, { uTexture: texture })
      sprites.draw()
    },
    destroy() {
      sprites.destroy()
      program.destroy()
      texture?.destroy()
    },
  }
}
