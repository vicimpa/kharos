import { clockOf, exactOf, round, stacksOf } from './format'
import { buildingsHud, gridState } from './buildings'
import { techOf } from './research'
import { type GameView, isOwn } from '@kharos/sim'
import { BUILDABLE, BUILDINGS, CORE, buildingSpec, freeCredits, isPipe, isUnlocked } from '@kharos/sim/base'
import { Building, Drop, Owner, Player, Position, Site } from '@kharos/sim/components'
import {
  type Economy, PAVE_RESEARCH, RELIEF_BELOW, creditsOf, economyOf, gridOf, gridsOf, hasResearch, idlePowerOf,
  networkOf, overloadOf, powerOf, rewardsOf, stockOf, stockOfZone, zoneEconomies,
} from '@kharos/sim/economy'
import { salvagePlan } from '@kharos/sim/logistics'
import { allyHeadIn, giftable, isDefeated, protectionLeft } from '@kharos/sim/players'
import { DEPOSIT_SIZE, DIG_RESEARCH, depositNear, seesDeposit } from '@kharos/sim/terrain'
import { knownReserve } from '@kharos/sim/vision'
import { textOf } from '@kharos/i18n'
import { currentStep, stepTarget, stepsDone } from '../firstSteps'
import { paveStrokeOf, placementOf } from '../input/placing'
import type { Scene } from '../scene'
import type { HudState, ModeState } from './state'
import { hasFinishButton } from '../input/freight'
import { freightHud } from './freight'
import { selectionHud, truckMenuOf } from './selection'
import { productionOf } from './production'
import { groupsOf } from '../input/groups'

export { GROUP_DIGITS } from '../input/groups'

export type { GridState } from './buildings'
export type { TechState, TopicView } from './research'
export type { Stack } from './format'
export type { HudState, ModeState, TruckJob } from './state'

function hoverOf(scene: Scene): HudState['hover'] {
  const { camera, sim } = scene
  const tile = camera.pointerTile
  if (!tile || !camera.pointer) return null
  // Месторождение занимает DEPOSIT_SIZE × DEPOSIT_SIZE тайлов: подходит то, что накрывает тайл под указателем.
  const spot = depositNear(sim, tile.x + 0.5, tile.y + 0.5, DEPOSIT_SIZE)
  const covers = spot && tile.x >= spot.x && tile.x < spot.x + DEPOSIT_SIZE && tile.y >= spot.y && tile.y < spot.y + DEPOSIT_SIZE
  if (!spot || !covers) return null
  // В тумане — остаток, каким его видели в последний раз: чужую добычу сквозь туман не видно.
  const left = knownReserve(sim, scene.player, spot)
  return { kind: spot.kind, left: left === null ? null : Math.floor(left), visible: seesDeposit(sim, scene.player, spot), x: camera.pointer.x, y: camera.pointer.y }
}

/** У своего склада, станции или главного здания видны энергия и запас его зоны. */
function zoneHoverOf(scene: Scene, economies: readonly Economy[]): HudState['zoneHover'] {
  const { camera, sim, player } = scene
  const tile = camera.pointerTile
  if (!tile || !camera.pointer) return
  const entity = sim.occupancy.at(tile.x, tile.y)
  if (entity === undefined || !isOwn(sim, player, entity) || sim.world.has(entity, Site)) return
  const type = sim.world.get(entity, Building)?.type
  if (!type) return
  const spec = buildingSpec(type)
  if (!spec.stores && !(spec.power && spec.power > 0) && type !== CORE) return
  const zone = gridOf(sim, entity)
  if (!zone) return
  const economy = economies[gridsOf(sim, player).indexOf(zone)]
  if (!economy) return
  const { items, capacity } = stockOfZone(sim, zone)
  return { type, grid: gridState(economy), stock: stacksOf(items), capacity, ...camera.pointer }
}

/** Своя труба или колодец под указателем мыши, см. HudState.pipeHover. */
function pipeHoverOf(scene: Scene): HudState['pipeHover'] {
  const { camera, sim } = scene
  const tile = camera.pointerTile
  if (!tile || !camera.pointer) return null
  const entity = sim.occupancy.at(tile.x, tile.y)
  if (entity === undefined || sim.world.get(entity, Owner)?.player !== scene.player) return null
  const type = sim.world.get(entity, Building)?.type
  if (type === undefined || !isPipe(type)) return null
  const network = networkOf(sim, entity)
  if (!network) return null
  const buildings = network.buildings.filter((member) => !isPipe(sim.world.get(member, Building)!.type)).length
  const { items, capacity } = stockOfZone(sim, network)
  return { buildings, stock: stacksOf(items), capacity, x: camera.pointer.x, y: camera.pointer.y }
}

/** Остаток защиты новичка для интерфейса: вверх до десятка секунд, чтобы он не перерисовывался каждый тик. */
function protectionOf({ sim, player }: Scene) {
  const seconds = Math.ceil((protectionLeft(sim, player) * sim.time.step) / 10) * 10
  return seconds > 0 ? clockOf(seconds) : ''
}

/** Собирает состояние интерфейса из симуляции и выделения. */
export function readHud(scene: Scene): HudState {
  const { sim, player, selection } = scene
  const credits = creditsOf(sim, player)
  const steps = scene.session?.editor ? null : stepsDone(sim, player)
  const step = steps && currentStep(steps)
  const zones = zoneEconomies(sim, player)
  const selected = selectionHud(scene)
  const freight = freightHud(scene)
  const powerAlert = zones.find((zone) => zone.produced < zone.demand || overloadOf(zone) > 0)
  const stock = stockOf(sim, player)
  const buildings = buildingsHud({
    sim, player, selection, zones, stock: stock.items, aimedSilo: scene.targeting?.type === 'aim' ? scene.targeting.silo : undefined,
  })
  const bases = scene.session?.players.length ? coreBasesOf(sim) : undefined
  const gift = giftable(sim, player, [...selection])
  const paving = pavingOf(scene)
  return {
    ...buildings,
    ...selected.hud,
    credits,
    hover: hoverOf(scene),
    zoneHover: zoneHoverOf(scene, zones),
    powerAlert: powerAlert && gridState(powerAlert),
    pipeHover: pipeHoverOf(scene),
    rewards: [...rewardsOf(sim, player)],
    generation: scene.session?.generation ?? 0,
    loaded: sim.time.tick > 0,
    defeated: sim.time.tick > 0 && isDefeated(sim, player),
    // Минуты — десятками: интерфейс перерисовывается, только когда состояние изменилось.
    clock: `${String(Math.floor(scene.weather.hour)).padStart(2, '0')}:${Math.floor((scene.weather.hour % 1) * 6)}0`,
    storm: scene.weather.precipitation > 0.05,
    alerts: scene.alerts?.current() ?? [],
    chat: scene.session?.chat.map(({ player, name, text, at, system, whisper }) => ({ name, own: player === scene.player, text: textOf(text), at, system: !!system, whisper })) ?? null,
    commands: scene.session?.commands ?? [],
    admin: scene.session?.admin ?? false,
    editor: scene.session?.editor ?? false,
    picking: hasFinishButton(scene.targeting),
    freight,
    truckMenu: freight.plane?.flight ? null : truckMenuOf(scene, freight.plane),
    mode: modeOf(scene, paving),
    steps,
    stepTarget: (step && stepTarget(sim, player, step.key)) ?? null,
    players: scene.session?.players.map(({ player, name, online, safe }) => ({
      player, name, online, own: player === scene.player, safe: !!safe,
      relation: relationWith(sim, scene.player, player),
      credits: creditsOf(sim, player),
      base: bases?.get(player) ?? null,
      head: allyHeadIn(sim.world, player),
    })) ?? [],
    protection: protectionOf(scene),
    income: round(zones.reduce((sum, zone) => sum + zone.income, 0)),
    relief: buildings.building === CORE && buildings.buildings === 1 && buildings.site === null && credits < RELIEF_BELOW && selected.allOwned,
    groups: groupsOf(scene),
    gift: gift.length ? gift : null,
    stock: stock.capacity ? { items: stacksOf(stock.items), capacity: stock.capacity } : null,
    tech: techOf(sim, player),
    construction: selected.hasBuilder ? constructionOf(scene, zones, paving) : null,
    ...productionOf(scene, selected.producers, credits),
  }
}

function constructionOf(scene: Scene, zones: readonly Economy[], paving: ReturnType<typeof pavingOf>): HudState['construction'] {
  const { sim, player } = scene
  const free = freeCredits(sim, player)
  // До выбора места показываем энергию для первой зоны строительства.
  const economy = zones[0] ?? economyOf(sim, player)
  return {
    placing: scene.targeting?.type === 'place' ? scene.targeting.building : null,
    paving,
    tools: ([['foundation', PAVE_RESEARCH.foundation], ['road', PAVE_RESEARCH.road], ['bridge', PAVE_RESEARCH.bridge], ['peak', DIG_RESEARCH], ['cliff', DIG_RESEARCH], ['pipe', BUILDINGS.pipe.research], ['well', BUILDINGS.well.research]] as const)
      .filter(([, topic]) => hasResearch(sim, player, topic))
      .map(([tool]) => tool),
    options: BUILDABLE.filter((type) => isUnlocked(sim, player, type)).map((type) => ({
      building: type,
      cost: BUILDINGS[type].cost,
      affordable: free >= BUILDINGS[type].cost,
      power: powerOf(type, economy),
      idle: idlePowerOf(type, economy),
      materials: exactOf(buildingSpec(type).materials ?? {}),
    })),
  }
}

/** Подсказка к незавершённому приказу. */
function modeOf(scene: Scene, paving: NonNullable<HudState['construction']>['paving']): ModeState {
  const { targeting } = scene
  if (!targeting) return null
  switch (targeting.type) {
    case 'freight': {
      const { pick } = targeting
      const tile = scene.camera.pointerTile
      if (pick.kind === 'salvage' && tile) {
        const { sim, player } = scene
        const { piles } = salvagePlan(sim, player, pick.units, Math.floor(tile.x), Math.floor(tile.y))
        let first = Infinity
        for (const id of piles) {
          const until = sim.world.get(id, Drop)!.expires
          if (until) first = Math.min(first, until)
        }
        const decay = Number.isFinite(first) ? Math.max(0, Math.ceil((first - sim.time.tick) * sim.time.step)) : undefined
        return { kind: 'freight', action: pick.kind, piles: piles.length, decay }
      }
      return { kind: 'freight', action: pick.kind, count: 'picked' in pick ? pick.picked.length : undefined, cargo: 'cargo' in pick ? pick.cargo?.amount : undefined }
    }
    case 'carry':
      return targeting.pick === 'source' ? { kind: 'carrySource' } : { kind: 'carryTarget', resource: targeting.pick.resource, amount: targeting.pick.amount }
    case 'aim': return { kind: 'aiming' }
    case 'deploy': return { kind: 'deploying', allowed: placementOf(scene)?.allowed ?? false }
    case 'patrol': return { kind: 'patrolling' }
    case 'route': return { kind: 'routing', stops: targeting.buildings.length }
    case 'serve': return { kind: 'serving', count: targeting.buildings.length }
    case 'pave': return paving && { kind: 'paving', ...paving }
    case 'place': return { kind: 'placing', building: targeting.building, allowed: placementOf(scene)?.allowed ?? false }
  }
}

/** Укладка покрытия, которую игрок тянет мышью: инструмент, цена и сколько тайлов ляжет. */
function pavingOf(scene: Scene): NonNullable<HudState['construction']>['paving'] {
  if (scene.targeting?.type !== 'pave') return null
  const stroke = paveStrokeOf(scene)
  return { tool: scene.targeting.tool, cost: stroke?.cost ?? 0, tiles: stroke ? stroke.allowed.filter(Boolean).length : 0, short: stroke ? stroke.short.filter(Boolean).length : 0 }
}

/** Главные здания всех игроков: центр здания, туда ведёт клик по панели союзников. Все одним обходом зданий. */
function coreBasesOf(sim: GameView) {
  const bases = new Map<number, { x: number; y: number }>()
  const { width, height } = BUILDINGS[CORE]
  for (const [, position, building, owner] of sim.world.query(Position, Building, Owner)) {
    if (building.type === CORE && !bases.has(owner.player)) bases.set(owner.player, { x: position.x + width / 2, y: position.y + height / 2 })
  }
  return bases
}

/** Что между игроком other и нами — для списка игроков. */
function relationWith(sim: GameView, player: number, other: number) {
  for (const [, info] of sim.world.query(Player)) {
    if (info.id !== player) continue
    if (info.allies.includes(other)) return 'ally' as const
    if (info.asked.includes(other)) return 'allyAsked' as const
    if (info.offered.includes(other)) return 'allyOffered' as const
    return null
  }
  return null
}
