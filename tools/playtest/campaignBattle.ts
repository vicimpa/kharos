import { BUILDINGS } from '@kharos/sim/base'
import { isEmpty } from '@kharos/sim/combat'
import { Building, Ghost, Owner, Path, Position, Producer, Site } from '@kharos/sim/components'
import { creditsOf } from '@kharos/sim/economy'
import { type UnitType, flies, isFighter, servicing, unitSpec } from '@kharos/sim/units'
import type { CampaignBase } from './campaignBase'

type Quota = Partial<Record<UnitType, number>>
type Wing = 'siege' | 'air' | 'screen' | 'line' | 'scout'

const profiles: Quota[] = [
  { infantry: 12, rocketeer: 16, flamer: 6, buggy: 8, lancer: 8, tank: 12, artillery: 6, flak: 6, supplier: 3, drone: 6, gunship: 4, bomber: 4 },
  { infantry: 12, rocketeer: 14, flamer: 8, buggy: 8, lancer: 10, tank: 5, artillery: 4, flak: 5, supplier: 3, drone: 8, gunship: 9, bomber: 8 },
  { infantry: 14, rocketeer: 16, flamer: 8, buggy: 9, lancer: 5, tank: 12, artillery: 6, flak: 7, supplier: 3, drone: 6, gunship: 3, bomber: 3 },
  { infantry: 13, rocketeer: 17, flamer: 10, buggy: 8, lancer: 7, tank: 8, artillery: 4, flak: 7, supplier: 3, drone: 7, gunship: 6, bomber: 5 },
]

export const fightersOf = (base: CampaignBase) => base.units().filter(unit => isFighter(unit.type))

/** Формирование и пополнение отличаются только числом резервов, которые надо оставить в очереди. */
export async function muster(base: CampaignBase, reinforcement = false) {
  const { world } = base.view
  const target = profiles[base.player - 1]
  const onField: Quota = {}
  for (const { type } of fightersOf(base)) onField[type] = (onField[type] ?? 0) + 1
  const active = (['barracks', 'factory', 'airfield'] as const).flatMap(type =>
    base.ready(type).map(id => ({ id, types: BUILDINGS[type].produces, queue: world.get(id, Producer)!.queue })))
  const requested: Quota = { ...onField }
  for (const { queue } of active) for (const type of queue) requested[type] = (requested[type] ?? 0) + 1
  let credits = creditsOf(base.view, base.player)
  for (const producer of active) {
    if (producer.queue.length >= (reinforcement ? 2 : 4)) continue
    const options = [...producer.types].filter(type => (requested[type] ?? 0) < (target[type] ?? 0) && unitSpec(type).cost < credits)
    options.sort((a, b) => ((requested[a] ?? 0) + 1) / target[a]! - ((requested[b] ?? 0) + 1) / target[b]!)
    const type = options[0]
    if (!type || !await base.produce(producer.id, type)) continue
    requested[type] = (requested[type] ?? 0) + 1
    credits -= unitSpec(type).cost
  }
  const heavy = (onField.tank ?? 0) + (onField.lancer ?? 0)
  const air = (onField.bomber ?? 0) + (onField.gunship ?? 0) + (onField.drone ?? 0)
  return fightersOf(base).length >= 72 && heavy >= 9 && air >= 10 && (onField.artillery ?? 0) >= 3 &&
    (onField.supplier ?? 0) >= 2 && (onField.flak ?? 0) >= 4
}

export async function setRally(base: CampaignBase) {
  const { x, y, front } = base.site
  for (const [type, dx, dy] of [['barracks', -8, 13], ['factory', 8, 13], ['airfield', 0, 15]] as const) {
    for (const building of base.ready(type)) await base.send({ type: 'rally', building, x: x + dx, y: y + dy * front })
  }
}

function wingOf(type: UnitType): Exclude<Wing, 'scout'> {
  if (flies(type)) return 'air'
  if (type === 'artillery') return 'siege'
  if (type === 'flak' || type === 'supplier') return 'screen'
  return 'line'
}

type Point = { x: number; y: number }
function distance(a: Point, b: Point) {
  return Math.hypot(a.x - b.x, a.y - b.y)
}

export function battleOrders() {
  const assigned = new Map<string, { goal: string; units: Set<number> }>()
  const approached = new Map<string, string>()
  const search = new Map<string, { enemy: number; index: number }>()
  const sectors = [[-16, 0], [0, -16], [16, 0], [0, 16], [-13, -13], [13, -13], [13, 13], [-13, 13]]
  async function push(base: CampaignBase, enemy: CampaignBase, waypoint: Point, wings: readonly Wing[] = ['line', 'siege', 'air', 'screen']) {
    const { world } = base.view
    const army = fightersOf(base).filter(unit => !isEmpty(base.view, unit.id) && !servicing(base.view, unit.id))
    const buildings = []
    for (const [id, building, owner, at] of world.query(Building, Owner, Position)) {
      if (owner.player !== enemy.player || world.has(id, Ghost) || world.has(id, Site)) continue
      const { width, height } = BUILDINGS[building.type]
      buildings.push({ id, type: building.type, x: at.x + width / 2, y: at.y + height / 2 })
    }
    for (const wing of wings) {
      const group = wing === 'scout'
        ? army.filter(unit => unit.type === 'buggy').slice(0, 4)
        : army.filter(unit => wingOf(unit.type) === wing)
      if (!group.length) continue
      const center = group.reduce((s, p) => ({ x: s.x + p.x / group.length, y: s.y + p.y / group.length }), { x: 0, y: 0 })
      const reach = wing === 'air' ? 21 : wing === 'siege' ? 24 : 15
      const viable = wing === 'screen' || wing === 'scout' ? [] : buildings.filter(at => distance(at, center) <= reach)
      const importance = (type: keyof typeof BUILDINGS) => {
        if (wing === 'air' && type === 'rocketTurret') return 9
        if (wing === 'siege' && (type === 'cannonTurret' || type === 'wall' || type === 'gate')) return 7
        // Разведанные заправки можно оставить без снабжения. Чужих запасов соперник не видит.
        if (type === 'fuelPad' || type === 'charger') return 4
        if (type === 'generator' || type === 'shieldGenerator' || type === 'supplyDepot') return 5
        return 0
      }
      viable.sort((a, b) => (distance(a, center) - importance(a.type)) - (distance(b, center) - importance(b.type)))
      const target = viable[0]
      const key = `${base.player}:${wing}`
      const direction = `${enemy.player}:${waypoint.x}:${waypoint.y}`
      if (target || distance(center, waypoint) <= 10) approached.set(key, direction)
      const reached = approached.get(key) === direction
      let goal = !reached ? waypoint : wing === 'screen' ? { x: enemy.site.x, y: enemy.site.y + 10 * enemy.site.front } : enemy.site
      if (reached && !target && (wing === 'air' || wing === 'line' || wing === 'scout')) {
        let sweep = search.get(key)
        if (sweep?.enemy !== enemy.player && distance(center, enemy.site) < 9) {
          sweep = { enemy: enemy.player, index: 0 }
          search.set(key, sweep)
        }
        if (sweep?.enemy === enemy.player) {
          let [dx, dy] = sectors[sweep.index]
          goal = { x: enemy.site.x + dx, y: enemy.site.y + dy }
          if (distance(center, goal) < 7) {
            sweep.index = (sweep.index + 1) % sectors.length
            ;[dx, dy] = sectors[sweep.index]
            goal = { x: enemy.site.x + dx, y: enemy.site.y + dy }
          }
        }
      }
      const task = target ? `attack ${target.id}` : `move ${goal.x} ${goal.y}`
      const previous = assigned.get(key)
      const newUnits = previous?.goal === task ? group.filter(unit => !previous.units.has(unit.id)) : group
      const selected = !target && !newUnits.length && distance(center, goal) > 6 && !group.some(unit => world.has(unit.id, Path)) ? group : newUnits
      if (!selected.length) continue
      await base.send(target ? { type: 'order', units: selected.map(unit => unit.id), x: target.x, y: target.y }
        : { type: 'move', units: selected.map(unit => unit.id), x: goal.x, y: goal.y })
      const units = previous?.goal === task ? previous.units : new Set<number>()
      for (const unit of selected) units.add(unit.id)
      assigned.set(key, { goal: task, units })
    }
  }
  return { push }
}
