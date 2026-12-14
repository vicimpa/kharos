import type { Entity } from '@kharos/engine/ecs'
import {
  Building, Chaser, Converting, Deposit, Doomed, Drop, Gate, Ghost, Glare, Hauler, Health, Mark, Off, Owner,
  Pave, Player, Position, Producer, Scan, Shield, Silo, Site, Trade, Transfer, Unit,
} from '@kharos/sim/components'
import type { PowerState } from '@kharos/sim/economy'
import { isDefeated, protectionLeft } from '@kharos/sim/players'
import { NO_PAVE } from '@kharos/sim/terrain'
import { HEARING, NOTICE_VOLUME, soundCenter, type SoundOutput, type SoundScene } from './hearing'
import { shuttlePose, type ShuttleOrder } from '../shuttle'
import { SILO_DOORS_OPEN, launchProgress } from '../missiles'

interface Point { x: number; y: number }

/** Строящееся работает, пока его прогресс менялся не раньше этого, в секундах: стройка без материалов молчит. */
const WORK_HOLD = 0.6
/** Ядерный взрыв слышен издалека: досягаемость во столько раз больше обычной. */
const NUKE_HEARING = 6
/** За сколько секунд до ядерного удара пищит отсчёт, раз в секунду. */
const COUNTDOWN = 10
/** Подобранный груз и снятое покрытие тише: это не событие, а уборка. */
const QUIET = 0.5

/** Что помнится о стройке: разбирают ли её, сколько сделано, до каких пор она звучит работой и где стоит. */
interface SiteMemory {
  demolish: boolean
  progress: number
  until: number
  at: Point | null
}

function snapshot() {
  return {
    silos: new Map<Entity, { start: number; ready: boolean; doors: boolean }>(),
    shields: new Map<Entity, { hit: number; up: boolean }>(),
    gates: new Map<Entity, boolean>(),
    sites: new Map<Entity, SiteMemory>(),
    units: new Set<Entity>(),
    laying: new Map<Entity, Point>(),
    scans: new Map<Entity, number>(),
    levels: new Map<Entity, number>(),
    glares: new Set<Entity>(),
    chasers: new Set<Entity>(),
    trades: new Map<Entity, { buy: boolean; flying: boolean }>(),
    shuttles: new Map<Entity, NonNullable<ReturnType<typeof shuttlePose>>['cue']>(),
    transfers: new Map<Entity, { x: number; y: number; to: number }>(),
    owners: new Map<Entity, number>(),
    spent: new Map<Entity, boolean>(),
    switched: new Map<Entity, boolean>(),
    loads: new Map<Entity, boolean>(),
    crates: new Map<Entity, Point>(),
    removing: new Map<Entity, Point>(),
    packing: new Map<Entity, Point>(),
    burning: new Map<Entity, { x: number; y: number; health: number }>(),
  }
}

export function createSoundEvents(scene: SoundScene, { play, notice }: SoundOutput) {
  let past = snapshot()
  let current = snapshot()
  let countdown = Infinity
  let doomed = 0
  let sheltered = false
  let lost = false
  let research = -1
  let rewards = -1
  let chatSeen: NonNullable<SoundScene['session']>['chat'] | undefined
  const centerOf = (entity: Entity) => soundCenter(scene.sim, entity)
  const own = (entity: Entity) => scene.sim.world.get(entity, Owner)?.player === scene.player

  function defenses(fresh: boolean) {
    const { time, world } = scene.sim
    // Шахты: створки, пар, двигатель, старт; своя боеголовка готова.
    for (const [entity, silo] of world.query(Silo)) {
      const { x, y } = centerOf(entity)
      const before = past.silos.get(entity)
      const share = launchProgress(silo.start, time.tick + time.alpha, time.step)
      const doors = share >= SILO_DOORS_OPEN
      current.silos.set(entity, { start: silo.start, ready: silo.ready, doors })
      if (!fresh && before) {
        if (doors && !before.doors) play('doorsLocked', x, y)
        if (before.start >= 0 && silo.start < 0 && !silo.ready) play('liftoff', x, y, NUKE_HEARING / 2)
        if (silo.ready && !before.ready && own(entity)) notice('warheadReady')
      }
    }

    // Ядерный взрыв: вспышка в точке удара.
    for (const [entity, , position] of world.query(Glare, Position)) {
      current.glares.add(entity)
      if (!fresh && !past.glares.has(entity)) play('nukeBlast', position.x, position.y, NUKE_HEARING)
    }

    // Перехватчик: старт ракеты со станка — тот же рёв, что у шахты, но короче слышен.
    for (const [entity, chaser] of world.query(Chaser)) {
      current.chasers.add(entity)
      if (!fresh && !past.chasers.has(entity)) play('liftoff', chaser.fromX, chaser.fromY, NUKE_HEARING / 3, 0.7)
    }

    // Отсчёт перед ударом по своим: метка удара видна тем, чьё под ней.
    let left = Infinity
    for (const [, mark] of world.query(Mark)) {
      if (mark.kind === 'strike') left = Math.min(left, (mark.until - time.tick) * time.step)
    }
    const second = Math.ceil(left)
    if (second <= COUNTDOWN && second < countdown) notice('countdown')
    countdown = second

    // Щиты: принял удар, пробит, поднялся.
    for (const [entity, shield] of world.query(Shield)) {
      const up = shield.charge > 0
      current.shields.set(entity, { hit: shield.hit, up })
      const before = past.shields.get(entity)
      if (fresh || !before) continue
      const { x, y } = centerOf(entity)
      if (shield.hit !== before.hit && up) play('shieldHit', x, y)
      if (!up && before.up) play('shieldDown', x, y)
      if (up && !before.up) play('shieldUp', x, y)
    }

    for (const [entity, gate] of world.query(Gate)) {
      current.gates.set(entity, gate.open)
      const before = past.gates.get(entity)
      if (!fresh && before !== undefined && before !== gate.open) {
        const { x, y } = centerOf(entity)
        play('gate', x, y)
      }
    }
  }

  function construction(clock: number, fresh: boolean) {
    const { sim, player } = scene
    const { world } = sim
    // Стройки: достроено — площадка ушла, здание осталось; разобрано — ушло всё, и где оно стояло, помнится заранее.
    for (const [entity, site] of world.query(Site)) {
      if (world.has(entity, Ghost)) continue
      const before = past.sites.get(entity)
      const moved = !!before && Math.abs(before.progress - site.progress) > 1e-9
      current.sites.set(entity, { demolish: site.demolish, progress: site.progress, until: moved ? clock + WORK_HOLD : (before?.until ?? 0), at: world.has(entity, Position) ? centerOf(entity) : null })
    }
    if (!fresh) {
      for (const [entity, before] of past.sites) {
        if (current.sites.has(entity) || !before.at || world.has(entity, Ghost)) continue
        if (before.demolish && !world.has(entity, Building)) play('collapse', before.at.x, before.at.y)
        else if (!before.demolish && world.has(entity, Building)) play('built', before.at.x, before.at.y)
      }
    }

    // MCV разворачивается или сворачивается; кончил — новое на месте старого, и встаёт с лязгом.
    for (const [entity] of world.query(Converting, Position)) {
      const at = centerOf(entity)
      current.packing.set(entity, at)
      if (!fresh && !past.packing.has(entity)) play('deploy', at.x, at.y)
    }
    if (!fresh) for (const [entity, at] of past.packing) if (!world.has(entity, Position)) play('built', at.x, at.y)
    // Сворачивание кончается тем, что здание пропадает, а машина появляется: смотреть надо на прошлый кадр.
    const unpacked = past.packing.size > 0

    // Новая своя машина у своего завода — выехала из него.
    for (const [entity, unit, position] of world.query(Unit, Position)) {
      current.units.add(entity)
      // Свёрнутое главное здание — тоже новая машина, но не из завода.
      if (fresh || past.units.has(entity) || !own(entity) || (unit.type === 'mcv' && unpacked)) continue
      let best: { x: number; y: number } | null = null
      let bestDistance = 5
      for (const [factory, , , , owner] of world.query(Producer, Building, Position, Owner)) {
        if (owner.player !== player) continue
        const center = centerOf(factory)
        const distance = Math.hypot(center.x - position.x, center.y - position.y)
        if (distance < bestDistance) {
          bestDistance = distance
          best = center
        }
      }
      if (best) {
        play('rollout', best.x, best.y)
        notice('unitReady')
      }
    }
  }

  function deliveries(fresh: boolean) {
    const { sim, player } = scene
    const { world } = sim
    // Груз: упал — удар ящиков; подобрали — тише.
    for (const [entity, , position] of world.query(Drop, Position)) {
      current.crates.set(entity, { x: position.x, y: position.y })
      if (!fresh && !past.crates.has(entity)) play('crates', position.x, position.y)
    }
    if (!fresh) for (const [entity, at] of past.crates) if (!current.crates.has(entity)) play('crates', at.x, at.y, HEARING, QUIET)

    // Покрытие: легло — шлепок; сняли — тише. Укладка и разбор — работа строителей, сущность на тайле: кончилась
    // укладка — тайл покрыт, кончился разбор — пуст. Работу, которую отменили, не слышно.
    for (const [entity, pave, position] of world.query(Pave, Position)) {
      ;(pave.remove ? current.removing : current.laying).set(entity, { x: position.x + 0.5, y: position.y + 0.5 })
    }
    if (!fresh) {
      const paved = (at: { x: number; y: number }) => sim.paving.laid(Math.floor(at.x), Math.floor(at.y)) !== NO_PAVE
      for (const [entity, at] of past.laying) if (!current.laying.has(entity) && paved(at)) play('paved', at.x, at.y)
      for (const [entity, at] of past.removing) if (!current.removing.has(entity) && !paved(at)) play('paved', at.x, at.y, HEARING, QUIET)
    }

    // Рейс может начинаться между кадрами. Озвучиваем лишь текущую фазу, один раз.
    function shuttle(entity: Entity, at: Point, order: ShuttleOrder) {
      if (world.has(entity, Ghost) || world.has(entity, Site)) return
      const pose = shuttlePose(entity, at, order, sim.time)
      if (!pose) return
      const { cue } = pose
      current.shuttles.set(entity, cue)
      if (fresh || past.shuttles.get(entity) === cue) return
      if (cue === 'warpIn' || cue === 'warpOut') play(cue, pose.gateX, pose.gateY)
      else play(cue, pose.x, pose.y)
    }

    for (const [entity, trade, at] of world.query(Trade, Position)) {
      current.trades.set(entity, { buy: trade.buy, flying: trade.total > 0 })
      shuttle(entity, at, trade)
    }
    if (!fresh) {
      for (const [entity, before] of past.trades) {
        if (current.trades.get(entity)?.flying || !before.flying || !world.has(entity, Building) || world.has(entity, Ghost)) continue
        notice(before.buy ? 'delivered' : 'coins')
      }
    }

    for (const [entity, transfer, at] of world.query(Transfer, Position)) {
      current.transfers.set(entity, { x: transfer.x, y: transfer.y, to: transfer.to })
      shuttle(entity, at, transfer)
    }
    if (!fresh) {
      for (const [entity, before] of past.transfers) {
        if (current.transfers.has(entity) || !world.has(entity, Building) || world.has(entity, Ghost)) continue
        play('shipLand', before.x + 0.5, before.y + 0.5)
        if (before.to === player) notice('gift')
      }
    }

    // Чужое стало своим: подарили юниты или здания.
    let given = false
    for (const [entity, owner] of world.query(Owner)) {
      current.owners.set(entity, owner.player)
      const before = past.owners.get(entity)
      if (before !== undefined && before !== owner.player && owner.player === player) given = true
    }
    if (!fresh && given) notice('gift')
  }

  function buildings(fresh: boolean, states: ReadonlyMap<Entity, PowerState>) {
    const { world } = scene.sim
    // Капитуляция: база гибнет волной.
    let doom = 0
    let doomAt: { x: number; y: number } | null = null
    let ownDoom = false
    for (const [entity, fate, position] of world.query(Doomed, Position)) {
      // Юнит, который игрок уничтожил сам, — не капитуляция: слышен только его взрыв.
      if (fate.scuttled) continue
      doom++
      doomAt ??= position
      if (own(entity)) ownDoom = true
    }
    if (!fresh && doom && !doomed) {
      if (ownDoom) notice('surrender', NOTICE_VOLUME * 1.5)
      else if (doomAt) play('surrender', doomAt.x, doomAt.y, HEARING * 3)
    }
    doomed = doom

    // Месторождение выработано.
    for (const [entity, deposit, position] of world.query(Deposit, Position)) {
      current.spent.set(entity, deposit.spent)
      if (!fresh && deposit.spent && past.spent.get(entity) === false) play('depleted', position.x, position.y)
    }

    // Рубильник: здание выключили или включили.
    for (const [entity] of world.query(Building, Position)) {
      if (world.has(entity, Ghost)) continue
      const off = world.has(entity, Off)
      current.switched.set(entity, off)
      const before = past.switched.get(entity)
      if (fresh || before === undefined || before === off) continue
      const { x, y } = centerOf(entity)
      play(off ? 'powerOff' : 'powerOn', x, y)
    }

    // Свой грузовик загрузился доверху или опустел.
    for (const [entity, hauler, position] of world.query(Hauler, Position)) {
      current.loads.set(entity, hauler.full)
      const before = past.loads.get(entity)
      if (!fresh && before !== undefined && before !== hauler.full) play('cargo', position.x, position.y)
    }

    // Станция сгорела от перегруза: пропала без взрыва, с прочностью на нуле.
    for (const [entity, state] of states) {
      const health = world.get(entity, Health)
      if (state === 'overload' && health && world.has(entity, Position) && !world.has(entity, Ghost)) current.burning.set(entity, { ...centerOf(entity), health: health.value / health.max })
    }
    if (!fresh) for (const [entity, before] of past.burning) if (!world.has(entity, Position) && before.health < 0.05) play('collapse', before.x, before.y)
  }

  function playerNotices(fresh: boolean) {
    const { sim, player } = scene
    const { world, time } = sim
    // Своя защита новичка кончилась.
    const shelter = protectionLeft(sim, player) > 0
    if (!fresh && sheltered && !shelter) notice('protectionOver')
    sheltered = shelter

    // Поражение.
    const defeated = time.tick > 0 && isDefeated(sim, player)
    if (!fresh && defeated && !lost) notice('defeat', NOTICE_VOLUME * 1.5)
    lost = defeated

    // Чат: новое сообщение от других — звонок, от сервера — ниже.
    const chat = scene.session?.chat
    if (chat && chat !== chatSeen) {
      if (!fresh && chatSeen) {
        const last = chatSeen.at(-1)
        const start = last ? chat.lastIndexOf(last) + 1 : 0
        let system = false
        for (let i = start; i < chat.length; i++) {
          if (chat[i].system) system = true
          else if (chat[i].player !== player) {
            notice('chat')
            system = false
            break
          }
        }
        if (system) notice('chatSystem')
      }
      chatSeen = chat
    }

    for (const [entity, scan] of world.query(Scan)) {
      current.scans.set(entity, scan.tick)
      const before = past.scans.get(entity)
      if (!fresh && before !== undefined && before !== scan.tick && world.has(entity, Position)) {
        const { x, y } = centerOf(entity)
        play('radar', x, y)
      }
    }

    // Своё здание стало на уровень выше.
    for (const [entity, building, owner] of world.query(Building, Owner)) {
      if (owner.player !== player) continue
      current.levels.set(entity, building.level)
      const before = past.levels.get(entity)
      if (!fresh && before !== undefined && building.level > before) notice('upgraded')
    }

    for (const [, data] of world.query(Player)) {
      if (data.id !== player) continue
      if (!fresh && research >= 0 && data.research.length > research) notice('researched')
      if (!fresh && rewards >= 0 && data.rewards.length > rewards) notice('reward')
      research = data.research.length
      rewards = data.rewards.length
    }
  }

  return (clock: number, fresh: boolean, states: ReadonlyMap<Entity, PowerState>) => {
    const reuse = past
    past = current
    current = reuse
    for (const entries of Object.values(current)) entries.clear()
    defenses(fresh)
    construction(clock, fresh)
    deliveries(fresh)
    buildings(fresh, states)
    playerNotices(fresh)
    return current.sites
  }
}
