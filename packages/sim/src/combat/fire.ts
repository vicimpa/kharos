import type { Entity, Row } from '@kharos/engine/ecs'
import { isWall } from '../base/buildings'
import { distanceTo, type CombatTargets, type Mark } from './targets'
import { NONE, isOwn } from '../common'
import { Armed, Blast, Owner, Path, Position, Shot, Tactics, Unit } from '../components'
import { absorb, domes, stopper, stopShot, type Dome } from './shields'
import type { Sim } from '../state'
import { leaveHome, stanceOf } from '../units/tactics'
import { turretsOf, weaponOf, type Turner } from './turrets'
import { flies } from '../units/unitTypes'
import { WEAPONS, type ShotKind, type WeaponSpec, type WeaponType } from './weapons'

/** Сколько тиков виден след лазера и разряда. */
const BEAM_TICKS = 3
/** На каком расстоянии разряд перескакивает на следующую цель, в тайлах, и какая доля урона остаётся после прыжка. */
const CHAIN_RANGE = 2.5
const CHAIN_DECAY = 0.6
/** Во сколько раз дальше дальности стрельбы наводящийся снаряд летит за целью, прежде чем сгореть. */
const OVERFLY = 1.5
/** У края взрыва достаётся такая доля урона. */
const SPLASH_EDGE = 0.5
/**
 * Что стена останавливает. Ракета летит поверх неё, разряд бьёт через неё: от электричества и ракет стена не укрывает.
 * Остальное — пули, ядро, лазер — в стену и попадает, а не в того, кто за ней.
 */
const STOPS_AT_WALL: Record<ShotKind, boolean> = { bullet: true, shell: true, laser: true, rocket: false, arc: false, flame: true }

/**
 * Первая чужая стена на отрезке выстрела и точка, где снаряд в неё входит; undefined — путь свободен.
 * Своя стена не мешает: через неё стреляют, как через бруствер. Стена союзника — тоже своя, см. allies.ts:
 * friends — союзники стрелка, уже собранные на этот тик. Отрезок задан в тайлах, от стрелка к цели.
 */
function wallOnPath(sim: Sim, player: number, x0: number, y0: number, x1: number, y1: number, friends: readonly number[] | undefined) {
  const dx = x1 - x0
  const dy = y1 - y0
  if (!dx && !dy) return undefined
  const lastX = Math.floor(x1)
  const lastY = Math.floor(y1)
  const stepX = dx > 0 ? 1 : -1
  const stepY = dy > 0 ? 1 : -1
  /** Через сколько долей отрезка снаряд пересекает следующую границу тайла по этой оси. */
  const deltaX = dx ? Math.abs(1 / dx) : Infinity
  const deltaY = dy ? Math.abs(1 / dy) : Infinity
  let tileX = Math.floor(x0)
  let tileY = Math.floor(y0)
  let crossX = dx ? (dx > 0 ? tileX + 1 - x0 : x0 - tileX) / Math.abs(dx) : Infinity
  let crossY = dy ? (dy > 0 ? tileY + 1 - y0 : y0 - tileY) / Math.abs(dy) : Infinity
  /** Доля отрезка, на которой снаряд вошёл в текущий тайл. */
  let t = 0
  // Отрезок короткий: снаряд за тик пролетает тайл-другой. Запас нужен лишь на вырожденный случай.
  for (let tile = 0; tile < 64; tile++) {
    const building = sim.occupancy.at(tileX, tileY)
    if (building !== undefined && isWall(sim, building) && !isOwn(sim, player, building) && !friends?.includes(sim.world.get(building, Owner)?.player ?? 0)) {
      return { wall: building, x: x0 + dx * t, y: y0 + dy * t }
    }
    if (tileX === lastX && tileY === lastY) return undefined
    if (crossX < crossY) {
      t = crossX
      tileX += stepX
      crossX += deltaX
    } else {
      t = crossY
      tileY += stepY
      crossY += deltaY
    }
  }
  return undefined
}

/** Наземный взрыв оставляет гарь и разбивает фундамент. */
export interface Explosion {
  x: number
  y: number
  size: number
  ground: boolean
}

/** Полёт снарядов и попадания за один тик. Щиты и старый залп учитываются перед новыми выстрелами. */
export class WeaponFire {
  readonly blasts: Explosion[] = []
  private readonly shields: Dome[]

  constructor(private readonly sim: Sim, private readonly targets: CombatTargets) {
    this.shields = domes(sim)
  }

  /**
   * Наносит урон. source — кто стрелял: уцелевший свободный юнит отвечает ему огнём; (fromX, fromY) — откуда:
   * щит гасит только пришедшее из-за купола.
   */
  private hit(mark: Mark, amount: number, weapon: WeaponSpec, source: Entity, fromX: number, fromY: number) {
    const { sim, shields } = this
    const { world, time } = sim
    const { marks, dead, canHit, threatens } = this.targets
    if (dead.has(mark.entity)) return
    // Тик попадания помнит ремонт: под огнём не чинят, см. REPAIR_PAUSE.
    mark.health.hit = time.tick
    let damage = amount * (weapon.vs?.[mark.armor] ?? 1)
    if (shields.length) damage = absorb(sim, shields, mark.player, mark.x, mark.y, damage, fromX, fromY, !!marks.get(source)?.air)
    mark.health.value -= damage / mark.hp
    if (mark.health.value <= 0) {
      dead.add(mark.entity)
      return
    }
    const from = marks.get(source)
    // Идущий по приказу не отвлекается; патрульный — отвечает.
    if (!from || (world.has(mark.entity, Path) && !world.get(mark.entity, Tactics)?.patrol.length)) return
    const unit = world.has(mark.entity, Unit)
    const stance = unit ? stanceOf(sim, mark.entity) : 'defensive'
    // Кому велено не стрелять, тот не отвечает.
    if (stance === 'passive' || !sim.vision.seesEntity(mark.player, source)) return
    // Отвечают и сам юнит, и его турели. Занятый целью, которую выбрал сам и которая ему не опасна, бросает её.
    for (const gunner of [mark.entity, ...turretsOf(sim, mark.entity)]) {
      const armed = world.get(gunner, Armed)
      const own = weaponOf(sim, gunner)
      if (!armed || !own || !canHit(WEAPONS[own], mark.player, from)) continue
      const busy = armed.target === NONE ? undefined : marks.get(armed.target as Entity)
      if (armed.target !== NONE && (armed.ordered || !busy || threatens(busy, mark.air))) continue
      armed.target = source
      // Здание отвечает, только если само достаёт до стрелка: гнаться за ним может лишь носитель-юнит. Держащий
      // позицию тоже не гонится.
      armed.chase = unit && stance !== 'hold'
      armed.ordered = false
      armed.stuck = 0
      if (armed.chase) leaveHome(sim, mark.entity)
    }
  }

  /**
   * Попадание в точку: урон цели или всем врагам в радиусе взрыва. blocked — выстрел остановила стена:
   * тогда взрыв достаётся только стенам, а всё, что за ними, укрыто.
   */
  private impact(weapon: WeaponSpec, shot: ReturnType<typeof Shot.create>, x: number, y: number) {
    const { marks, near, canHit } = this.targets
    const { player, source, target, fromX, fromY, blocked } = shot
    if (!weapon.splash) {
      const mark = marks.get(target as Entity)
      if (mark && canHit(weapon, player, mark)) this.hit(mark, weapon.damage, weapon, source as Entity, fromX, fromY)
      return
    }
    for (const mark of near(x, y, weapon.splash)) {
      if (blocked && !mark.wall) continue
      if (!canHit(weapon, player, mark)) continue
      const distance = distanceTo(mark, x, y)
      if (distance > weapon.splash) continue
      this.hit(mark, weapon.damage * (1 - (1 - SPLASH_EDGE) * (distance / weapon.splash)), weapon, source as Entity, fromX, fromY)
    }
  }

  advance() {
    const { sim, shields, blasts } = this
    const { world, time } = sim
    const { marks } = this.targets
    // Взрывы и следы лучей доживают свой срок.
    const gone: Entity[] = []
    for (const [entity, blast] of world.query(Blast)) if (++blast.age >= blast.life) gone.push(entity)

    // Снаряды летят. Попадания — после обхода.
    const landed: Row<[typeof Shot, typeof Position]>[] = []
    for (const [entity, shot, position] of world.query(Shot, Position)) {
      const weapon: WeaponSpec = WEAPONS[shot.weapon]
      shot.age++
      if (!weapon.speed) {
        if (shot.age >= shot.life) gone.push(entity)
        continue
      }
      shot.prevX = position.x
      shot.prevY = position.y
      // Пуля и ракета следят за целью, пока она жива; ядро летит, куда выпущено.
      const mark = weapon.shot === 'shell' ? undefined : marks.get(shot.target as Entity)
      if (mark) {
        shot.toX = mark.x
        shot.toY = mark.y
      }
      const dx = shot.toX - position.x
      const dy = shot.toY - position.y
      const distance = Math.hypot(dx, dy)
      const move = weapon.speed * time.step
      // Купол чужого щита на пути: снаряд рвётся на его краю, урон берёт щит, внутрь ничего не долетает.
      if (shields.length) {
        const share = distance > 0 ? Math.min(1, move / distance) : 1
        const sourceUnit = world.get(shot.source as Entity, Unit)
        const fromAir = !!sourceUnit && flies(sourceUnit.type)
        const stop = stopper(sim, shields, shot.player, position.x, position.y, position.x + dx * share, position.y + dy * share, fromAir)
        if (stop) {
          stopShot(sim, stop.dome, weapon.damage)
          position.x = stop.x
          position.y = stop.y
          blasts.push({ x: stop.x, y: stop.y, size: weapon.splash ?? 0.2, ground: false })
          gone.push(entity)
          continue
        }
      }
      if (distance <= move || shot.age >= shot.life) {
        // Не догнавший цель снаряд сгорает там, где оказался.
        const reached = distance <= move
        if (reached) {
          position.x = shot.toX
          position.y = shot.toY
        }
        if (reached || weapon.splash) {
          landed.push([entity, shot, position])
        } else gone.push(entity)
        continue
      }
      position.x += (dx / distance) * move
      position.y += (dy / distance) * move
    }
    for (const [entity, shot, { x, y }] of landed) {
      const weapon = WEAPONS[shot.weapon]
      this.impact(weapon, shot, x, y)
      // Попадание в летающего земли не касается, даже если его сбили, пока снаряд летел.
      blasts.push({ x, y, size: weapon.splash ?? 0.2, ground: !shot.air })
      gone.push(entity)
    }
    for (const entity of gone) world.destroy(entity)
  }

  fire(carrier: Mark, position: { x: number; y: number }, aim: Turner, target: Mark, weaponType: WeaponType, range: number) {
    const { sim } = this
    const { world, time } = sim
    const { marks, near, friends, canHit } = this.targets
    const weapon = WEAPONS[weaponType]
    // Выстрел — из точки перед стрелком.
    const fromX = position.x + Math.cos(aim.body.facing) * aim.radius
    const fromY = position.y + Math.sin(aim.body.facing) * aim.radius
    const shot = { weapon: weaponType, player: carrier.player, source: carrier.entity, fromX, fromY, prevX: fromX, prevY: fromY }
    // Стена на линии огня принимает выстрел на себя: за ней укрытие. Турели зданий стоят выше стены и бьют поверх;
    // летающего стена не укрывает, и летающий стреляет поверх неё.
    const overWall = carrier.armor === 'building' || carrier.air || target.air || !STOPS_AT_WALL[weapon.shot] || !!weapon.lob
    const wall = overWall ? undefined : wallOnPath(sim, carrier.player, position.x, position.y, target.x, target.y, friends.get(carrier.player))
    const hitX = wall ? wall.x : target.x
    const hitY = wall ? wall.y : target.y
    if (weapon.speed) {
      // Ядру отпущено время до точки падения, наводящимся — пока не улетят слишком далеко.
      const reach = weapon.shot === 'shell' ? Math.hypot(hitX - fromX, hitY - fromY) : range * OVERFLY
      const life = Math.max(1, Math.ceil(reach / weapon.speed / time.step))
      const targetEntity = wall ? wall.wall : target.entity
      world.spawn(Position({ x: fromX, y: fromY }), Shot({ ...shot, target: targetEntity, toX: hitX, toY: hitY, blocked: wall !== undefined, air: !wall && target.air, life }))
      return
    }
    // Луч стены не обходит: лазер бьёт в неё, а не в цель за ней. Разряду стена не помеха — он бьёт через неё.
    if (wall) {
      world.spawn(Position({ x: fromX, y: fromY }), Shot({ ...shot, target: wall.wall, toX: hitX, toY: hitY, life: BEAM_TICKS }))
      sim.traces.add({ kind: 'burn', x: hitX, y: hitY })
      const mark = marks.get(wall.wall)
      if (mark) this.hit(mark, weapon.damage, weapon, carrier.entity, fromX, fromY)
      return
    }
    // Лазер, разряд и огонь бьют сразу; разряд и огонь перескакивают дальше на ближайших врагов.
    let damage = weapon.damage
    let from = { x: fromX, y: fromY }
    let next: Mark | undefined = target
    const struck = new Set<Entity>()
    for (let jump = 0; next; jump++) {
      const current: Mark = next
      struck.add(current.entity)
      world.spawn(
        Position({ x: from.x, y: from.y }),
        Shot({ ...shot, fromX: from.x, fromY: from.y, target: current.entity, toX: current.x, toY: current.y, life: BEAM_TICKS }),
      )
      // Разряд, перескочивший под куполом, всё равно пришёл снаружи: щит судит по стрелку.
      this.hit(current, damage, weapon, carrier.entity, fromX, fromY)
      // Луч прожигает землю там, куда попал.
      if (!current.air) sim.traces.add({ kind: 'burn', x: current.x, y: current.y })
      if (jump >= (weapon.chain ?? 0)) break
      damage *= CHAIN_DECAY
      from = current
      next = undefined
      let nearest = CHAIN_RANGE
      for (const mark of near(current.x, current.y, CHAIN_RANGE)) {
        if (struck.has(mark.entity) || !canHit(weapon, carrier.player, mark)) continue
        const distance = distanceTo(mark, current.x, current.y)
        if (distance >= nearest) continue
        nearest = distance
        next = mark
      }
    }
  }
}
