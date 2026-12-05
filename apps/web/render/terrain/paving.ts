import { setBlend } from '../../gl'
import { Terrain, peakOf, terrainAt } from '@kharos/engine/terrain'
import { ready, uploadAtlas, type PackedAtlas, type Sprite } from '../art/atlas'
import { Pixmap } from '../art/pixmap'
import { TEXELS_PER_TILE } from '../tileScale'
import type { Pass } from '../renderer'
import { createSpriteProgram, createSprites } from '../sprites'
import type { GameView } from '@kharos/sim'
import { Dig, Pave, Position } from '@kharos/sim/components'
import { NO_PAVE, type PaveKind, paveKindOf, peakTiles } from '@kharos/sim/terrain'
import type { Scene } from '../../game/scene'

/** Недостроенное и разбираемое покрытие просвечивает: видно, что над ним работают. */
const UNFINISHED_ALPHA = 0.45
/** Тайлы землеройной работы: плита фундамента в оранжевом, полупрозрачная (множители уже умножены на альфу). */
const DIG_TINT = [0.5, 0.28, 0.08, 0.5] as const

/** Соседи тайла битами: сверху, справа, снизу, слева. Край рисуется там, где соседа нет. */
const UP = 1
const RIGHT = 2
const DOWN = 4
const LEFT = 8

/** Простое воспроизводимое случайное число от 0 до 1 по двум целым. */
function noise(a: number, b: number) {
  const value = Math.sin(a * 127.1 + b * 311.7) * 43758.5453
  return value - Math.floor(value)
}

/** Фундамент: бетонная плита со швами по краю и болтами по углам. Соседние плиты сливаются в площадку. */
function drawFoundation(mask: number) {
  const image = new Pixmap(TEXELS_PER_TILE, TEXELS_PER_TILE)
  image.rect(0, 0, TEXELS_PER_TILE, TEXELS_PER_TILE, 0x8d8a82)
  for (let i = 0; i < 18; i++) image.rect(Math.floor(noise(i, 1) * 16), Math.floor(noise(i, 2) * 16), 1, 1, noise(i, 3) < 0.5 ? 0x7d7a73 : 0x9c998f)
  // Шов между плитами — тонкий, край площадки — тёмный бордюр.
  const edge = (open: boolean) => (open ? 0x4f4c47 : 0x77746d)
  image.rect(0, 0, TEXELS_PER_TILE, 1, edge(!(mask & UP)))
  image.rect(0, TEXELS_PER_TILE - 1, TEXELS_PER_TILE, 1, edge(!(mask & DOWN)))
  image.rect(0, 0, 1, TEXELS_PER_TILE, edge(!(mask & LEFT)))
  image.rect(TEXELS_PER_TILE - 1, 0, 1, TEXELS_PER_TILE, edge(!(mask & RIGHT)))
  for (const [x, y] of [[3, 3], [12, 3], [3, 12], [12, 12]]) image.rect(x, y, 1, 1, 0x5d5a54)
  return image
}

/** Дорога: укатанное покрытие с зернистостью, по открытым сторонам — бордюр. */
function drawRoad(mask: number) {
  const image = new Pixmap(TEXELS_PER_TILE, TEXELS_PER_TILE)
  image.rect(0, 0, TEXELS_PER_TILE, TEXELS_PER_TILE, 0x45403b)
  for (let i = 0; i < 24; i++) image.rect(Math.floor(noise(i, 7) * 16), Math.floor(noise(i, 8) * 16), 1, 1, noise(i, 9) < 0.5 ? 0x3a3632 : 0x524c46)
  const curb = 0x8c8273
  if (!(mask & UP)) image.rect(0, 0, TEXELS_PER_TILE, 2, curb)
  if (!(mask & DOWN)) image.rect(0, TEXELS_PER_TILE - 2, TEXELS_PER_TILE, 2, curb)
  if (!(mask & LEFT)) image.rect(0, 0, 2, TEXELS_PER_TILE, curb)
  if (!(mask & RIGHT)) image.rect(TEXELS_PER_TILE - 2, 0, 2, TEXELS_PER_TILE, curb)
  return image
}

/** Мост: настил из досок поперёк хода на сваях, по открытым сторонам — перила. */
function drawBridge(mask: number) {
  const image = new Pixmap(TEXELS_PER_TILE, TEXELS_PER_TILE)
  const across = !(mask & (LEFT | RIGHT)) && !!(mask & (UP | DOWN))
  for (let i = 0; i < TEXELS_PER_TILE; i += 4) {
    const tone = i % 8 ? 0x6e4b2c : 0x7d5733
    if (across) image.rect(0, i, TEXELS_PER_TILE, 3, tone)
    else image.rect(i, 0, 3, TEXELS_PER_TILE, tone)
  }
  // Щели между досками.
  for (let i = 3; i < TEXELS_PER_TILE; i += 4) {
    if (across) image.rect(0, i, TEXELS_PER_TILE, 1, 0x3b2a1a)
    else image.rect(i, 0, 1, TEXELS_PER_TILE, 0x3b2a1a)
  }
  const rail = 0x2f2a26
  const post = 0x8f8a80
  if (!(mask & UP)) {
    image.rect(0, 0, TEXELS_PER_TILE, 2, rail)
    image.rect(1, 0, 2, 2, post)
    image.rect(TEXELS_PER_TILE - 3, 0, 2, 2, post)
  }
  if (!(mask & DOWN)) {
    image.rect(0, TEXELS_PER_TILE - 2, TEXELS_PER_TILE, 2, rail)
    image.rect(1, TEXELS_PER_TILE - 2, 2, 2, post)
    image.rect(TEXELS_PER_TILE - 3, TEXELS_PER_TILE - 2, 2, 2, post)
  }
  if (!(mask & LEFT)) {
    image.rect(0, 0, 2, TEXELS_PER_TILE, rail)
    image.rect(0, 1, 2, 2, post)
    image.rect(0, TEXELS_PER_TILE - 3, 2, 2, post)
  }
  if (!(mask & RIGHT)) {
    image.rect(TEXELS_PER_TILE - 2, 0, 2, TEXELS_PER_TILE, rail)
    image.rect(TEXELS_PER_TILE - 2, 1, 2, 2, post)
    image.rect(TEXELS_PER_TILE - 2, TEXELS_PER_TILE - 3, 2, 2, post)
  }
  return image
}

/** Картинки покрытия: на каждый вид — по одной на каждый набор соседей. */
const LOOKS = ['foundation', 'road', 'bridge'] as const
type Look = (typeof LOOKS)[number]
export const PAVE_ART: Record<Look, (mask: number) => Pixmap> = { foundation: drawFoundation, road: drawRoad, bridge: drawBridge }

/** Вид покрытия на тайле: что на нём кладут или разбирают, а нет работы — готовое. Заменяемое рисуется новым. */
function kindAt(sim: GameView, x: number, y: number): PaveKind | undefined {
  const entity = sim.paving.at(x, y)
  const work = entity === undefined ? undefined : sim.world.get(entity, Pave)?.kind
  if (work !== undefined) return work
  const code = sim.paving.laid(x, y)
  return code === NO_PAVE ? undefined : paveKindOf(code)
}

/** Тайлы покрытия на все сочетания соседей. */
export function pavingSprites(): Sprite[] {
  const images = LOOKS.flatMap((look) => Array.from({ length: 16 }, (_, mask) => PAVE_ART[look](mask)))
  return images.map(ready)
}

/**
 * Проход покрытия: фундамент, дороги и мосты. Покрытие лежит на земле — ставить сразу над месторождениями,
 * под следами и зданиями. Дорога по болоту рисуется мостом. Обходит не сущности, а тайлы на экране.
 */
export function createPavingPass(gl: WebGL2RenderingContext, scene: Scene, art: PackedAtlas): Pass {
  const atlas = uploadAtlas(gl, art)
  const frameOf = (look: Look, mask: number) => atlas.frames[LOOKS.indexOf(look) * 16 + mask]
  const program = createSpriteProgram(gl)
  const sprites = createSprites(gl, program)

  return {
    draw({ camera, width, height, view }) {
      const { sim } = scene
      const halfWidth = width / 2 / camera.zoom
      const halfHeight = height / 2 / camera.zoom
      const left = Math.floor(camera.x - halfWidth)
      const right = Math.ceil(camera.x + halfWidth)
      const top = Math.floor(camera.y - halfHeight)
      const bottom = Math.ceil(camera.y + halfHeight)

      sprites.clear()
      for (let y = top; y <= bottom; y++) {
        for (let x = left; x <= right; x++) {
          const kind = kindAt(sim, x, y)
          if (kind === undefined) continue
          const same = (dx: number, dy: number) => kindAt(sim, x + dx, y + dy) === kind
          const mask = (same(0, -1) ? UP : 0) | (same(1, 0) ? RIGHT : 0) | (same(0, 1) ? DOWN : 0) | (same(-1, 0) ? LEFT : 0)
          const look: Look = kind === 'foundation' ? 'foundation' : terrainAt(sim.land, x, y) === Terrain.Swamp ? 'bridge' : 'road'
          const frame = frameOf(look, mask)
          // Готовое — плотно; что кладут или разбирают — бледнее.
          const alpha = sim.paving.at(x, y) === undefined ? 1 : UNFINISHED_ALPHA
          sprites.push(x - camera.x, y - camera.y, 1, 1, frame.u, frame.v, frame.width, frame.height, alpha, alpha, alpha, alpha)
        }
      }
      // Землеройные работы: гору подсвечивают целиком, обрыв — по тайлу кромки.
      const slab = frameOf('foundation', 15)
      for (const [, dig, position] of sim.world.query(Dig, Position)) {
        const radius = dig.kind === 'peak' ? peakOf(sim.land, position.x, position.y)?.radius : undefined
        const tiles = radius === undefined ? [position.x, position.y] : peakTiles(sim, { x: dig.peakX, y: dig.peakY, radius })
        for (let i = 0; i < tiles.length; i += 2) {
          if (tiles[i] < left || tiles[i] > right || tiles[i + 1] < top || tiles[i + 1] > bottom) continue
          sprites.push(tiles[i] - camera.x, tiles[i + 1] - camera.y, 1, 1, slab.u, slab.v, slab.width, slab.height, ...DIG_TINT)
        }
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
