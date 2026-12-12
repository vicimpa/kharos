import { setBlend } from '../../gl'
import { uploadAtlas, type PackedAtlas } from '../art/atlas'
import { createLineProgram, createLines } from '../lines'
import type { Pass } from '../renderer'
import { TEXELS_PER_TILE } from '../tileScale'
import { createSpriteProgram, createSprites } from '../sprites'
import { BUILDINGS, type RepairLink, activeRepairs, buildingSpec } from '@kharos/sim/base'
import { WEAPONS, type WeaponSpec } from '@kharos/sim/combat'
import {
  Blast, Building, Chaser, Dig, Ghost, Health, Mark, Missile, Position, Shield, Shot, Unit,
} from '@kharos/sim/components'
import { UNITS } from '@kharos/sim/units'
import { chaserAt, missileAt, rocketLift } from '../../game/missiles'
import { GOOD_COLORS } from '../art/colors'
import type { Scene } from '../../game/scene'
import { BLAST_FRAMES, combatNoise } from './art'
import { drawnAltitude, drawnPosition } from '../interpolation'
import { rgb, type Color } from '../art/pixmap'
import { createDustPass, createSmokeUpdater } from './particles'
import { repairBeam, transportBeams, type TransportBeam } from './beam'

export { transportBeams } from './beam'

const BLAST_SCALE = 2.6
/** Во сколько раз пятно света взрыва шире его радиуса; ореол — вдвое уже. */
const BLAST_LIGHT = 5
/** Длина следа пули и корпуса ракеты в тайлах. */
const BULLET_TAIL = 0.45
const ROCKET_BODY = 0.3
/** Излом разряда: через сколько тайлов ломается линия, насколько отклоняется и сколько раз в секунду меняется. */
const ARC_STEP = 0.45
const ARC_SWAY = 0.28
const ARC_RATE = 30
/**
 * Размеры вспышек, лучей и снарядов заданы в точках: точка — пиксель экрана при таком масштабе (пикселей на тайл).
 * При другом масштабе они меняются вместе с миром, а не остаются прежними на экране.
 */
const EFFECT_ZOOM = 32
/** Сколько тиков после выстрела у ствола видна вспышка. */
const MUZZLE_TICKS = 1

/** Ядерная ракета: длина корпуса в тайлах и через сколько тайлов пути она оставляет клуб дыма. */
const MISSILE_BODY = 0.9
/** Длина корпуса ракеты-перехватчика в тайлах. */
const CHASER_BODY = 0.5
/** Метки ядерного удара: место пуска — янтарное кольцо, точка удара — красные кольца взрыва и его ядра. */
const LAUNCH_SITE: Color = [1, 0.7, 0.2]
/** Сигнал союзника — цвета союзников на мини-карте. */
const PING: Color = [0.3, 0.9, 0.5]
const STRIKE: Color = [1, 0.15, 0.1]

/** Искры там, где ремонтник работает: сколько их разом, как далеко разлетаются в тайлах и сколько раз в секунду вспыхивают заново. */
const WELD_SPARKS = 4
const WELD_SPREAD = 0.35
const WELD_RATE = 12

/** Транспортный луч: через сколько тайлов по нему бегут комочки груза и с какой скоростью, в тайлах в секунду. */
const CARGO_STEP = 0.3
const CARGO_SPEED = 2.5

/** Высота полоски прочности в пикселях экрана и её отступ над юнитом в тайлах. */
const BAR_HEIGHT = 3
const BAR_GAP = 0.25
const BULLET: Color = [1, 0.9, 0.55]
const TRACER: Color = [0.75, 0.4, 0.05]
const ROCKET: Color = [0.85, 0.87, 0.9]
const FLAME: Color = [1, 0.6, 0.2]
const SHELL: Color = [0.12, 0.12, 0.14]
const LASER: Color = [1, 0.15, 0.3]
const DOME: Color = [0.35, 0.7, 1]
const DOME_SEGMENTS = 64
/** Сколько секунд купол вспыхивает после погашенного попадания. */
const DOME_FLASH = 0.6
/** Языки огнемёта: сколько пятен вдоль струи и их второй цвет. */
const FLAME_TONGUES = 6
const EMBER: Color = [1, 0.35, 0.08]
const SPARK: Color = [0.3, 0.6, 1]
const CORE: Color = [1, 1, 1]
const MEND: Color = [0.3, 1, 0.55]
const WRECK: Color = [1, 0.22, 0.1]
/** Землеройные работы: гору срывают красным лучом, обрыв сглаживают коричневым. */
const BLAST: Color = [1, 0.12, 0.08]
const GRADE: Color = [0.55, 0.3, 0.1]
const TRACTOR: Color = [0.25, 0.95, 0.85]
const BAR_BACK: Color = [0.03, 0.05, 0.08]
const BAR_GOOD: Color = [0.45, 0.9, 0.55]
const BAR_BAD: Color = [1, 0.35, 0.25]

// Свет и дым обновляются перед освещением, видимые эффекты рисуются поверх него.
export function createCombatPasses(gl: WebGL2RenderingContext, scene: Scene, art: PackedAtlas): { dust: Pass; lights: Pass; effects: Pass } {
  const atlas = uploadAtlas(gl, art)
  const spriteProgram = createSpriteProgram(gl)
  const blasts = createSprites(gl, spriteProgram)
  const smoke = createSprites(gl, spriteProgram)
  const dust = createDustPass(gl, scene, atlas, spriteProgram)
  const updateSmoke = createSmokeUpdater(scene, atlas, smoke)
  const lineProgram = createLineProgram(gl)
  /** Светящееся складывается с картинкой, тёмное и полоски — ложатся поверх. */
  const glow = createLines(gl, lineProgram)
  const solid = createLines(gl, lineProgram)

  /** Доля отпущенного срока, которую выстрел или взрыв уже прожил, с учётом доли тика. */
  const ageOf = (thing: { age: number; life: number }, alpha: number) => Math.min(1, (thing.age + alpha) / Math.max(1, thing.life))

  /** Кто над чем работает в этом кадре: считается раз, в проходе света, и рисуется в обоих. */
  let repairs: RepairLink[] = []
  let cargoBeams: TransportBeam[] = []
  return {
    dust,
    lights: {
      draw(frame) {
        const { lights } = frame
        const { world, time } = scene.sim
        for (const [, blast, position] of world.query(Blast, Position)) {
          const left = 1 - ageOf(blast, time.alpha)
          const reach = blast.size * TEXELS_PER_TILE
          lights.add(position.x, position.y - blast.lift, reach * BLAST_LIGHT * left, reach * (BLAST_LIGHT / 2) * left, left)
        }
        for (const [, shot, position] of world.query(Shot, Position)) {
          const weapon: WeaponSpec = WEAPONS[shot.weapon]
          if (!weapon.speed) {
            const left = 1 - ageOf(shot, time.alpha)
            lights.add(shot.fromX, shot.fromY, 14, 6, left)
            lights.add(shot.toX, shot.toY, 20, 9, left)
          } else {
            if (shot.age <= MUZZLE_TICKS) lights.add(shot.fromX, shot.fromY, 14, 6, 1)
            if (weapon.shot === 'rocket') lights.add(position.x, position.y, 10, 4, 0.8)
          }
        }

        for (const [, missile] of world.query(Missile)) {
          const { x, y, lift } = missileAt(missile, time.tick + time.alpha, time.step)
          lights.add(x, y - lift, 18, 8, 0.9)
        }
        for (const [, chaser] of world.query(Chaser)) {
          const { x, y, lift } = chaserAt(chaser, time.tick + time.alpha)
          lights.add(x, y - lift, 12, 5, 0.8)
        }

        repairs = activeRepairs(scene.sim)
        for (const link of repairs) {
          const { toX, toY } = repairBeam(world, link, time.alpha)
          // Свет сварки мерцает.
          lights.add(toX, toY, 12, 5, 0.5 + 0.5 * combatNoise(link.from + link.to, Math.floor(time.elapsed * WELD_RATE * 2)))
        }

        cargoBeams = transportBeams(world, time.alpha)
        for (const { fromX, fromY, toX, toY } of cargoBeams) lights.add((fromX + toX) / 2, (fromY + toY) / 2, 10, 4, 0.5)
        updateSmoke(frame)
      },
      destroy() {
        smoke.destroy()
      },
    },
    effects: {
      draw({ camera, width, height, time, view }) {
        const { world } = scene.sim
        const { alpha } = scene.sim.time
        const pixel = 1 / camera.zoom
        const point = 1 / EFFECT_ZOOM
        const halfWidth = width / 2 / camera.zoom + 3
        const halfHeight = height / 2 / camera.zoom + 3
        const visible = (x: number, y: number) => Math.abs(x - camera.x) < halfWidth && Math.abs(y - camera.y) < halfHeight
        /** Отрезок в тайлах мира; толщина — тоже в тайлах. */
        const strip = (lines: typeof glow, fromX: number, fromY: number, toX: number, toY: number, width: number, [r, g, b]: Color, level = 1) =>
          lines.push(fromX - camera.x, fromY - camera.y, toX - camera.x, toY - camera.y, width, r * level, g * level, b * level, level)
        /** Размер эффекта в тайлах по его размеру в точках: уменьшается и растёт вместе с миром, но не тоньше пикселя экрана. */
        const sized = (points: number) => Math.max(points * point, pixel)
        /** Отрезок эффекта в тайлах мира; толщина — в точках эффектов. */
        const line = (lines: typeof glow, fromX: number, fromY: number, toX: number, toY: number, thickness: number, color: Color, level = 1) =>
          strip(lines, fromX, fromY, toX, toY, sized(thickness), color, level)
        /** Квадрат со стороной в точках эффектов вокруг точки. */
        const dot = (lines: typeof glow, x: number, y: number, size: number, color: Color, level = 1) =>
          strip(lines, x - sized(size) / 2, y, x + sized(size) / 2, y, sized(size), color, level)

        blasts.clear()
        glow.clear()
        solid.clear()

        for (const [, blast, position] of world.query(Blast, Position)) {
          if (!visible(position.x, position.y)) continue
          const y = position.y - blast.lift
          const age = ageOf(blast, alpha)
          const frame = atlas.frames[Math.min(BLAST_FRAMES - 1, Math.floor(age * BLAST_FRAMES))]
          const size = blast.size * BLAST_SCALE
          // К концу дым тает.
          const level = Math.min(1, (1 - age) * 3)
          blasts.push(
            position.x - camera.x - size / 2, y - camera.y - size / 2, size, size,
            frame.u, frame.v, frame.width, frame.height,
            level, level, level, level,
          )
        }

        for (const [entity, shot, position] of world.query(Shot, Position)) {
          const weapon: WeaponSpec = WEAPONS[shot.weapon]
          if (!visible(position.x, position.y) && !visible(shot.toX, shot.toY)) continue

          if (!weapon.speed) {
            const left = 1 - ageOf(shot, alpha)
            if (weapon.shot === 'flame') {
              // Струя огня: широкая оранжевая у цели, узкая у ствола, и языки, которые дрожат.
              const seed = entity * 7 + Math.floor(time * ARC_RATE)
              const dx = shot.toX - shot.fromX
              const dy = shot.toY - shot.fromY
              line(glow, shot.fromX, shot.fromY, shot.toX, shot.toY, 5, FLAME, left * 0.6)
              for (let i = 1; i <= FLAME_TONGUES; i++) {
                const share = i / FLAME_TONGUES
                const sway = (combatNoise(seed, i) - 0.5) * 0.5 * share
                dot(glow, shot.fromX + dx * share - dy * sway, shot.fromY + dy * share + dx * sway, 3 + share * 6, i % 2 ? FLAME : EMBER, left)
              }
              continue
            }
            if (weapon.shot === 'laser') {
              line(glow, shot.fromX, shot.fromY, shot.toX, shot.toY, 6, LASER, left * 0.7)
              line(glow, shot.fromX, shot.fromY, shot.toX, shot.toY, 2, CORE, left)
              dot(glow, shot.toX, shot.toY, 8, LASER, left)
              continue
            }
            // Разряд — ломаная, которая дрожит: изломы меняются много раз в секунду.
            const dx = shot.toX - shot.fromX
            const dy = shot.toY - shot.fromY
            const length = Math.hypot(dx, dy) || 1
            const joints = Math.max(2, Math.ceil(length / ARC_STEP))
            const seed = entity * 13 + Math.floor(time * ARC_RATE)
            let lastX = shot.fromX
            let lastY = shot.fromY
            for (let i = 1; i <= joints; i++) {
              const sway = i === joints ? 0 : (combatNoise(seed, i) - 0.5) * 2 * ARC_SWAY
              const x = shot.fromX + (dx * i) / joints + (-dy / length) * sway
              const y = shot.fromY + (dy * i) / joints + (dx / length) * sway
              line(glow, lastX, lastY, x, y, 5, SPARK, left * 0.8)
              line(glow, lastX, lastY, x, y, 1.5, CORE, left)
              lastX = x
              lastY = y
            }
            dot(glow, shot.toX, shot.toY, 9, SPARK, left)
            continue
          }

          const { x, y } = drawnPosition(position, shot, alpha)
          if (shot.age <= MUZZLE_TICKS) dot(glow, shot.fromX, shot.fromY, weapon.shot === 'bullet' ? 5 : 9, BULLET)

          // Куда летит: по движению за тик, а пока не сдвинулся — к цели.
          let headingX = position.x - shot.prevX
          let headingY = position.y - shot.prevY
          if (!headingX && !headingY) {
            headingX = shot.toX - position.x
            headingY = shot.toY - position.y
          }
          const speed = Math.hypot(headingX, headingY) || 1
          headingX /= speed
          headingY /= speed

          if (weapon.shot === 'bullet') {
            // След не длиннее пройденного: у самого ствола пуля ещё короткая.
            const tail = Math.min(BULLET_TAIL, Math.hypot(x - shot.fromX, y - shot.fromY))
            // Тёмная подложка: на светлом песке одно свечение не видно.
            line(solid, x - headingX * tail, y - headingY * tail, x, y, 2, TRACER)
            line(glow, x - headingX * tail, y - headingY * tail, x, y, 2, BULLET)
          } else if (weapon.shot === 'rocket') {
            // Ракета идёт по дуге поверх стен: чем выше поднялась, тем дальше её тень на земле.
            const head = y - rocketLift(shot, x, y)
            const tailX = x - headingX * ROCKET_BODY
            const tailY = y - headingY * ROCKET_BODY - rocketLift(shot, tailX, y - headingY * ROCKET_BODY)
            dot(solid, x, y, 4, ROCKET, 0.25)
            line(glow, tailX - headingX * 0.2, tailY - headingY * 0.2, tailX, tailY, 3, FLAME)
            line(solid, tailX, tailY, x, head, 3, ROCKET)
          } else {
            // Ядро летит быстро и прямо, низко над землёй.
            dot(solid, x, y, 4, SHELL)
            dot(solid, x - point, y - point, 2, ROCKET)
          }
        }

        // Ядерная ракета: тень на земле, корпус на высоте полёта и пламя за ним.
        for (const [, missile] of world.query(Missile)) {
          const { x, y, lift, headingX, headingY } = missileAt(missile, scene.sim.time.tick + alpha, scene.sim.time.step)
          if (!visible(x, y)) continue
          const tailX = x - headingX * MISSILE_BODY
          const tailY = y - headingY * MISSILE_BODY
          line(solid, tailX, tailY, x, y, 5, SHELL, 0.3)
          line(glow, tailX - headingX * 0.5, tailY - headingY * 0.5 - lift, tailX, tailY - lift, 6, FLAME)
          dot(glow, tailX, tailY - lift, 9, EMBER, 0.8)
          line(solid, tailX, tailY - lift, x, y - lift, 6, SHELL)
          line(solid, tailX, tailY - lift, x, y - lift, 4, ROCKET)
          dot(solid, x, y - lift, 3, WRECK)
        }

        // Ракета-перехватчик: тонкая и белая, с пламенем; тень на земле.
        for (const [, chaser] of world.query(Chaser)) {
          const clock = scene.sim.time.tick + alpha
          const { x, y, lift } = chaserAt(chaser, clock)
          if (!visible(x, y) && !visible(x, y - lift)) continue
          // Корпус смотрит туда, куда она летит на экране: в начале — круто вверх. Направление — по точке чуть раньше.
          const back = chaserAt(chaser, clock - 0.5)
          const screenX = x - back.x
          const screenY = y - lift - (back.y - back.lift)
          const reach = Math.hypot(screenX, screenY) || 1
          const dx = (screenX / reach) * CHASER_BODY
          const dy = (screenY / reach) * CHASER_BODY
          const tailX = x - dx
          const tailY = y - lift - dy
          dot(solid, x, y, 3, SHELL, 0.25)
          line(glow, tailX - dx * 0.4, tailY - dy * 0.4, tailX, tailY, 4, FLAME)
          dot(glow, tailX, tailY, 6, EMBER, 0.8)
          line(solid, tailX, tailY, x, y - lift, 3, ROCKET)
        }

        // Метки ядерного удара. Место пуска — янтарное кольцо, которое расходится волнами. Точка удара — кольца взрыва
        // и его ядра: чем ближе удар, тем чаще они мигают.
        for (const [, mark, position] of world.query(Mark, Position)) {
          const { x, y } = position
          const left = Math.max(0, (mark.until - scene.sim.time.tick - alpha) * scene.sim.time.step)
          const ring = (r: number, thickness: number, color: Color, level: number) => {
            for (let i = 0; i < DOME_SEGMENTS; i++) {
              const a = (i / DOME_SEGMENTS) * Math.PI * 2
              const b = ((i + 1) / DOME_SEGMENTS) * Math.PI * 2
              line(glow, x + Math.cos(a) * r, y + Math.sin(a) * r, x + Math.cos(b) * r, y + Math.sin(b) * r, thickness, color, level)
            }
          }
          // Сигнал союзника: зелёное кольцо с волнами — заметнее в первые секунды, к концу гаснет.
          if (mark.kind === 'ping') {
            if (!visible(x, y)) continue
            const wave = (time * 1.2) % 1
            const fade = Math.min(1, left / 2)
            ring(0.6, 3, PING, 0.9 * fade)
            ring(0.6 + wave * 2.4, 2, PING, 0.7 * (1 - wave) * fade)
            continue
          }
          if (mark.kind === 'launch') {
            if (!visible(x, y)) continue
            const wave = (time * 0.8) % 1
            ring(1.5, 3, LAUNCH_SITE, 0.8)
            ring(1.5 + wave * 4, 2, LAUNCH_SITE, 0.6 * (1 - wave))
            line(glow, x - 0.8, y, x + 0.8, y, 2, LAUNCH_SITE, 0.8)
            line(glow, x, y - 0.8, x, y + 0.8, 2, LAUNCH_SITE, 0.8)
            continue
          }
          const { radius, core } = BUILDINGS.silo.warhead!.blast
          if (!visible(x - radius, y) && !visible(x + radius, y) && !visible(x, y - radius) && !visible(x, y + radius) && !visible(x, y)) continue
          const beat = 0.5 + 0.5 * Math.cos(time * Math.PI * 2 * (left < 5 ? 3 : 1))
          ring(radius, 3, STRIKE, 0.35 + 0.4 * beat)
          ring(core, 2, STRIKE, 0.25 + 0.3 * beat)
          dot(glow, x, y, 8, STRIKE, 0.6 + 0.4 * beat)
        }

        // Работа ремонтников: луч от того, кто строит или чинит, к тому, что он строит или чинит; у разбора луч красный,
        // у срытия горы — тоже красный, у сглаживания обрыва — коричневый.
        for (const link of repairs) {
          const { fromX, fromY, toX, toY } = repairBeam(world, link, alpha)
          if (!visible(fromX, fromY) && !visible(toX, toY)) continue
          const dig = world.get(link.to, Dig)?.kind
          const color = link.demolish ? WRECK : dig === 'peak' ? BLAST : dig === 'cliff' ? GRADE : MEND
          const seed = link.from * 31 + link.to
          const flicker = 0.55 + 0.45 * combatNoise(seed, Math.floor(time * WELD_RATE * 2))
          line(glow, fromX, fromY, toX, toY, 4, color, 0.35 * flicker)
          line(glow, fromX, fromY, toX, toY, 1.5, color, flicker)
          dot(glow, fromX, fromY, 4, color, 0.8)
          dot(glow, toX, toY, 7, color, flicker)
          dot(glow, toX, toY, 3, CORE, flicker)
          // Искры разлетаются от места работы и гаснут; каждая вспышка — в новые стороны.
          const beat = time * WELD_RATE
          const phase = beat - Math.floor(beat)
          for (let i = 0; i < WELD_SPARKS; i++) {
            const angle = combatNoise(seed + i * 7, Math.floor(beat)) * Math.PI * 2
            const reach = WELD_SPREAD * (0.4 + 0.6 * combatNoise(seed + i * 13, Math.floor(beat))) * phase
            // Искра падает: чем дальше улетела, тем ниже.
            dot(glow, toX + Math.cos(angle) * reach, toY + Math.sin(angle) * reach + reach * phase * 0.6, 2, i % 2 ? CORE : color, 1 - phase)
          }
        }

        // Купола щитов: тусклые в покое, ярче с запасом, вспыхивают от погашенного попадания. Погашенный не рисуется;
        // здание, которое игрок только помнит в тумане, — тоже: что с его щитом сейчас, не видно.
        for (const [entity, shield, building, position] of world.query(Shield, Building, Position)) {
          const spec = buildingSpec(building.type).shield
          if (!spec || shield.charge <= 0 || world.has(entity, Ghost)) continue
          const { width, height } = BUILDINGS[building.type]
          const cx = position.x + width / 2
          const cy = position.y + height / 2
          const { radius } = spec
          if (!visible(cx - radius, cy) && !visible(cx + radius, cy) && !visible(cx, cy - radius) && !visible(cx, cy + radius) && !visible(cx, cy)) continue
          const since = shield.hit < 0 ? Infinity : (scene.sim.time.tick - shield.hit + alpha) * scene.sim.time.step
          const flash = since < DOME_FLASH ? 1 - since / DOME_FLASH : 0
          const level = 0.12 + 0.18 * (shield.charge / spec.capacity) + 0.6 * flash
          // Кромка и два кольца ближе к макушке: сверху купол читается как полусфера.
          for (const [share, lift, thickness, part] of [[1, 0, 3, 1], [0.75, 0.18, 2, 0.5], [0.42, 0.32, 2, 0.35]] as const) {
            const r = radius * share
            const top = cy - radius * lift
            for (let i = 0; i < DOME_SEGMENTS; i++) {
              const a = (i / DOME_SEGMENTS) * Math.PI * 2
              const b = ((i + 1) / DOME_SEGMENTS) * Math.PI * 2
              const shimmer = 0.8 + 0.2 * Math.sin(time * 2 + i * 0.7 + entity)
              line(glow, cx + Math.cos(a) * r, top + Math.sin(a) * r, cx + Math.cos(b) * r, top + Math.sin(b) * r, thickness, DOME, level * part * shimmer)
            }
          }
        }

        // Транспортный луч: бирюзовая полоса, по которой груз бежит от того, кто отдаёт, к тому, кто забирает.
        for (const { emitter, target, resource, fromX, fromY, toX, toY } of cargoBeams) {
          if (!visible(fromX, fromY) && !visible(toX, toY)) continue
          const shimmer = 0.75 + 0.25 * Math.sin(time * 9 + emitter + target)
          line(glow, fromX, fromY, toX, toY, 7, TRACTOR, 0.18 * shimmer)
          line(glow, fromX, fromY, toX, toY, 2, TRACTOR, 0.55 * shimmer)
          dot(glow, fromX, fromY, 6, TRACTOR, 0.7)
          dot(glow, toX, toY, 6, TRACTOR, 0.7)
          const length = Math.hypot(toX - fromX, toY - fromY)
          const cargo = rgb(GOOD_COLORS[resource])
          const count = Math.floor(length / CARGO_STEP)
          const shift = ((time * CARGO_SPEED) / CARGO_STEP) % 1
          for (let i = 0; i < count; i++) {
            const share = ((i + shift) * CARGO_STEP) / length
            // У концов груз проявляется и тает.
            const level = Math.min(1, share * 4, (1 - share) * 4)
            dot(solid, fromX + (toX - fromX) * share, fromY + (toY - fromY) * share, 3, cargo, level)
            dot(glow, fromX + (toX - fromX) * share, fromY + (toY - fromY) * share, 2, cargo, level * 0.6)
          }
        }

        // Полоски прочности над повреждёнными юнитами — своими и чужими.
        for (const [entity, { value: health }, unit, position] of world.query(Health, Unit, Position)) {
          if (health >= 1 || !visible(position.x, position.y)) continue
          const { x, y } = drawnPosition(position, unit, alpha)
          const { radius } = UNITS[unit.type]
          const half = radius + 0.1
          // Летающий нарисован над землёй там же, где стоит, поэтому полоска на том же месте.
          const top = y - radius - BAR_GAP - drawnAltitude(world, entity, unit.type) * 0.1
          strip(solid, x - half - pixel, top, x + half + pixel, top, (BAR_HEIGHT + 2) * pixel, BAR_BACK)
          strip(solid, x - half, top, x - half + half * 2 * Math.max(0, health), top, BAR_HEIGHT * pixel, health > 0.5 ? BAR_GOOD : BAR_BAD)
        }

        if (smoke.count || blasts.count) {
          setBlend(gl, 'alpha')
          spriteProgram.use(view, { uTexture: atlas.texture })
          smoke.draw()
          blasts.draw()
        }
        if (solid.count || glow.count) {
          lineProgram.use(view)
          setBlend(gl, 'alpha')
          solid.draw()
          setBlend(gl, 'add')
          glow.draw()
        }
      },
      destroy() {
        blasts.destroy()
        glow.destroy()
        solid.destroy()
      },
    },
  }
}
