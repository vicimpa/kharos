import type { Entity } from '@kharos/engine/ecs'
import type { Sim } from '@kharos/sim'
import { ammoOf, isEmpty } from '@kharos/sim/combat'
import { Armed, Building, Flight, Hauler, Health, Inventory, Owner, Path, Position, Tactics, Unit } from '@kharos/sim/components'
import { isDefeated } from '@kharos/sim/players'
import type { network } from './network'

export function battleStats(sim: Sim, match: ReturnType<typeof network>, names: readonly string[], onDefeat: (player: string) => void,
  observeTick?: (ms: number, tick: number) => void) {
  const { world, time } = sim
  const losses = names.map((): Record<string, number> => ({}))
  const production = names.map((): Record<string, number> => ({}))
  const registered = new Map<Entity, { player: number; type: string }>()
  const movement = new Map<Entity, { x: number; y: number; goalX: number; goalY: number; since: number }>()
  const collectors = new Set<Entity>()
  const loaded = new Set<Entity>()
  const stalls = new Map<Entity, {
    player: number; type: string; x: number; y: number; goalX: number; goalY: number
    seconds: number; wait: number; tries: number; direct: boolean; stuck: boolean
    interaction: boolean; salvage: boolean; phase?: string; atGoal: boolean; since: number
  }>()
  const resupply = new Set<Entity>()
  const magazines = new Map<Entity, number>()
  const rearmed = new Set<Entity>()
  const returning = new Set<Entity>()
  const serviced = new Set<Entity>()
  const field = new Set<Entity>()
  const waiting = new Set<Entity>()
  const defeats: Record<string, number> = {}
  const timing: number[] = []
  let deaths = 0
  let lastAction = 0
  let quietTicks = 0
  let peakEntities = 0
  let peakState = 0
  let maxWait = 0
  let maxDeferred = 0
  let peakStuck = 0
  let peakEmpty = 0
  let largestBatchMs = 0
  let sampled = false

  function sample() {
    let stuck = 0
    let empty = 0
    for (const [id, body, owner, at] of world.query(Unit, Owner, Position)) {
      if (!registered.has(id)) {
        const built = production[owner.player - 1]
        if (sampled) built[body.type] = (built[body.type] ?? 0) + 1
        registered.set(id, { player: owner.player, type: body.type })
      }
      if (isEmpty(sim, id)) empty++
      if (world.get(id, Tactics)?.resupply) resupply.add(id)
      const ammo = ammoOf(sim, id)
      if (ammo > (magazines.get(id) ?? ammo) + 1e-6) rearmed.add(id)
      magazines.set(id, ammo)
      const flight = world.get(id, Flight)
      const phase = flight?.phase
      if (phase === 'returning') returning.add(id)
      if (flight?.phase === 'servicing') {
        serviced.add(id)
        if (world.get(flight.station as Entity, Unit)?.type === 'airTender') field.add(id)
      }
      if (phase === 'waiting') waiting.add(id)
      const hauler = world.get(id, Hauler)
      if (hauler?.salvage) {
        collectors.add(id)
        if ((world.get(id, Inventory)?.items.metal ?? 0) > 0) loaded.add(id)
      }
      const path = world.get(id, Path)
      if (!path) {
        movement.delete(id)
        continue
      }
      if (path.stuck) stuck++
      const previous = movement.get(id)
      if (!previous || path.goalX !== previous.goalX || path.goalY !== previous.goalY ||
        Math.hypot(at.x - previous.x, at.y - previous.y) > 0.3) {
        movement.set(id, { x: at.x, y: at.y, goalX: path.goalX, goalY: path.goalY, since: time.tick })
        continue
      }
      const seconds = (time.tick - previous.since) * time.step
      if (seconds >= 5 && seconds > (stalls.get(id)?.seconds ?? 0)) {
        stalls.set(id, { player: owner.player, type: body.type, x: at.x, y: at.y, goalX: path.goalX, goalY: path.goalY,
          seconds, wait: path.wait, tries: path.tries, direct: path.direct, stuck: path.stuck,
          interaction: !!path.interaction, salvage: !!hauler?.salvage, phase, since: previous.since * time.step,
          atGoal: Math.floor(at.x) === path.goalX && Math.floor(at.y) === path.goalY })
      }
    }
    for (const [id, b, owner] of world.query(Building, Owner)) registered.set(id, { player: owner.player, type: b.type })
    for (const [id, { player, type }] of registered) {
      if (world.alive(id)) continue
      registered.delete(id)
      movement.delete(id)
      magazines.delete(id)
      // Превращение стартового MCV в штаб происходит перед боем.
      if (type === 'mcv' && time.tick <= 10 / time.step) continue
      const lost = losses[player - 1]
      lost[type] = (lost[type] ?? 0) + 1
      deaths++
      lastAction = time.tick
    }
    for (const [id, health] of world.query(Health)) {
      if (registered.has(id) && health.hit > lastAction) lastAction = health.hit
    }
    let fighting = false
    for (const [, armed] of world.query(Armed)) {
      if (armed.target >= 0) {
        fighting = true
        break
      }
    }
    if (fighting) quietTicks = Math.max(quietTicks, time.tick - lastAction)
    else lastAction = time.tick
    peakStuck = Math.max(peakStuck, stuck)
    peakEmpty = Math.max(peakEmpty, empty)
    for (const [i, name] of names.entries()) {
      if (defeats[name] !== undefined || !isDefeated(sim, i + 1)) continue
      defeats[name] = Math.round(time.tick * time.step)
      onDefeat(name)
    }
    sampled = true
  }

  return {
    defeats, losses, production, sample,
    get deaths() { return deaths },
    get rearmed() { return rearmed.size },
    async advance(seconds: number) {
      const ticks = Math.round(seconds / time.step)
      for (let done = 0; done < ticks; done += 10) {
        const start = performance.now()
        await match.advance(Math.min(10, ticks - done), ms => {
          observeTick?.(ms, time.tick)
          timing.push(ms)
          peakEntities = Math.max(peakEntities, world.size)
          peakState = Math.max(peakState, match.host.stateSize)
          const { waited, deferred } = match.host.sending
          maxWait = Math.max(maxWait, waited)
          maxDeferred = Math.max(maxDeferred, deferred)
        })
        largestBatchMs = Math.max(largestBatchMs, performance.now() - start)
        sample()
      }
    },
    summary() {
      const ms = timing.sort((a, b) => a - b)
      const quantile = (q: number) => Number(ms[Math.floor((ms.length - 1) * q)].toFixed(3))
      return {
        stalls: [...stalls], peakStuck, peakEmpty, rearmedUnits: rearmed.size, resupplyingUnits: resupply.size,
        salvage: { trucks: collectors.size, withMetal: loaded.size },
        aircraft: { returning: returning.size, servicing: serviced.size, field: field.size, waiting: waiting.size },
        longestFightWithoutDamageSeconds: quietTicks * time.step,
        server: {
          ticks: ms.length, p50ms: quantile(0.5), p95ms: quantile(0.95), p99ms: quantile(0.99), maxms: quantile(1),
          overBudget: ms.filter(value => value > time.step * 1000).length,
          peakEntities, peakState, maxWait, maxDeferred, largestBatchMs: Number(largestBatchMs.toFixed(2)),
        },
      }
    },
  }
}
