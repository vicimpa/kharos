import { allied } from '../players/allies'
import { withUnitSpace } from '../units/space'
import { attackPositions } from './positions'
import { combatTargets, distanceTo, hostile, type CombatTargets, type Mark } from './targets'
import type { Entity, Row } from '@kharos/engine/ecs'
import { Biome, Terrain, biomeAt, terrainAt } from '@kharos/engine/terrain'
import { isPaved } from '../terrain/paved'
import { dropCargo, dropScrap } from '../logistics/drops'
import { buildingSpec } from '../base/buildings'
import { NONE, isOwn, onTurn, ownerOf, turnToward, wrap } from '../common'
import { Landing, Armed, Blast, Building, Burst, Converting, Doomed, Health, Inventory, Off, Path, Pave, Position, Site, Tactics, Unit } from '../components'
import { releaseHauler } from '../logistics/haulers'
import { powerSupply } from '../economy/income'
import { repairStations } from '../base/construction'
import { WeaponFire, type Explosion } from './fire'
import { amountOf, take } from '../economy/inventory'
import { searchCut, searchedTiles, withSearchQuota } from '../units/path'
import { isEmpty, resupplying, spendAmmo, unitHasAmmo } from './supply'
import { meltdown } from '../economy/reactors'
import { protectionLeft, unprotect } from '../players/shelter'
import type { GameView, Sim } from '../state'
import { carrierOf, gunForLayer, turnerOf, turretsOf, weaponOf } from './turrets'
import { servicing, airborne, unitSpec } from '../units/unitTypes'
import { orderMove } from '../units/destination'
import { WEAPONS, type WeaponSpec } from './weapons'
import { LEASH, clearTactics, leaveHome, stanceOf } from '../units/tactics'
import { unitSight } from '../vision/sources'

/** Раз во сколько тиков свободный юнит высматривает врага, а гонящийся за целью прокладывает путь заново. */
const SCAN_TICKS = 5
/** На столько тайлов дальше считается цель, которая стрелку навредить не может: сперва бьют тех, кто опасен. */
const HARMLESS = 1000
const CHASE_TICKS = 20
/** На сколько тайлов ближе дальности выстрела подходит гонящийся: с запасом на то, что и он, и цель стоят не в центрах тайлов. */
const CHASE_MARGIN = 1.5
/**
 * Насколько дальше бьёт оружие, стоящее на здании: турель выше и устойчивее машины. Без надбавки враг с тем же
 * оружием бьёт здание рядом с турелью с дальности, считанной от края здания, и оказывается вне её досягаемости.
 */
export const TOWER_RANGE = 2
/** Сколько гонящихся за тик прокладывают путь и сколько тайлов они на это вместе осматривают; остальные ждут следующего раза. */
const CHASE_SEARCHES = 16
const CHASE_TILES = 15000
/** На сколько стрелков сдвигается начало обхода с каждым тиком. */
const SHOOTER_STRIDE = 17
/** Не нашедший пути гонящийся пробует снова вдвое реже с каждой неудачей, но не больше стольких удвоений. */
const STUCK_LIMIT = 3
/** Насколько точно юнит должен смотреть на цель, чтобы выстрелить, в радианах. */
const AIM = 0.12
/** Учебный противник: игрок, за которого никто не играет. Его юнитов создаёт отладочная команда spawnUnit. */
export const TRAINING_PLAYER = 9999

/** Ближе стольких тайлов к своему месту гонящийся, уже достающий до цели, встаёт стрелять. */
const SLOT_REACH = 0.75
/** Сколько тиков подряд гонящийся, уже достающий до цели, может простоять в заторе по пути к месту: дальше он стреляет, где стоит. */
const SLOT_PATIENCE = 10
/** Ближе стольких тайлов к своему месту гонящийся прокладывает путь к нему заново при каждой проверке погони. */
const SLOT_REPLAN = 4

/** Во сколько раз быстрее поправляется сама пехота у своей работающей ремонтной станции (с полной энергией). */
export const STATION_REGEN = 4

/**
 * Раз в тик: те, чья прочность восстанавливается сама (Health.regen), понемногу поправляются — кроме задетых в этот тик.
 * У своей ремонтной станции — быстрее, на долю её энергии.
 */
export function recover(sim: Sim) {
  const { world } = sim
  const stations = repairStations(sim)
  world.batch([Health], (entity, health) => {
    if (health.regen <= 0 || health.hit === sim.time.tick || health.value >= health.max) return
    let boost = 1
    if (stations.length) {
      const position = world.get(entity, Position)
      const player = ownerOf(sim, entity)
      for (const station of stations) {
        if (position && station.player === player && Math.hypot(position.x - station.x, position.y - station.y) <= station.radius) boost = Math.max(boost, 1 + (STATION_REGEN - 1) * station.share)
      }
    }
    health.value = Math.min(health.max, health.value + health.regen * boost * sim.time.step)
  })
}

/**
 * Хватит ли носителю боеприпасов на выстрел этим оружием. Турели зданий с BuildingSpec.ammo стреляют со склада,
 * юниты — из магазина (см. supply.ts); прочим зданиям хватает всегда.
 */
export function hasAmmo(sim: GameView, carrier: Entity, weapon: WeaponSpec) {
  const unit = sim.world.get(carrier, Unit)
  if (unit) return unitHasAmmo(sim, carrier, unit.type, weapon)
  const type = sim.world.get(carrier, Building)?.type
  if (type === undefined || !buildingSpec(type).ammo || !weapon.ammo) return true
  const store = sim.world.get(carrier, Inventory)
  return !!store && amountOf(store, 'ammo') >= weapon.ammo - 1e-9
}

export { canHitLayer, weaponOf } from './turrets'
export { buildingHp } from '../base/buildingTypes'

/** Может ли игрок приказать своим юнитам атаковать это: чужой юнит или чужое здание — не союзника, см. allies.ts. */
export function canAttack(sim: GameView, player: number, target: Entity) {
  const { world } = sim
  if (!world.has(target, Position) || (!world.has(target, Unit) && !world.has(target, Building))) return false
  const owner = ownerOf(sim, target)
  // Новичка под защитой не атакуют, см. shelter.ts.
  return hostile(player, owner) && !allied(sim, player, owner) && protectionLeft(sim, owner) === 0
}

/**
 * Приказывает юнитам игрока атаковать цель: они подходят на выстрел и бьют, пока цель жива. Турели носителя
 * берут цель вместе с ним, а сам носитель подъезжает к ней на выстрел турелей.
 * Чужие, безоружные и те, чьё оружие до цели не достаёт (по летающим), из списка выбрасываются.
 */
export function orderAttack(sim: Sim, player: number, units: Entity[], target: Entity, visibleOnly = false) {
  const { world } = sim
  if (!canAttack(sim, player, target) || (visibleOnly && !sim.vision.seesEntity(player, target))) return false
  const unit = world.get(target, Unit)
  const air = !!unit && airborne(sim, target, unit.type)
  const aim = (entity: Entity) => {
    const armed = gunForLayer(sim, entity, air)
    if (!armed) return false
    armed.target = target
    armed.chase = true
    armed.ordered = true
    armed.visibleOnly = visibleOnly
    armed.stuck = 0
    return true
  }
  let ordered = false
  for (const entity of new Set(units)) {
    if (!isOwn(sim, player, entity)) continue
    let armed = !!aim(entity)
    for (const turret of turretsOf(sim, entity)) if (aim(turret)) armed = true
    if (!armed) continue
    clearTactics(sim, entity)
    world.remove(entity, Path)
    ordered = true
  }
  if (ordered) unprotect(sim, player)
  return ordered
}

export type CombatPhase = 'targets' | 'shots' | 'gunners' | 'destruction'

/**
 * Раз в тик: бой. Вооружённые юниты бьют врагов — чужих юнитов и здания. Свободный юнит сам стреляет в тех, до кого
 * достаёт с места; получив приказ атаковать или попав под огонь, гонится за целью. Стреляет он только стоя
 * и повернувшись к цели. Снаряды летят и бьют, долетев; прочность, упавшая до нуля, — гибель.
 */
export function fight(sim: Sim, measured?: (phase: CombatPhase) => void) {
  const targets = combatTargets(sim)
  measured?.('targets')
  const shots = new WeaponFire(sim, targets)
  shots.advance()
  measured?.('shots')
  withUnitSpace(sim, () => fireGunners(sim, targets, shots))
  measured?.('gunners')
  resolveDestruction(sim, targets, shots.blasts)
  measured?.('destruction')
}

function fireGunners(sim: Sim, targets: CombatTargets, shots: WeaponFire) {
  const { world, time } = sim
  const { marks, near, canHit, threatens } = targets

  /** Доля энергии, которая достаётся потребителям каждой зоны; считается, когда выстрелит первый из них. */
  let supply: ReadonlyMap<Entity, number> | undefined
  /**
   * На какую долю скорострельности хватает энергии носителю. Здание-потребитель стреляет энергией зоны: не хватает —
   * стреляет реже, нет вовсе или стоит вне зоны — молчит. Остальным энергия не нужна.
   */
  const powerFor = (carrier: Entity) => {
    const type = world.get(carrier, Building)?.type
    if (type === undefined || (buildingSpec(type).power ?? 0) >= 0) return 1
    supply ??= powerSupply(sim)
    return supply.get(carrier) ?? 0
  }

  /** Списывает боеприпасы на выстрел: со склада турели или из магазина юнита. false — стрелять нечем. */
  const spend = (carrier: Entity, weapon: WeaponSpec) => {
    if (!hasAmmo(sim, carrier, weapon)) return false
    const unit = world.get(carrier, Unit)
    if (unit) {
      spendAmmo(sim, carrier, unit.type, weapon)
      return true
    }
    const store = world.get(carrier, Inventory)
    if (store && weapon.ammo) take(store, 'ammo', weapon.ammo)
    return true
  }

  // Стрелки. Список собирается заранее: дальше мир и обходится заново, и меняется.
  const shooters: Row<[typeof Armed]>[] = []
  world.batch([Armed], (entity, armed) => { shooters.push([entity, armed]) })
  const slotOf = attackPositions(sim, shooters, targets)

  const chasingTarget = (gunner: Entity) => {
    const armed = world.get(gunner, Armed)
    return !!armed && armed.chase && armed.target !== NONE
  }
  /** Путь погони достаточно найти у самого носителя или у одной из его турелей. */
  const inChase = (carrier: Entity) => chasingTarget(carrier) || turretsOf(sim, carrier).some(chasingTarget)

  let searches = 0
  /** Носители, которым в этот тик уже проложен путь к цели. */
  const chasing = new Set<Entity>()
  const searchedBefore = searchedTiles()
  // Обход каждый тик начинается с нового места: иначе норма поисков пути всегда доставалась бы одним и тем же.
  const first = shooters.length ? (time.tick * SHOOTER_STRIDE) % shooters.length : 0
  for (let index = 0; index < shooters.length; index++) {
    const [entity, armed] = shooters[(first + index) % shooters.length]
    if (armed.cooldown > 0) armed.cooldown--
    // У свободного стрелка между осмотрами меняется только таймер. Место в обходе сохраняем для очереди погонь.
    const scanning = onTurn(time, entity, SCAN_TICKS)
    if (!scanning && armed.target === NONE && !armed.chase && !armed.ordered) continue
    // Турель стреляет с носителя: её место — своё, а чей выстрел и кому отвечать огнём — носителя.
    const carrier = carrierOf(sim, entity)
    const mounted = carrier !== entity
    const body = marks.get(carrier)
    const position = world.get(entity, Position)
    const turner = turnerOf(sim, entity)
    const weaponType = weaponOf(sim, entity)
    if (!body || !position || !turner || !weaponType || servicing(sim, carrier) || world.has(carrier, Landing) || world.has(carrier, Converting) || world.has(carrier, Site) || world.has(carrier, Off)) continue
    const weapon: WeaponSpec = WEAPONS[weaponType]
    const range = weapon.range + (body.armor === 'building' ? TOWER_RANGE : 0)

    let target = armed.target === NONE ? undefined : marks.get(armed.target as Entity)
    if (target && !canHit(weapon, body.player, target)) target = undefined
    // Маршрут до последней виденной позиции остаётся. Новые координаты цели в тумане в погоню не попадут.
    if (target && (!armed.ordered || armed.visibleOnly) && !sim.vision.seesEntity(body.player, target.entity)) target = undefined
    // Гонится за целью тот, кто ездит: юнит сам, турель — на своём носителе. Стреляет турель и на ходу.
    const moving = world.has(carrier, Path)
    const unitCarrier = world.get(carrier, Unit)
    // Расстрелявший магазин молчит: цель бросает и новой не ищет, пока не пополнится, см. supply.ts.
    if (unitCarrier && isEmpty(sim, carrier)) {
      // Путь погони — боя, а не игрока: гнаться больше не за чем.
      if (armed.chase) world.remove(carrier, Path)
      Object.assign(armed, { target: NONE, chase: false, ordered: false })
      continue
    }
    // Идущий за боеприпасами в погоню не уходит: бьёт, до кого достаёт, как держащий позицию.
    const stance = unitCarrier ? (resupplying(sim, carrier) ? 'hold' : stanceOf(sim, carrier)) : 'defensive'
    // Агрессивный в походе — идёт, куда послали, или возвращается после погони — высматривает врага, как патрульный:
    // бьёт всё, что увидел по дороге, и идёт дальше. Приказ атаковать цель — не поход: с ним юнит на других не смотрит.
    const tactics = world.get(carrier, Tactics)
    const patrolling = !!tactics?.patrol.length || (stance === 'aggressive' && !!tactics?.away)
    // Агрессивный высматривает на всю дальность обзора и гонится за найденным. Турель носителя, едущего по приказу
    // игрока, — только на выстрел: стреляет на ходу, но носитель за врагом не уводит.
    const lookout = scanning && stance === 'aggressive' && unitCarrier && (!moving || patrolling || inChase(carrier))
      ? Math.max(range, unitSight(unitCarrier.type)) : range
    /**
     * Ближайший враг в пределах обзора: сперва те, кто стрелку опасен, потом юниты, потом здания. dangerous —
     * только опасные.
     */
    const look = (dangerous: boolean) => {
      let found: Mark | undefined
      let best = Infinity
      for (const mark of near(position.x, position.y, lookout, body.player)) {
        if (!canHit(weapon, body.player, mark)) continue
        const danger = threatens(mark, body.air)
        if (dangerous && !danger) continue
        const distance = distanceTo(mark, position.x, position.y)
        if (distance > lookout || distance < (weapon.minRange ?? 0)) continue
        const order = distance + (mark.armor === 'building' ? range : 0) + (danger ? 0 : HARMLESS)
        if (order >= best || !sim.vision.seesEntity(body.player, mark.entity)) continue
        best = order
        found = mark
      }
      return found
    }
    // Занятый целью, которую выбрал сам и которая ему не опасна, бросает её ради того, кто опасен.
    if (target && !armed.ordered && stance !== 'passive' && scanning && !threatens(target, body.air)) {
      const danger = look(true)
      if (danger) {
        target = danger
        armed.target = danger.entity
        armed.stuck = 0
        if (distanceTo(danger, position.x, position.y) > range && unitCarrier) {
          armed.chase = true
          leaveHome(sim, carrier)
        }
      }
    }
    if (!target) {
      armed.target = NONE
      armed.chase = false
      armed.ordered = false
      // Свободный юнит высматривает врага в пределах выстрела: сперва юнитов, потом здания. Идущий по приказу не
      // высматривает, патрульный — высматривает. Кому велено не стрелять — не высматривает вовсе.
      if (stance === 'passive' || (moving && !mounted && !patrolling) || !scanning) continue
      // В походе и по дороге назад агрессивный отвлекается только на тех, кто ему опасен: безобидное приказу идти
      // не помеха — иначе от чужих построек его было бы не увести.
      target = look(moving && !tactics?.patrol.length && !!tactics?.away)
      if (!target) continue
      armed.target = target.entity
      if (distanceTo(target, position.x, position.y) > range) {
        armed.chase = true
        leaveHome(sim, carrier)
      }
    }

    // Юнит в обороне, убежавший за врагом дальше поводка от места, где стоял, бросает погоню и вернётся туда.
    if (!armed.ordered && armed.chase && stance === 'defensive' && tactics?.away && Math.hypot(position.x - tactics.homeX - 0.5, position.y - tactics.homeY - 0.5) > LEASH) {
      armed.target = NONE
      armed.chase = false
      continue
    }

    const distance = distanceTo(target, position.x, position.y)
    if (distance > range) {
      if (!armed.chase || !unitCarrier) armed.target = NONE
      // Носитель везёт к цели одна его турель за тик: остальным ехать с ним же.
      else if (mounted && chasing.has(carrier)) continue
      // Вставший трогается снова не каждый тик, а не нашедший пути — всё реже: искать его без конца слишком дорого.
      else if (onTurn(time, entity, moving ? CHASE_TICKS : SCAN_TICKS << Math.min(armed.stuck, STUCK_LIMIT))) {
        // Едет на своё место вокруг цели; не нашлось места — просто на выстрел от неё.
        const slot = slotOf(target, carrier)
        const goalX = Math.floor(slot ? slot.x : target.x)
        const goalY = Math.floor(slot ? slot.y : target.y)
        // Цель с места не сошла — прежний путь годится. Но у самого места путь к нему прокладывается заново: проложенный,
        // пока соседи ещё ехали, ведёт сквозь тех, кто с тех пор встал стрелять.
        const path = world.get(carrier, Path)
        const carrierAt = world.get(carrier, Position)!
        const close = !!slot && Math.hypot(carrierAt.x - slot.x, carrierAt.y - slot.y) < SLOT_REPLAN
        if (path && !close && path.slot === !!slot && Math.abs(path.goalX - goalX) <= 1 && Math.abs(path.goalY - goalY) <= 1) continue
        // Остальные дождутся своей очереди: сотня поисков пути за тик — заметная запинка.
        if (searches++ >= CHASE_SEARCHES || searchedTiles() - searchedBefore >= CHASE_TILES) continue
        // Идти надо не в саму цель, а на выстрел от неё: цель занята, а к зданию или в гущу врагов и не подойти.
        const near = slot ? 0 : Math.max(0, weapon.range - CHASE_MARGIN) + Math.max(target.width, target.height) / 2
        chasing.add(carrier)
        withSearchQuota(CHASE_TILES - (searchedTiles() - searchedBefore), () => {
          orderMove(sim, carrier, goalX, goalY, undefined, 0, near)
          const next = world.get(carrier, Path)
          if (next && slot) next.slot = true
          // Не нашедший пути ищет всё реже; тот, чей поиск оборвала норма, — не в счёт: путь у него, может, и есть.
          if (next) armed.stuck = 0
          else if (!searchCut()) armed.stuck++
        })
      }
      continue
    }
    // В мёртвой зоне оружие молчит. Сам выбранную цель стрелок бросает: найдёт другую, подальше.
    if (distance < (weapon.minRange ?? 0)) {
      if (!armed.chase) armed.target = NONE
      continue
    }
    // На выстреле: гнавшийся встаёт. Идущий по приказу игрока не стреляет — цели у него нет; турель на едущем
    // по приказу носителе стреляет, но носитель не останавливает.
    // Патрульный встаёт драться и продолжит обход, когда бой кончится.
    // Гонящийся, который едет на своё место у цели, на выстрел попадает раньше, чем на место: он едет дальше, освобождая
    // подход задним, а турель на нём стреляет на ходу. Застрял в заторе по пути — стреляет, где стоит.
    const path = moving ? world.get(carrier, Path) : undefined
    const carrierAt = world.get(carrier, Position)!
    const toSlot = !!path?.slot && armed.chase && path.wait < SLOT_PATIENCE && Math.hypot(carrierAt.x - path.goalX - 0.5, carrierAt.y - path.goalY - 0.5) > SLOT_REACH
    if (toSlot && !mounted) continue
    if (moving && !toSlot && (!mounted || armed.chase || patrolling)) world.remove(carrier, Path)

    const wanted = Math.atan2(target.y - position.y, target.x - position.x)
    const { body: aimer } = turner
    aimer.facing = turnToward(aimer.facing, wanted, turner.turn * time.step)
    if (armed.cooldown > 0 || Math.abs(wrap(wanted - aimer.facing)) > AIM) continue
    // Турель здания стреляет боеприпасами с его склада: кончились — молчит, пока не подвезут. Та, что на энергии, —
    // энергией зоны: при нехватке перезаряжается дольше, без энергии молчит.
    const power = powerFor(carrier)
    if (!power || !spend(carrier, weapon)) continue
    armed.cooldown = Math.max(1, Math.round(weapon.reload / time.step / power))

    shots.fire(body, position, turner, target, weaponType, range)
  }
}

function resolveDestruction(sim: Sim, targets: CombatTargets, blasts: Explosion[]) {
  const { world, time } = sim
  const { marks, near, dead, safe } = targets
  // Сдавшийся игрок взрывает своё: пришёл черёд — гибель, как от выстрела.
  const vanished: Entity[] = []
  for (const [entity, doomed] of world.query(Doomed)) {
    if (--doomed.left > 0) continue
    if (marks.has(entity)) dead.add(entity)
    else vanished.push(entity)
  }
  for (const entity of vanished) world.destroy(entity)

  // Аварии и ядерные удары бьют всех вокруг без разбора — своих и союзников тоже; щит их не держит. Под защитой
  // новичка урона нет.
  const bursts: Entity[] = []
  for (const [entity, burst, position] of world.query(Burst, Position)) {
    bursts.push(entity)
    for (const mark of near(position.x, position.y, burst.radius)) {
      if (dead.has(mark.entity) || safe.has(mark.player)) continue
      const distance = distanceTo(mark, position.x, position.y)
      if (distance > burst.radius) continue
      mark.health.hit = time.tick
      const share = distance <= burst.core ? 1 : (burst.radius - distance) / (burst.radius - burst.core)
      mark.health.value -= (burst.damage * share) / mark.hp
      if (mark.health.value <= 0) dead.add(mark.entity)
    }
    blasts.push({ x: position.x, y: position.y, size: burst.radius, ground: true })
  }
  for (const entity of bursts) world.destroy(entity)

  // Болото красных пустошей едкое: жжёт стоящих в нём наземных юнитов.
  const burn = sim.rules.toxicSwamp * time.step
  if (burn > 0) {
    for (const mark of marks.values()) {
      if (mark.air || mark.radius === 0 || dead.has(mark.entity)) continue
      const x = Math.floor(mark.x)
      const y = Math.floor(mark.y)
      if (terrainAt(sim.land, x, y) !== Terrain.Swamp || biomeAt(sim.land, x, y) !== Biome.RedWastes) continue
      // Мост над болотом не жжёт.
      if (isPaved(sim, 'road', x, y)) continue
      // Отметка попадания: пока стоит в болоте, не чинится и сам не залечивается.
      mark.health.hit = time.tick
      mark.health.value -= burn
      if (mark.health.value <= 0) dead.add(mark.entity)
    }
  }

  for (const entity of dead) {
    const mark = marks.get(entity)!
    blasts.push({ x: mark.x, y: mark.y, size: mark.radius ? mark.radius * 2 : Math.max(mark.width, mark.height) * 0.7, ground: !mark.air })
    // От техники остаётся остов, от пехоты — только гарь.
    const unit = world.get(entity, Unit)
    if (unit && !mark.air && unitSpec(unit.type).kind !== 'infantry') {
      sim.traces.add({ kind: 'wreck', type: unit.type, facing: unit.facing, x: mark.x, y: mark.y })
      const spec = unitSpec(unit.type)
      // Начальная база, авиация на стоянке, сдача и самоуничтожение не дают металла.
      if (unit.type !== 'mcv' && spec.kind !== 'air' && !world.has(entity, Doomed)) {
        dropScrap(sim, mark.x, mark.y, spec.materials?.metal ?? 0)
      }
    }
    releaseHauler(sim, entity)
    // Реактор с топливом взрывается в следующем бою; топливо сгорает в аварии и на землю не падает.
    meltdown(sim, entity)
    // Груз со склада здания и из кузова остаётся на земле.
    dropCargo(sim, entity)
    world.destroy(entity)
  }
  for (const { x, y, size, ground } of blasts) {
    world.spawn(Position({ x, y }), Blast({ size, life: Math.round((0.25 + size * 0.2) / time.step) }))
    if (ground) sim.traces.add({ kind: 'scar', x, y, size })
    if (ground) breakSlabs(sim, x, y, size)
  }
}

/** Взрыв меньше этого — пуля: фундамент от неё не трескается. */
const SLAB_BLAST = 0.5

/** Наземный взрыв разбивает фундамент: плиты, чьи центры в его радиусе, и ту, на которую он пришёлся. Пуля — нет. */
export function breakSlabs(sim: Sim, x: number, y: number, size: number) {
  if (size < SLAB_BLAST) return
  const radius = size / 2
  const broken: Entity[] = []
  for (let tileY = Math.floor(y - radius); tileY <= Math.floor(y + radius); tileY++) {
    for (let tileX = Math.floor(x - radius); tileX <= Math.floor(x + radius); tileX++) {
      const hit = tileX === Math.floor(x) && tileY === Math.floor(y)
      if (!hit && Math.hypot(tileX + 0.5 - x, tileY + 0.5 - y) > radius) continue
      // Готовая плита уходит со слоя, а с ней и работа над ней: укладка или разбор.
      if (isPaved(sim, 'foundation', tileX, tileY)) sim.paving.lift(tileX, tileY)
      const entity = sim.paving.at(tileX, tileY)
      if (entity !== undefined && sim.world.get(entity, Pave)?.kind === 'foundation') broken.push(entity)
    }
  }
  for (const entity of broken) sim.world.destroy(entity)
}
