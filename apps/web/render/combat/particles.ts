import type { Entity, WorldView } from '@kharos/engine/ecs'
import { Biome, Terrain, biomeAt, terrainAt } from '@kharos/engine/terrain'
import { BUILDINGS } from '@kharos/sim/base'
import { WEAPONS, type WeaponSpec } from '@kharos/sim/combat'
import { Blast, Building, Chaser, Missile, Position, Shot, Silo, Unit } from '@kharos/sim/components'
import { UNITS } from '@kharos/sim/units'
import { setBlend, type Program, type Quads } from '../../gl'
import type { UploadedAtlas } from '../art/atlas'
import { rgb, type Color } from '../art/pixmap'
import type { Frame, Pass } from '../renderer'
import { createSprites } from '../sprites'
import { BLAST_FRAMES, PUFF_KINDS } from './art'
import { SILO_STEAM, chaserAt, launchProgress, missileAt, rocketLift } from '../../game/missiles'
import { shuttleOrders, shuttleWake } from '../../game/shuttle'
import type { Scene } from '../../game/scene'
import { drawnAltitude, drawnPosition } from '../interpolation'

const PUFF_LIMIT = 700
const ROCKET_SMOKE_STEP = 0.22
const SHELL_SMOKE_STEP = 0.4
const SMOKE_WIND = 0.12
const SMOKE_RISE = 0.25
const SMOKE_NIGHT = 0.75
const MISSILE_SMOKE_STEP = 0.35
const STEAM_RATE = 40

const DUST_RATE = 30
const DUST_RING = 0.7
const DUST_SPEED = 1.6
const DUST_LIMIT = 500
const DUST_WIND = 0.2
const SAND_DUST: Record<Biome, number> = {
  [Biome.Erg]: 0xd9b57c,
  [Biome.SaltFlats]: 0xe6dfcf,
  [Biome.RedWastes]: 0xc98660,
  [Biome.Marsh]: 0xb3a679,
}
const ROCK_DUST = 0xaa9d89
const SPRAY = 0xc4d6cf

// Позиция и размер в тайлах, возраст и срок жизни в секундах.
interface Particle {
  x: number
  y: number
  speedX: number
  speedY: number
  age: number
  life: number
  size: number
  grow: number
  level: number
  kind: number
}
type Smoke = Particle & { shade: number }
type Dust = Particle & { color: Color }

export function createSmokeUpdater(scene: Scene, atlas: UploadedAtlas, smoke: Quads) {
  const puffs: Smoke[] = []
  /** Где снаряд оставил последний клуб дыма; по этому же списку видно, какие выстрелы и взрывы уже дымили. */
  const trails = new Map<Entity, { x: number; y: number }>()
  const alive = new Set<Entity>()
  const spread = (size: number) => (Math.random() - 0.5) * size

  const puff = (x: number, y: number, size: number, life: number, shade: number, level: number, speedX = 0, speedY = 0) => {
    if (puffs.length >= PUFF_LIMIT) puffs.shift()
    puffs.push({
      x, y, speedX, speedY, age: 0, life: life * (0.75 + Math.random() * 0.5), size, grow: 1.2 + Math.random(),
      shade, level, kind: Math.floor(Math.random() * PUFF_KINDS),
    })
  }

  function missileTrails(world: WorldView, clock: number, step: number) {
    for (const [entity, missile] of world.query(Missile)) {
      alive.add(entity)
      const { x, y, lift } = missileAt(missile, clock, step)
      const last = trails.get(entity)
      if (!last) {
        trails.set(entity, { x, y })
        for (let i = 0; i < 24; i++) puff(missile.fromX + spread(2.5), missile.fromY + spread(2.5), 1 + Math.random(), 3 + Math.random() * 2, 0.9, 0.7, spread(2), spread(2))
        continue
      }
      const distance = Math.hypot(x - last.x, y - last.y)
      const count = Math.min(24, Math.floor(distance / MISSILE_SMOKE_STEP))
      for (let i = 1; i <= count; i++) {
        const share = (i * MISSILE_SMOKE_STEP) / distance
        puff(last.x + (x - last.x) * share + spread(0.1), last.y + (y - last.y) * share - lift + spread(0.1), 0.5, 2.5, 0.85, 0.7, spread(0.3), spread(0.3))
      }
      if (count) {
        const share = (count * MISSILE_SMOKE_STEP) / distance
        last.x += (x - last.x) * share
        last.y += (y - last.y) * share
      }
    }
  }

  function interceptorTrails(world: WorldView, clock: number) {
    for (const [entity, chaser] of world.query(Chaser)) {
      alive.add(entity)
      const { x, y, lift } = chaserAt(chaser, clock)
      const last = trails.get(entity)
      if (!last) {
        trails.set(entity, { x, y: y - lift })
        for (let i = 0; i < 8; i++) puff(chaser.fromX + spread(1), chaser.fromY + spread(1), 0.6 + Math.random() * 0.4, 1.5, 0.9, 0.7, spread(1.5), spread(1.5))
        continue
      }
      const distance = Math.hypot(x - last.x, y - lift - last.y)
      const count = Math.min(24, Math.floor(distance / MISSILE_SMOKE_STEP))
      for (let i = 1; i <= count; i++) {
        const share = (i * MISSILE_SMOKE_STEP) / distance
        puff(last.x + (x - last.x) * share + spread(0.05), last.y + (y - lift - last.y) * share + spread(0.05), 0.3, 1.5, 0.95, 0.6, spread(0.2), spread(0.2))
      }
      if (count) {
        const share = (count * MISSILE_SMOKE_STEP) / distance
        last.x += (x - last.x) * share
        last.y += (y - lift - last.y) * share
      }
    }
  }

  function siloSteam(world: WorldView, clock: number, step: number, delta: number) {
    for (const [, silo, building, position] of world.query(Silo, Building, Position)) {
      if (silo.start < 0) continue
      const share = launchProgress(silo.start, clock, step)
      if (share < SILO_STEAM) continue
      const expected = STEAM_RATE * delta * ((share - SILO_STEAM) / (1 - SILO_STEAM)) ** 2
      const count = Math.floor(expected) + (Math.random() < expected % 1 ? 1 : 0)
      const { width, height } = BUILDINGS[building.type]
      const cx = position.x + width / 2 + 0.2
      const cy = position.y + height / 2 - 0.1
      for (let i = 0; i < count; i++) puff(cx + spread(0.9), cy + spread(0.9), 0.5 + Math.random() * 0.4, 1.6, 0.95, 0.55, spread(1.2), spread(1.2) - 0.4)
    }
  }

  function explosionSmoke(world: WorldView) {
    for (const [entity, blast, position] of world.query(Blast, Position)) {
      alive.add(entity)
      if (trails.has(entity)) continue
      trails.set(entity, { x: position.x, y: position.y })
      // После взрыва остаётся тёмный дым: чем больше взрыв, тем его больше и тем дольше он висит.
      const count = Math.round(3 + blast.size * 4)
      for (let i = 0; i < count; i++) {
        puff(position.x + spread(blast.size), position.y - blast.lift + spread(blast.size), blast.size * (0.5 + Math.random() * 0.4), 1.4 + blast.size, 0.3, 0.75, spread(0.5), spread(0.5))
      }
    }
  }

  function shotTrails(world: WorldView, alpha: number) {
    for (const [entity, shot, position] of world.query(Shot, Position)) {
      alive.add(entity)
      const weapon: WeaponSpec = WEAPONS[shot.weapon]
      const last = trails.get(entity)
      if (!last) {
        trails.set(entity, { x: shot.fromX, y: shot.fromY })
        if (!weapon.speed) {
          // Лазер и разряд дымят там, куда попали.
          puff(shot.toX, shot.toY, 0.3, 0.7, 0.45, 0.5, spread(0.3), spread(0.3))
          continue
        }
        // Дым у ствола летит вслед за снарядом: у пули — облачко, у ядра и ракеты — целое облако.
        const reach = Math.hypot(shot.toX - shot.fromX, shot.toY - shot.fromY) || 1
        const headingX = (shot.toX - shot.fromX) / reach
        const headingY = (shot.toY - shot.fromY) / reach
        const heavy = weapon.shot !== 'bullet'
        for (let i = 0; i < (heavy ? 5 : 1); i++) {
          const push = heavy ? 0.6 + Math.random() * 1.6 : 0.8
          puff(shot.fromX, shot.fromY, heavy ? 0.4 : 0.2, heavy ? 1.1 : 0.4, 0.55, heavy ? 0.7 : 0.45, headingX * push + spread(0.6), headingY * push + spread(0.6))
        }
        continue
      }
      if (weapon.shot !== 'rocket' && weapon.shot !== 'shell') continue
      const rocket = weapon.shot === 'rocket'
      const step = rocket ? ROCKET_SMOKE_STEP : SHELL_SMOKE_STEP
      const { x, y } = drawnPosition(position, shot, alpha)
      const distance = Math.hypot(x - last.x, y - last.y)
      const count = Math.min(16, Math.floor(distance / step))
      for (let i = 1; i <= count; i++) {
        const share = (i * step) / distance
        const atX = last.x + (x - last.x) * share
        const atY = last.y + (y - last.y) * share
        // Дым ракеты остаётся в воздухе, на высоте её дуги; ядро летит прямо и низко.
        if (rocket) puff(atX + spread(0.08), atY - rocketLift(shot, atX, atY) + spread(0.08), 0.32, 1.3, 0.55, 0.75, spread(0.25), spread(0.25))
        else puff(atX, atY, 0.18, 0.7, 0.5, 0.55, spread(0.15), spread(0.15))
      }
      if (count) {
        const share = (count * step) / distance
        last.x += (x - last.x) * share
        last.y += (y - last.y) * share
      }
    }
  }

  return function updateSmoke({ camera, width, height, delta }: Frame) {
    const { world, time } = scene.sim
    const clock = time.tick + time.alpha
    alive.clear()
    missileTrails(world, clock, time.step)
    interceptorTrails(world, clock)
    siloSteam(world, clock, time.step, delta)
    explosionSmoke(world)
    shotTrails(world, time.alpha)
    for (const entity of trails.keys()) if (!alive.has(entity)) trails.delete(entity)

    const { windX, windY, light } = scene.weather
    const day = SMOKE_NIGHT + (1 - SMOKE_NIGHT) * light
    const warm = day * (0.8 + 0.2 * light)
    const drag = Math.exp(-delta * 2.5)
    const halfWidth = width / 2 / camera.zoom + 2
    const halfHeight = height / 2 / camera.zoom + 2
    smoke.clear()
    // Двойной след остаётся позади сопел и с возрастом расползается по ветру.
    const exhaust = (x: number, y: number, age: number, opacity: number, index: number) => {
      const size = 0.38 + age * 0.5
      const frame = atlas.frames[BLAST_FRAMES + index % PUFF_KINDS]
      const drift = age * SMOKE_WIND
      smoke.push(x - camera.x - size / 2 + windX * drift, y - camera.y - size / 2 + windY * drift - age * SMOKE_RISE,
        size, size, frame.u, frame.v, frame.width, frame.height,
        0.8 * day * opacity, 0.92 * day * opacity, day * opacity, opacity)
    }
    for (const [entity, order, at] of shuttleOrders(world)) {
      if (Math.abs(at.x - camera.x) > halfWidth + 12 || Math.abs(at.y - camera.y) > halfHeight + 12) continue
      shuttleWake(entity, at, order, time, exhaust)
    }
    let kept = 0
    for (const item of puffs) {
      item.age += delta
      if (item.age >= item.life) continue
      puffs[kept++] = item
      item.speedX = windX * SMOKE_WIND + (item.speedX - windX * SMOKE_WIND) * drag
      item.speedY = windY * SMOKE_WIND - SMOKE_RISE + (item.speedY - windY * SMOKE_WIND + SMOKE_RISE) * drag
      item.x += item.speedX * delta
      item.y += item.speedY * delta
      if (Math.abs(item.x - camera.x) > halfWidth || Math.abs(item.y - camera.y) > halfHeight) continue
      const age = item.age / item.life
      const size = item.size * (1 + (item.grow - 1) * age)
      const level = item.level * Math.min(1, age * 8) * (1 - age)
      const frame = atlas.frames[BLAST_FRAMES + item.kind]
      smoke.push(
        item.x - camera.x - size / 2, item.y - camera.y - size / 2, size, size,
        frame.u, frame.v, frame.width, frame.height,
        item.shade * level * warm, item.shade * level * warm, item.shade * level * day, level,
      )
    }
    puffs.length = kept
  }
}

export function createDustPass(gl: WebGL2RenderingContext, scene: Scene, atlas: UploadedAtlas, spriteProgram: Program): Pass {
  const dustSprites = createSprites(gl, spriteProgram)
  const dust: Dust[] = []
  /** Где был каждый летающий в прошлом кадре: пыль от быстрого юнита ложится вдоль пути, а не кучками. */
  const flyers = new Map<Entity, { x: number; y: number; seen: number }>()
  let dustFrame = 0

  const dustColor = (x: number, y: number): { color: Color; level: number } => {
    const { land } = scene.sim
    const terrain = terrainAt(land, Math.floor(x), Math.floor(y))
    if (terrain === Terrain.Swamp) return { color: rgb(SPRAY), level: 0.3 }
    if (terrain === Terrain.Sand) return { color: rgb(SAND_DUST[biomeAt(land, Math.floor(x), Math.floor(y))]), level: 0.5 }
    return { color: rgb(ROCK_DUST), level: 0.4 }
  }

  /** Новая пыль под летающими: клубы поднимаются кольцом вокруг юнита и разлетаются от него. */
  const emitDust = (delta: number, camera: { x: number; y: number }, halfWidth: number, halfHeight: number) => {
    const { world, time } = scene.sim
    dustFrame++
    for (const [entity, position, unit] of world.query(Position, Unit)) {
      const altitude = drawnAltitude(world, entity, unit.type)
      if (!altitude) continue
      const { x, y } = drawnPosition(position, unit, time.alpha)
      if (Math.abs(x - camera.x) > halfWidth || Math.abs(y - camera.y) > halfHeight) continue
      const last = flyers.get(entity)
      flyers.set(entity, { x, y, seen: dustFrame })
      const { radius } = UNITS[unit.type]
      const expected = DUST_RATE * radius * delta * altitude
      const count = Math.floor(expected) + (Math.random() < expected % 1 ? 1 : 0)
      for (let i = 0; i < count; i++) {
        // Клуб — в случайной точке пути за кадр, чтобы след быстрого юнита был сплошным.
        const share = last && Math.hypot(x - last.x, y - last.y) < 1 ? Math.random() : 1
        const atX = last ? last.x + (x - last.x) * share : x
        const atY = last ? last.y + (y - last.y) * share : y
        const angle = Math.random() * Math.PI * 2
        const reach = radius * DUST_RING * (0.7 + Math.random() * 0.6)
        const groundX = atX + Math.cos(angle) * reach
        const groundY = atY + Math.sin(angle) * reach
        const { color, level } = dustColor(groundX, groundY)
        const speed = DUST_SPEED * (0.6 + Math.random() * 0.8)
        if (dust.length >= DUST_LIMIT) dust.shift()
        dust.push({
          x: groundX, y: groundY, speedX: Math.cos(angle) * speed, speedY: Math.sin(angle) * speed, age: 0, life: 0.6 + Math.random() * 0.5,
          size: radius * (0.6 + Math.random() * 0.4), grow: 1.8 + Math.random(), level, kind: Math.floor(Math.random() * PUFF_KINDS), color,
        })
      }
    }
    if (dustFrame % 120 === 0) {
      for (const [entity, flyer] of flyers) {
        if (dustFrame - flyer.seen > 120) flyers.delete(entity)
      }
    }
  }

  return {
    draw({ camera, width, height, delta, view }) {
      const halfWidth = width / 2 / camera.zoom + 2
      const halfHeight = height / 2 / camera.zoom + 2
      emitDust(delta, camera, halfWidth, halfHeight)
      // Пыль быстро тормозит, сносится ветром и тает. Её освещает проход освещения, как землю под ней.
      const { windX, windY } = scene.weather
      const drag = Math.exp(-delta * 3.5)
      dustSprites.clear()
      let kept = 0
      for (const item of dust) {
        item.age += delta
        if (item.age >= item.life) continue
        dust[kept++] = item
        item.speedX = windX * DUST_WIND + (item.speedX - windX * DUST_WIND) * drag
        item.speedY = windY * DUST_WIND + (item.speedY - windY * DUST_WIND) * drag
        item.x += item.speedX * delta
        item.y += item.speedY * delta
        if (Math.abs(item.x - camera.x) > halfWidth || Math.abs(item.y - camera.y) > halfHeight) continue
        const age = item.age / item.life
        const size = item.size * (1 + (item.grow - 1) * age)
        const level = item.level * Math.min(1, age * 6) * (1 - age)
        const frame = atlas.frames[BLAST_FRAMES + item.kind]
        const [r, g, b] = item.color
        dustSprites.push(item.x - camera.x - size / 2, item.y - camera.y - size / 2, size, size, frame.u, frame.v, frame.width, frame.height, r * level, g * level, b * level, level)
      }
      dust.length = kept
      if (!dustSprites.count) return
      setBlend(gl, 'alpha')
      spriteProgram.use(view, { uTexture: atlas.texture })
      dustSprites.draw()
    },
    destroy() {
      dustSprites.destroy()
    },
  }
}
