import { shuttlePass } from './shuttle'
import { setBlend } from '../../gl'
import { uploadAtlas } from '../art/atlas'
import type { Pass } from '../renderer'
import { createSpriteProgram, createSprites } from '../sprites'
import { snapToTexel, TEXELS_PER_TILE } from '../tileScale'
import type { Entity } from '@kharos/engine/ecs'
import { TURN, wrap } from '@kharos/sim'
import { type ShotKind, WEAPONS, weaponOf } from '@kharos/sim/combat'
import { Armed, Attached, Building, Converting, Ghost, Owner, Position, Turret, Unit } from '@kharos/sim/components'
import { alliesOf } from '@kharos/sim/players'
import type { UnitType } from '@kharos/sim/units'
import { drawnAltitude, drawnAngle, drawnPosition } from '../interpolation'
import type { Scene } from '../../game/scene'
import type { UnitsArt } from './atlas'
import { GAIT_PHASES, GAIT_STEP, TEAM_NAMES, TEAM_PALETTE, TURRET_FRAME, UNIT_DIRECTIONS, UNIT_FRAME, UNIT_GAITS, UNIT_LIGHTS } from './art'

/** Сторона спрайта юнита в тайлах. */
const SPRITE_TILES = UNIT_FRAME / TEXELS_PER_TILE
const TURRET_TILES = TURRET_FRAME / TEXELS_PER_TILE
const SHADOW_ALPHA = 0.4
/** Непрозрачность призрака юнита в редакторе. */
const GHOST_ALPHA = 0.55
/** Тень — силуэт юнита, сдвинутый вправо вниз на столько тайлов. */
const SHADOW_SHIFT = 2 / TEXELS_PER_TILE
/** Летающий высоко: его тень бледнее и лежит дальше. */
const AIR_SHADOW_ALPHA = 0.25
const AIR_SHADOW_SHIFT = 10 / TEXELS_PER_TILE
const shadowShift = (altitude: number) => SHADOW_SHIFT + (AIR_SHADOW_SHIFT - SHADOW_SHIFT) * altitude
const shadowAlpha = (altitude: number) => SHADOW_ALPHA + (AIR_SHADOW_ALPHA - SHADOW_ALPHA) * altitude
/** На сколько тайлов за край экрана юнит ещё рисуется: его самого не видно, но луч фар дотягивается. */
const LIGHT_REACH = 7
/** На сколько пикселей спрайта выстрел отбрасывает стрелка или турель назад, смотря чем он стреляет. */
const RECOIL: Record<ShotKind, number> = { bullet: 0.7, rocket: 1.2, shell: 2.5, laser: 1, arc: 0, flame: 0 }
/** За сколько тиков после выстрела ствол возвращается на место; у скорострельных — до следующего выстрела. */
const RECOIL_TICKS = 4
/** Счётчики пути юнитов, не попадавших на экран столько кадров, забываются. */
const FORGET_FRAMES = 120

/**
 * Проходы юнитов и турелей: наземные юниты рисуются под зданиями, установленные на зданиях турели — поверх
 * своих оснований, а летающие юниты — выше них. Картинки у проходов общие.
 */
export function createUnitsPasses(gl: WebGL2RenderingContext, scene: Scene, art: UnitsArt): { ground: Pass; emplacements: Pass; air: Pass } {
  const atlas = uploadAtlas(gl, art.atlas)
  /** Номер кадра поворота для угла. */
  const directionOf = (facing: number) => ((Math.round((facing / TURN) * UNIT_DIRECTIONS) % UNIT_DIRECTIONS) + UNIT_DIRECTIONS) % UNIT_DIRECTIONS

  const program = createSpriteProgram(gl, false, TEAM_PALETTE.length / 3)
  /** Ничьё (игрок 0) — серым. */
  const greyProgram = createSpriteProgram(gl, true, TEAM_PALETTE.length / 3)
  const uniforms = { uTexture: atlas.texture, uPalette: TEAM_PALETTE }

  /**
   * Сколько юнит прошёл, в тайлах: от этого крутятся колёса, бегут гусеницы и шагают ноги. Считается по тому,
   * где юнит нарисован, и только пока он на экране.
   */
  const walked = new Map<Entity, { x: number; y: number; distance: number; seen: number }>()
  let frame = 0
  /** Кадр анимации хода юнита, нарисованного в (x, y). */
  const phaseOf = (entity: Entity, type: UnitType, x: number, y: number) => {
    const gait = UNIT_GAITS[type]
    if (gait === 'air') return 0
    let track = walked.get(entity)
    if (!track) walked.set(entity, (track = { x, y, distance: 0, seen: frame }))
    const step = Math.hypot(x - track.x, y - track.y)
    // Скачок больше тайла за кадр — не ход: юнит вернулся на экран издалека или номер достался новому.
    if (step < 1) track.distance += step
    track.x = x
    track.y = y
    track.seen = frame
    // Стоящий пехотинец стоит прямо, а колёса и гусеницы замирают, где остановились.
    if (gait === 'legs' && step <= 1e-6) return 0
    return Math.floor(track.distance / GAIT_STEP[gait]) % GAIT_PHASES
  }

  /** Смещение стрелка в текселях при отдаче. Ствол возвращается на место за RECOIL_TICKS. */
  const recoilPixels = (entity: Entity) => {
    const { world, time } = scene.sim
    const armed = world.get(entity, Armed)
    const type = armed && armed.cooldown > 0 ? weaponOf(scene.sim, entity) : undefined
    if (!armed || !type) return 0
    const weapon = WEAPONS[type]
    const reload = Math.max(1, Math.round(weapon.reload / time.step))
    const since = reload - armed.cooldown + time.alpha
    const back = Math.min(RECOIL_TICKS, reload)
    return since < back ? RECOIL[weapon.shot] * (1 - since / back) : 0
  }

  /** Цвет спрайта: призрак (юнит, который редактор поставит по щелчку) полупрозрачный, а где ему не встать — красный. */
  const tint = (ghost: { blocked: boolean } | undefined): [number, number, number, number] =>
    !ghost ? [1, 1, 1, 1] : ghost.blocked ? [GHOST_ALPHA, GHOST_ALPHA * 0.3, GHOST_ALPHA * 0.3, GHOST_ALPHA] : [GHOST_ALPHA, GHOST_ALPHA, GHOST_ALPHA, GHOST_ALPHA]

  const layer = (kind: 'ground' | 'emplacements' | 'air'): Pass => {
    const air = kind === 'air'
    const emplacements = kind === 'emplacements'
    // Тени лежат под всеми юнитами, иначе тень соседа ляжет на кабину.
    const shadows = createSprites(gl, program, true)
    const sprites = createSprites(gl, program, true)
    const neutral = createSprites(gl, greyProgram, true)
    const port = air ? shuttlePass(gl, scene, angle => atlas.frames[art.sheets.shuttle + directionOf(angle)], sprites, shadows) : undefined

    return {
      draw(drawFrame) {
        const { camera, width, height, view, lights } = drawFrame
        const { world, time } = scene.sim
        // Союзники — зелёные, см. allies.ts: своих от союзников на карте видно с одного взгляда.
        const friends = alliesOf(scene.sim, scene.player)
        const teamIndex = (owner: number) => TEAM_NAMES.indexOf(!owner || owner === scene.player ? 'own' : friends.includes(owner) ? 'ally' : 'foe')
        const halfWidth = width / 2 / camera.zoom + LIGHT_REACH
        const halfHeight = height / 2 / camera.zoom + LIGHT_REACH

        shadows.clear()
        sprites.clear()
        neutral.clear()
        port?.collect(drawFrame)
        if (kind === 'ground') frame++
        if (!emplacements) {
          for (const [entity, position, unit, owner] of world.query(Position, Unit, Owner)) {
            const altitude = drawnAltitude(world, entity, unit.type)
            if ((altitude > 0) !== air) continue
            const { x, y } = drawnPosition(position, unit, time.alpha)
            if (Math.abs(x - camera.x) > halfWidth || Math.abs(y - camera.y) > halfHeight) continue

            const facing = drawnAngle(unit.prevFacing, unit.facing, time.alpha)
            const forwardX = Math.cos(facing) / TEXELS_PER_TILE
            const forwardY = Math.sin(facing) / TEXELS_PER_TILE
            // Выстрел отбрасывает стрелка назад.
            const kick = recoilPixels(entity)
            const left = x - forwardX * kick - camera.x - SPRITE_TILES / 2
            const top = y - forwardY * kick - camera.y - SPRITE_TILES / 2
            // Свет встаёт на узел сетки пиксель-арта, иначе его пиксели не совпадут с пикселями земли.
            const ghost = world.get(entity, Ghost)
            const { lamps, beam } = UNIT_LIGHTS[unit.type]
            if (!ghost) {
              for (const lamp of lamps) {
                const lampX = snapToTexel(x + lamp.along * forwardX - lamp.across * forwardY)
                const lampY = snapToTexel(y + lamp.along * forwardY + lamp.across * forwardX)
                lights.add(lampX, lampY, lamp.glow * 2, lamp.glow, 1)
              }
              // При снижении пятно направленной вниз фары приближается к носу.
              const reach = UNIT_GAITS[unit.type] === 'air' ? 0.7 + 0.3 * altitude : 1
              lights.beam(
                snapToTexel(x + beam.along * forwardX), snapToTexel(y + beam.along * forwardY),
                facing, beam.length * reach, beam.near, beam.spread, beam.level, altitude,
              )
            }

            const direction = directionOf(facing)
            const batch = owner.player ? sprites : neutral
            const phase = phaseOf(entity, unit.type, x, y)
            const { u, v, width: frameWidth, height: frameHeight } = atlas.frames[art.sheets.units[unit.type] + phase * UNIT_DIRECTIONS + direction]
            // Разворачивающийся MCV тает, пока на его месте растёт главное здание, см. buildingsPass.
            const converting = world.get(entity, Converting)
            const fade = converting ? Math.max(0, Math.min(1, (converting.left - time.alpha) / converting.total)) : 1
            const [r, g, b, a] = tint(ghost)
            const shift = shadowShift(altitude)
            shadows.push(left + shift, top + shift, SPRITE_TILES, SPRITE_TILES, u, v, frameWidth, frameHeight, 0, 0, 0, shadowAlpha(altitude) * fade, 0)
            batch.push(left, top, SPRITE_TILES, SPRITE_TILES, u, v, frameWidth, frameHeight, r * fade, g * fade, b * fade, a * fade, teamIndex(owner.player))
          }
        }
        // Турели — поверх всех юнитов слоя: на своём носителе они должны лежать сверху.
        for (const [entity, position, turret, owner, attached] of world.query(Position, Turret, Owner, Attached)) {
          const parent = attached.parent as Entity
          const carrier = world.get(parent, Unit)
          // Турель здания рисуется в верхнем слое: её основание уже нарисовано проходом зданий.
          const mountedOnBuilding = !carrier && world.has(parent, Building)
          if (mountedOnBuilding !== emplacements) continue
          if (!mountedOnBuilding && !carrier) continue
          const altitude = carrier ? drawnAltitude(world, parent, carrier.type) : 0
          if ((altitude > 0) !== air) continue
          const { x, y } = drawnPosition(position, turret, time.alpha)
          if (Math.abs(x - camera.x) > halfWidth || Math.abs(y - camera.y) > halfHeight) continue
          // Поворот турели — относительно носителя: оба сглаживаются по отдельности, как в симуляции.
          const facing = (carrier ? drawnAngle(carrier.prevFacing, carrier.facing, time.alpha) : 0) + turret.prevAngle + wrap(turret.angle - turret.prevAngle) * time.alpha
          const { u, v, width: frameWidth, height: frameHeight } = atlas.frames[art.sheets.turrets[turret.type] + directionOf(facing)]
          const kick = recoilPixels(entity) / TEXELS_PER_TILE
          const left = x - Math.cos(facing) * kick - camera.x - TURRET_TILES / 2
          const top = y - Math.sin(facing) * kick - camera.y - TURRET_TILES / 2
          const shift = shadowShift(altitude) / 2
          shadows.push(left + shift, top + shift, TURRET_TILES, TURRET_TILES, u, v, frameWidth, frameHeight, 0, 0, 0, shadowAlpha(altitude), 0)
          const batch = owner.player ? sprites : neutral
          batch.push(left, top, TURRET_TILES, TURRET_TILES, u, v, frameWidth, frameHeight, ...tint(world.get(parent, Ghost)), teamIndex(owner.player))
        }
        if (kind === 'ground' && frame % FORGET_FRAMES === 0) {
          for (const [entity, track] of walked) if (frame - track.seen > FORGET_FRAMES) walked.delete(entity)
        }
        if (!sprites.count && !neutral.count && !port?.visible()) return

        setBlend(gl, 'alpha')
        program.use(view, uniforms)
        shadows.draw()
        sprites.draw()
        if (neutral.count) {
          greyProgram.use(view, uniforms)
          neutral.draw()
        }
        port?.glow(view)
      },
      // Летающие лучам фар не мешают: они выше.
      drawOccluders: air
        ? undefined
        : (view) => {
            setBlend(gl, 'alpha')
            program.use(view, uniforms)
            sprites.draw()
            neutral.draw()
          },
      destroy() {
        port?.destroy()
        shadows.destroy()
        sprites.destroy()
        neutral.destroy()
      },
    }
  }

  return { ground: layer('ground'), emplacements: layer('emplacements'), air: layer('air') }
}
