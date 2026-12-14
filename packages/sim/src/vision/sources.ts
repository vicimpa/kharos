import type { World } from '@kharos/engine/ecs'
import { BUILDINGS, buildingSpec } from '../base/buildingTypes'
import { Attached, Building, Flight, Glare, Off, Owner, Position, Scan, Site, Unit } from '../components'
import { TURRETS } from '../combat/turrets'
import { unitSpec, type UnitType } from '../units/unitTypes'
import { WEAPONS, type UnitClass } from '../combat/weapons'

/** Сколько тайлов от своего центра видит юнит каждого класса, если у вида нет своего числа. */
const CLASS_SIGHT: Record<UnitClass, number> = { infantry: 7, vehicle: 8, heavy: 8, air: 10 }
/** Насколько обзор дальше самого дальнобойного оружия: стрелок видит, в кого стреляет, с запасом. */
const SIGHT_OVER_RANGE = 1.5
/** Сколько тайлов от края видит готовое здание и стройка, если у вида нет своего числа. */
const BUILDING_SIGHT = 4
const SITE_SIGHT = 2
/** Вспышка разведки радара: радиус в тайлах и сколько тиков она светит (20 тиков в секунду), см. radar.ts. */
export const SCAN_SIZE = 6
const SCAN_TICKS = 30

/** Дальность самого дальнобойного оружия у вида — своего или на турелях. */
function longestRange(weapon: keyof typeof WEAPONS | undefined, mounts: readonly { turret: keyof typeof TURRETS }[] = []) {
  let range = weapon ? WEAPONS[weapon].range : 0
  for (const { turret } of mounts) {
    const own = TURRETS[turret].weapon
    if (own) range = Math.max(range, WEAPONS[own].range)
  }
  return range
}

const sights = new Map<UnitType, number>()

/** Сколько тайлов от своего центра видит юнит вида type. Описания видов не меняются, и число считается раз. */
export function unitSight(type: UnitType) {
  let sight = sights.get(type)
  if (sight === undefined) {
    const spec = unitSpec(type)
    const range = longestRange(spec.weapon, spec.mounts)
    sight = Math.max(spec.sight ?? CLASS_SIGHT[spec.kind], range ? range + SIGHT_OVER_RANGE : 0)
    sights.set(type, sight)
  }
  return sight
}

const buildingSights = new Map<keyof typeof BUILDINGS, number>()

/**
 * Сколько тайлов от своего центра видит здание вида type; стройка видит меньше. off — здание выключено или ему не
 * хватает энергии (Scan.dark у радара). Готовое — число считается раз на вид.
 */
export function buildingSight(type: keyof typeof BUILDINGS, site = false, off = false) {
  const spec = buildingSpec(type)
  const half = Math.max(spec.width, spec.height) / 2
  if (site) return half + SITE_SIGHT
  // Радар без тока видит как обычное здание.
  if (off) return half + BUILDING_SIGHT
  let sight = buildingSights.get(type)
  if (sight === undefined) {
    const range = longestRange(undefined, spec.mounts)
    sight = Math.max(spec.sight ?? half + BUILDING_SIGHT, range ? range + SIGHT_OVER_RANGE : 0)
    buildingSights.set(type, sight)
  }
  return sight
}

// Индекс строится один раз на пересчёт обзора. Порядок источников сохраняет порядок тайлов в сетевой правке.
type Light = { x: number; y: number; radius: number; order: number }
export function collectLight(world: World, now: number, players?: ReadonlySet<number>) {
  const owned = new Map<number, Light[]>()
  const glare: Light[] = []
  let order = 0
  const add = (player: number, x: number, y: number, radius: number) => {
    let lights = owned.get(player)
    if (!lights) owned.set(player, (lights = []))
    lights.push({ x, y, radius, order: order++ })
  }
  world.batch([Unit, Owner, Position], (entity, unit, owner, position) => {
    if (unitSpec(unit.type).flight && world.get(entity, Flight)?.seconds === 0) return
    if ((!players || players.has(owner.player)) && !world.has(entity, Attached)) add(owner.player, position.x, position.y, unitSight(unit.type))
  })
  world.batch([Building, Owner, Position], (entity, building, owner, position) => {
    if ((players && !players.has(owner.player)) || world.has(entity, Attached)) return
    const { width, height } = BUILDINGS[building.type]
    const off = world.has(entity, Off) || world.get(entity, Scan)?.dark
    const radius = buildingSight(building.type, world.has(entity, Site), off)
    add(owner.player, position.x + width / 2, position.y + height / 2, radius)
  })
  for (const [, flash, owner] of world.query(Scan, Owner)) {
    if ((!players || players.has(owner.player)) && flash.tick >= 0 && now - flash.tick < SCAN_TICKS) add(owner.player, flash.x, flash.y, SCAN_SIZE)
  }
  for (const [, flash, position] of world.query(Glare, Position)) {
    if (now < flash.until) glare.push({ x: position.x, y: position.y, radius: flash.radius, order: order++ })
  }
  return { owned, glare }
}
