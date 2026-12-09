import type { DataOf, Entity, RowPlan, World, WorldView } from '@kharos/engine/ecs'
import { TURRETS, type TurretType, type TurretSpec } from '../data/turrets'
import { BUILDINGS, buildingSpec } from '../base/buildingTypes'
import { NONE, turnToward, wrap } from '../common'
import { Armed, Attached, Building, Carrier, Owner, Position, Repair, Turret, Unit } from '../components'
import type { GameView, Sim } from '../state'
import { UNITS, unitSpec } from '../units/unitTypes'
import { mountedAt, mounts, type MountInput } from './mount'
import { WEAPONS, hitsLayer, type WeaponType } from './weapons'

export { TURRETS, type TurretSpec, type MountSpec, type TurretType } from '../data/turrets'

export const TURRET_TYPES = Object.keys(TURRETS) as TurretType[]
export const turretSpec = (type: TurretType): TurretSpec => TURRETS[type]

/** Центр и направление носителя: у здания Position — левый верхний угол, у юнита — уже центр. */
function carrierPose(world: WorldView, entity: Entity) {
  if (entity === NONE) return undefined
  const position = world.get(entity, Position)
  const unit = world.get(entity, Unit)
  const building = unit ? undefined : world.get(entity, Building)
  if (!position || (!unit && !building)) return undefined
  if (unit) return { x: position.x, y: position.y, facing: unit.facing }
  const { width, height } = BUILDINGS[building!.type]
  return { x: position.x + width / 2, y: position.y + height / 2, facing: 0 }
}

/** Ставит на юнит или здание турели, положенные его виду, и записывает их в его Carrier. */
export function mountTurrets(world: World, entity: Entity) {
  const unit = world.get(entity, Unit)
  const building = unit ? undefined : world.get(entity, Building)
  const mounts = unit ? unitSpec(unit.type).mounts : building ? buildingSpec(building.type).mounts : undefined
  const pose = carrierPose(world, entity)
  if (!mounts || !pose) return
  const player = world.get(entity, Owner)?.player ?? 0
  const turrets: number[] = []
  for (const { turret: type, along, across } of mounts) {
    const at = mountedAt(pose.x, pose.y, pose.facing, along, across)
    const spec = turretSpec(type)
    const turret = world.spawn(
      Position(at),
      Owner({ player }),
      Attached({ parent: entity, along, across }),
      Turret({ type, prevX: at.x, prevY: at.y }),
    )
    if (spec.weapon) world.add(turret, Armed)
    if (spec.repair) world.add(turret, Repair({ radius: spec.repair }))
    turrets.push(turret)
  }
  world.add(entity, Carrier({ turrets }))
}

/** Носитель турели или сама сущность, если она ни к чему не прикреплена. */
export const carrierOf = (sim: GameView, entity: Entity): Entity => (sim.world.get(entity, Attached)?.parent as Entity | undefined) ?? entity

/** Турели носителя; у сущности без них — пусто. */
export const turretsOf = (sim: GameView, entity: Entity): readonly Entity[] => (sim.world.get(entity, Carrier)?.turrets ?? []) as Entity[]

/** Оружие юнита или турели; undefined — безоружен. */
export const weaponOf = (sim: GameView, entity: Entity): WeaponType | undefined => {
  const type = sim.world.get(entity, Unit)?.type
  if (type) return unitSpec(type).weapon
  const turret = sim.world.get(entity, Turret)?.type
  return turret && TURRETS[turret].weapon
}

/** Состояние стрелка, которому можно назначить цель в этом слое. */
export function gunForLayer(sim: Sim, gunner: Entity, air: boolean) {
  const weapon = weaponOf(sim, gunner)
  return weapon && hitsLayer(WEAPONS[weapon], air) ? sim.world.get(gunner, Armed) : undefined
}

/** Слой доступен, если по нему стреляет сам носитель или одна из его турелей. */
export function canHitLayer(sim: Sim, entity: Entity, air: boolean) {
  if (gunForLayer(sim, entity, air)) return true
  for (const turret of turretsOf(sim, entity)) if (gunForLayer(sim, turret, air)) return true
  return false
}

function clearTarget(sim: Sim, gunner: Entity) {
  const armed = sim.world.get(gunner, Armed)
  if (!armed) return
  armed.target = NONE
  armed.chase = false
  armed.ordered = false
}

/** Снимает с юнита и его турелей цель: они снова бьют только тех, до кого достают с места. */
export function stopAttack(sim: Sim, entity: Entity) {
  clearTarget(sim, entity)
  for (const turret of turretsOf(sim, entity)) clearTarget(sim, turret)
}

export interface Turner {
  body: { facing: number }
  turn: number
  radius: number
}

/**
 * То, что поворачивается само: юнит или турель. body.facing можно менять, turn — скорость поворота в радианах
 * в секунду, radius — радиус в тайлах. undefined — сущность не поворачивается: например, здание.
 */
export function turnerOf(sim: GameView, entity: Entity): Turner | undefined {
  const unit = sim.world.get(entity, Unit)
  if (unit) return { body: unit, turn: UNITS[unit.type].turn, radius: UNITS[unit.type].radius }
  const turret = sim.world.get(entity, Turret)
  if (!turret) return undefined
  // Турель хранит поворот относительно носителя, а наводят её в мировых углах.
  const hull = sim.world.get(sim.world.get(entity, Attached)?.parent as Entity, Unit)
  const base = () => hull?.facing ?? 0
  const body = {
    get facing() {
      return wrap(base() + turret.angle)
    },
    set facing(value: number) {
      turret.angle = wrap(value - base())
    },
  }
  return { body, turn: TURRETS[turret.type].turn, radius: TURRETS[turret.type].radius }
}

/**
 * Ставит турель на её место на носителе. false — носителя нет. Так же место турели находит и клиент: хост его
 * не шлёт, см. wire.ts.
 */
export function placeTurret(world: WorldView, attached: { parent: number; along: number; across: number }, position: { x: number; y: number }) {
  const pose = carrierPose(world, attached.parent as Entity)
  if (!pose) return false
  const { x, y } = mountedAt(pose.x, pose.y, pose.facing, attached.along, attached.across)
  position.x = x
  position.y = y
  return true
}

type MountTarget = DataOf<[typeof Position, typeof Turret]>

function remember(position: MountTarget[0], turret: MountTarget[1]) {
  turret.prevX = position.x
  turret.prevY = position.y
  turret.prevAngle = turret.angle
}

/** После движения берём позы носителей. Координаты и удаления публикует только владелец мира. */
export function followCarriers(sim: Sim, plan?: RowPlan) {
  const { world } = sim
  const orphans: Entity[] = []
  if (plan?.accepts(world.count(Attached))) {
    const poses: MountInput[] = []
    const targets: MountTarget[] = []
    world.batch([Attached, Position, Turret], (entity, attached, position, turret) => {
      const pose = carrierPose(world, attached.parent as Entity)
      if (!pose) {
        remember(position, turret)
        orphans.push(entity)
        return
      }
      poses.push({ x: pose.x, y: pose.y, facing: pose.facing, along: attached.along, across: attached.across })
      targets.push([position, turret])
    })
    plan.run(mounts, sim.time, poses, results => {
      for (let i = 0; i < results.length; i++) {
        const [position, turret] = targets[i]
        remember(position, turret)
        position.x = results[i].x
        position.y = results[i].y
      }
    })
  } else {
    world.batch([Attached, Position, Turret], (entity, attached, position, turret) => {
      remember(position, turret)
      if (!placeTurret(world, attached, position)) orphans.push(entity)
    })
  }
  for (const entity of orphans) world.destroy(entity)
}

/**
 * Раз в тик, после работ и боя: турель без цели и без работы поворачивается туда же, куда смотрит её носитель.
 * Так свободные башни едут стволом вперёд, а не туда, куда стреляли в последний раз.
 */
export function restTurrets(sim: Sim) {
  const { world, time } = sim
  world.batch([Turret], (entity, turret) => {
    if ((world.get(entity, Armed)?.target ?? NONE) !== NONE || (world.get(entity, Repair)?.target ?? NONE) !== NONE) return
    turret.angle = turnToward(turret.angle, 0, TURRETS[turret.type].turn * time.step)
  })
}

/** Может ли носитель воевать: вооружён сам или несёт вооружённые турели. */
export const canFight = (sim: GameView, entity: Entity) =>
  sim.world.has(entity, Armed) || turretsOf(sim, entity).some((turret) => sim.world.has(turret, Armed))
