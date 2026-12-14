import type { Entity } from '@kharos/engine/ecs'
import type { GameView } from '@kharos/sim'
import { BUILDINGS, type BuildingType, canBuild, canPlace, isUnlocked } from '@kharos/sim/base'
import {
  Assembly, Building, Builds, Off, Owner, Player, Position, Producer, Research, Site, Trade, Unit,
} from '@kharos/sim/components'
import {
  type Resource, type Topic, canSell, creditsOf, economyOf, hasResearch, networkOf, saleStockOf, stockOf,
  stockOfZone,
} from '@kharos/sim/economy'
import type { PlayerCommand } from '@kharos/sim/orders'
import type { DepositSpot } from '@kharos/sim/terrain'
import { type UnitType, unitSpec } from '@kharos/sim/units'
import { spotNear } from '../balance/scenario'
import type { network } from './network'

export type Client = Awaited<ReturnType<ReturnType<typeof network>['join']>>
export interface BaseSite {
  x: number
  y: number
  front: number
  deposits: DepositSpot[]
}

export function unitsOf(view: GameView, player: number) {
  const units = []
  for (const [id, unit, owner, at] of view.world.query(Unit, Owner, Position)) {
    if (owner.player === player) units.push({ id, type: unit.type, x: at.x, y: at.y })
  }
  return units
}

export function campaignBase(client: Client, site: BaseSite) {
  const { player, replica: view, name } = client
  const { world } = view
  const sent: Record<string, number> = {}
  const sales = new Map<Entity, { resource: Resource; tick: number }>()
  const ready = (type: BuildingType) => {
    const ids: Entity[] = []
    for (const [id, building, owner] of world.query(Building, Owner)) {
      if (owner.player === player && building.type === type && !world.has(id, Site)) ids.push(id)
    }
    return ids
  }
  const sitesOf = (type: BuildingType) => {
    const ids: Entity[] = []
    for (const [id, pending, owner] of world.query(Site, Owner)) {
      if (pending.type === type && owner.player === player) ids.push(id)
    }
    return ids
  }
  const account = () => {
    for (const [, info] of world.query(Player)) if (info.id === player) return info
  }
  const units = () => unitsOf(view, player)
  const stock = () => stockOf(view, player).items
  const power = () => economyOf(view, player)
  const builders = () => units().filter(({ id, type }) => type === 'builder' && !world.has(id, Builds)).map(({ id }) => id)
  async function send(command: PlayerCommand) {
    await client.command(command)
    sent[command.type] = (sent[command.type] ?? 0) + 1
  }
  const at = (entity: Entity, x: number, y: number) => {
    const pos = world.get(entity, Position)
    return pos?.x === x && pos.y === y
  }
  async function build(type: BuildingType, count: number, near = site, exact = false) {
    const built = ready(type)
    if (exact ? built.some(id => at(id, near.x, near.y)) : built.length >= count) return true
    const pending = sitesOf(type)
    if (exact ? pending.some(id => at(id, near.x, near.y)) : built.length + pending.length >= count) return false
    const workers = builders()
    if (!workers.length || !isUnlocked(view, player, type) || creditsOf(view, player) < BUILDINGS[type].cost) return false
    const { width, height } = BUILDINGS[type]
    const suitable = (x: number, y: number) => (type === 'mine' || site.deposits.every(d =>
      x + width <= d.x || x >= d.x + 2 || y + height <= d.y || y >= d.y + 2)) &&
      canBuild(view, player, type, x, y) && (exact || canPlace(view, type, x, y, 1))
    const tile = exact ? (suitable(near.x, near.y) ? near : undefined) : spotNear(near.x, near.y, suitable, 25)
    if (tile) await send({ type: 'build', building: type, x: tile.x, y: tile.y, builders: [workers[0]] })
    return false
  }
  async function produce(producer: Entity, unit: UnitType) {
    const queue = world.get(producer, Producer)?.queue
    if (!queue || queue.length >= 5 || creditsOf(view, player) < unitSpec(unit).cost || !hasResearch(view, player, unitSpec(unit).research)) return false
    await send({ type: 'produce', producer, unit })
    return true
  }
  async function staff(unit: 'builder' | 'truck' | 'airTender', count: number) {
    const have = units().filter(entry => entry.type === unit).length
    if (have >= count) return true
    const core = ready(unit === 'airTender' ? 'factory' : 'command')[0]
    const pending = world.get(core, Producer)?.queue.filter(type => type === unit).length ?? 0
    if (have + pending < count) await produce(core, unit)
    return false
  }
  async function study(topic: Topic) {
    const p = account()
    if (p?.research.includes(topic)) return true
    if (!p?.plan.includes(topic)) await send({ type: 'research', topic })
    return false
  }
  async function work(type: BuildingType, active: boolean) {
    for (const building of ready(type)) {
      const on = world.get(building, Assembly)?.on ?? !world.has(building, Off)
      if (on !== active) await send({ type: 'work', building, on: active })
    }
  }
  async function trade() {
    for (const port of ready('spaceport')) {
      const last = sales.get(port)
      const deal = world.get(port, Trade)
      if (deal) {
        if (!deal.buy && !deal.total && last && (view.time.tick - last.tick) * view.time.step > 55) {
          await send({ type: 'closeSale', port })
        }
        continue
      }
      if (!canSell(view, player, port)) continue
      const free = saleStockOf(view, player)
      const zone = networkOf(view, port)
      const nearby = zone ? stockOfZone(view, zone).items : {}
      const offers = (['fuel', 'silicon', 'metal'] as const).map(resource => ({
        resource, amount: Math.min(65, Math.floor((free[resource] ?? 0) - 65)),
        priority: (nearby[resource] ?? 0) * 2 + (free[resource] ?? 0) - (resource === last?.resource ? 40 : 0),
      })).filter(offer => offer.amount >= 20).sort((a, b) => b.priority - a.priority)
      if (!offers.length) continue
      const { amount, resource } = offers[0]
      await send({ type: 'sell', port, resource, amount })
      sales.set(port, { resource, tick: view.time.tick })
      // Следующий порт заказывает после того, как этот заказ отразится в запасе.
      break
    }
  }
  function summary() {
    const p = account()
    return {
      player, name, credits: Math.floor(creditsOf(view, player)), stock: stock(), grid: power(), availableBuilders: builders().length,
      topics: p?.research, plan: p?.plan, progress: p?.progress,
      buildings: Object.fromEntries([...new Set(Object.keys(BUILDINGS) as BuildingType[])].map(type => [type, ready(type).length]).filter(([, count]) => count)),
      sites: Array.from(world.query(Site, Owner), ([id, s, o]) => ({ type: s.type, id, progress: s.progress, owner: o.player })).filter(s => s.owner === player),
      units: units().reduce<Partial<Record<UnitType, number>>>((counts, { type }) => {
        counts[type] = (counts[type] ?? 0) + 1
        return counts
      }, {}),
      queues: Array.from(world.query(Producer, Owner), ([id, p, owner]) => ({ id, owner: owner.player, ...p }))
        .filter(p => p.owner === player && p.queue.length),
      labs: ready('lab').map(id => world.get(id, Research)),
      trades: ready('spaceport').map(id => world.get(id, Trade)?.wanted),
    }
  }
  return { client, name, player, view, site, sent, ready, units, builders, stock, power, summary, send, build, staff, produce, study, work, trade }
}

export type CampaignBase = ReturnType<typeof campaignBase>
