import assert from 'node:assert/strict'
import type { Entity } from '@kharos/engine/ecs'
import { batchLand, DEFAULT_CONFIG, setTile, Terrain } from '@kharos/engine/terrain'
import { ridgeTile } from './ridge'
import { type GameView, createSim } from '@kharos/sim'
import { BUILDINGS, type BuildingType, placeBuilding } from '@kharos/sim/base'
import { ammoOf, isEmpty } from '@kharos/sim/combat'
import {
  Building, Ghost, Health, Inventory, Mark, Orders, Owner, Path, Position, Producer, Tactics, Unit,
} from '@kharos/sim/components'
import { type Amounts, addCredits, creditsOf } from '@kharos/sim/economy'
import type { PlayerCommand } from '@kharos/sim/orders'
import { allied, isDefeated } from '@kharos/sim/players'
import { type UnitType, flies, isFighter, spawnStartingUnits, spawnUnit, unitSpec } from '@kharos/sim/units'
import { battleStats } from './battleStats'
import { network, until } from './network'

const names = ['Atlas', 'Borey', 'Cygnus', 'Delta']
const sim = createSim({ generator: { ...DEFAULT_CONFIG, blank: true }, size: 128, rules: { protection: 0, techTree: false } })
const world = sim.world
const step = sim.time.step
const report = (event: string, data: object) => console.log(JSON.stringify({ event, seconds: Math.round(sim.time.tick * step), ...data }))

// Две полосы движения по сторонам массива и проход посередине позволяют менять направление атаки.
batchLand(sim.land, () => {
  for (let y = -64; y < 64; y++) for (let x = -64; x < 64; x++) {
    const ridge = y >= -3 && y < 3 && Math.abs(x) > 5 && Math.abs(x) < 23
    if (ridge) ridgeTile(sim.land, x, y)
    else setTile(sim.land, x, y, { terrain: Terrain.Rock, tier: 0, cliff: false, biome: 0 })
  }
})

const opening: UnitType[] = ['tank', 'tank', 'lancer', 'lancer', 'artillery', 'flak', 'gunship', 'bomber', 'supplier', 'rocketeer', 'rocketeer']

function prepare(player: number, x: number, y: number, front: number) {
  const [mcv] = spawnStartingUnits(sim, player, x, y)
  addCredits(sim, player, 8500)
  function building(type: BuildingType, dx: number, dy: number, items: Amounts = {}) {
    const { height } = BUILDINGS[type]
    const id = placeBuilding(world, type, x + dx, front > 0 ? y + dy : y - dy - height + 1, player)
    if (Object.keys(items).length) world.get(id, Inventory)!.items = items
    return id
  }
  building('generator', -5, -4)
  building('generator', 4, -4)
  const factory = building('factory', -9, -1, { metal: 65, silicon: 16, parts: 6, blocks: 8 })
  const airfield = building('airfield', 5, -1, { metal: 38, silicon: 8, kerosene: 28, parts: 4 })
  const barracks = building('barracks', -1, -6)
  building('supplyDepot', 3, 3, { ammo: 300 })
  building('ammoBunker', 6, 3, { ammo: 300 })
  building('rocketTurret', -5, 6, { ammo: 60 })
  opening.forEach((type, i) => {
    const id = spawnUnit(sim, type, player, x - 5 + i % 6 * 2, y + front * (9 + Math.floor(i / 6) * 2))
    if (type === 'supplier') world.get(id, Inventory)!.items.ammo = 180
  })
  return { player, x, y, front, mcv, factory, airfield, barracks }
}

const bases = [prepare(1, -33, -40, 1), prepare(2, 33, -40, 1), prepare(3, -33, 40, -1), prepare(4, 33, 40, -1)]
const tokens = names.map(name => `playtest-${name}`)
const match = network(sim, {
  players: Object.fromEntries(tokens.map((token, i) => [token, i + 1])),
  names: Object.fromEntries(names.map((name, i) => [i + 1, name])),
})
type Client = Awaited<ReturnType<typeof match.join>>

function observed(view: GameView, player: number) {
  const result = []
  for (const [id, body, owner, at] of view.world.query(Unit, Owner, Position)) {
    if (owner.player === player && isFighter(body.type)) result.push({ id, type: body.type, x: at.x, y: at.y })
  }
  return result
}

function targets(client: Client, player: number) {
  const result = []
  for (const [id, b, owner, at] of client.replica.world.query(Building, Owner, Position)) {
    if (owner.player === player && !client.replica.world.has(id, Ghost)) {
      const { width, height } = BUILDINGS[b.type]
      result.push({ id, type: b.type, x: at.x + width / 2, y: at.y + height / 2 })
    }
  }
  return result
}

const orders = names.map((): Record<string, number> => ({}))
const stats = battleStats(sim, match, names, player => report('поражение', { player }))
const { advance, defeats, losses, production } = stats

async function send(client: Client, command: PlayerCommand) {
  await client.command(command)
  const sent = orders[client.player - 1]
  sent[command.type] = (sent[command.type] ?? 0) + 1
}

async function train(client: Client, plan: ReadonlyArray<readonly [Entity, UnitType]>) {
  for (const [producer, unit] of plan) {
    if (client.replica.world.has(producer, Producer)) await send(client, { type: 'produce', producer, unit })
  }
}

function closest<T extends { x: number; y: number }>(list: T[], x: number, y: number): T | undefined {
  return list.reduce<T | undefined>((best, item) => !best || Math.hypot(item.x - x, item.y - y) < Math.hypot(best.x - x, best.y - y) ? item : best, undefined)
}

const missions = new Map<string, number>()
async function push(client: Client, opponent: number, waypoint: { x: number; y: number }) {
  const enemy = bases[opponent - 1]
  const vision = targets(client, opponent)
  const forces = observed(client.replica, client.player)
  for (const air of [false, true]) {
    const force = forces.filter(unit => flies(unit.type) === air && !isEmpty(client.replica, unit.id))
    if (!force.length) continue
    const lead = closest(force, enemy.x, enemy.y)!
    const target = closest(vision, lead.x, lead.y)
    const orderKey = `${client.player}:${air}`
    const units = force.map(unit => unit.id)
    if (target) {
      const priority = air ? vision.find(building => building.type === 'rocketTurret') ?? target : target
      if (missions.get(orderKey) === priority.id && force.every(unit => client.replica.world.has(unit.id, Path))) continue
      await send(client, { type: 'order', units, x: priority.x, y: priority.y })
      missions.set(orderKey, priority.id)
    } else {
      const goal = Math.hypot(lead.x - waypoint.x, lead.y - waypoint.y) > 9 ? waypoint : enemy
      await send(client, { type: 'move', units, x: goal.x, y: goal.y })
      missions.delete(orderKey)
    }
  }
}

function situation() {
  return bases.map(({ player }) => {
    const fighters = observed(sim, player)
    const buildings = Array.from(world.query(Building, Owner), ([, , owner]) => owner.player).filter(owner => owner === player).length
    return {
      player: names[player - 1], fighters: fighters.length, buildings,
      hp: Math.round(fighters.reduce((sum, unit) => sum + world.get(unit.id, Health)!.value * unitSpec(unit.type).hp, 0)),
      ammo: Math.round(fighters.reduce((sum, unit) => sum + ammoOf(sim, unit.id), 0)),
      credits: Math.floor(creditsOf(sim, player)),
    }
  })
}

try {
  stats.sample()
  const clients: Client[] = []
  for (let i = 0; i < names.length; i++) clients.push(await match.join(names[i], tokens[i]))
  const [a, b, c, d] = clients
  assert.deepEqual(clients.map(client => client.player), [1, 2, 3, 4])
  assert.equal(new Set(clients.map(client => client.id)).size, 4)
  const bytesBefore = match.receivedBytes
  for (const client of clients) assert.equal(client.replica.players.filter(player => player.online).length, 4)
  a.message({ type: 'chat', text: '/ally Borey' })
  b.message({ type: 'chat', text: '/ally Atlas' })
  await until('Atlas и Borey не заключили союз', () => allied(sim, 1, 2))
  for (const client of clients) {
    const base = bases[client.player - 1]
    await send(client, { type: 'deploy', unit: base.mcv })
  }
  await advance(10)
  for (const client of clients) {
    assert.ok(Array.from(client.replica.world.query(Building, Owner),
      ([, building, owner]) => owner.player === client.player && building.type === 'command').some(Boolean), `Нет штаба у ${client.name}`)
  }
  for (const client of clients) {
    const { factory, airfield, barracks, x, y, front } = bases[client.player - 1]
    for (const building of [factory, airfield, barracks]) {
      await send(client, { type: 'rally', building, x, y: y + front * 15 })
    }
    await train(client, [
      [factory, 'lancer'], [factory, 'tank'], [factory, 'flak'],
      [airfield, 'gunship'], [airfield, 'bomber'], [barracks, 'rocketeer'], [barracks, 'rocketeer'],
    ])
  }
  const screen = observed(a.replica, 1).filter(unit => unit.type === 'buggy').map(unit => unit.id)
  await send(a, { type: 'move', units: screen, x: -33, y: -17 })
  await send(a, { type: 'move', units: screen, x: -27, y: -9, queue: true })
  assert.ok(screen.length)
  const guards = observed(d.replica, 4).filter(unit => unit.type === 'buggy').map(unit => unit.id)
  await send(d, { type: 'patrol', units: guards, points: [32, 24, 39, 20] })
  await send(d, { type: 'stance', units: guards, stance: 'hold' })
  await send(a, { type: 'ping', x: -33, y: 7 })
  await advance(0.5)
  assert.ok(screen.every(id => world.get(id, Orders)?.list.length === 1))
  assert.ok(guards.every(id => world.get(id, Tactics)?.patrol.length))
  for (const client of clients) {
    const seesPing = Array.from(client.replica.world.query(Mark), ([, mark]) => mark.kind === 'ping').some(Boolean)
    assert.equal(seesPing, client === a || client === b)
  }
  await advance(30)
  assert.ok(screen.every(id => !world.get(id, Orders)?.list.length))
  for (const { player } of clients) assert.ok(production[player - 1].lancer && production[player - 1].gunship && production[player - 1].rocketeer)
  report('разведка и производство', { forces: situation(), production })

  for (const client of clients) {
    const units = observed(client.replica, client.player).map(unit => unit.id)
    await send(client, { type: 'stance', units, stance: client === a ? 'defensive' : 'aggressive' })
  }
  // Cygnus атакует западную колонну, Delta выводит фланговую группу на разрыв между базами.
  await push(c, 1, { x: -32, y: -16 })
  await push(d, 1, { x: 0, y: -17 })
  await send(a, { type: 'move', units: observed(a.replica, 1).map(unit => unit.id), x: -33, y: -31 })
  await push(b, 3, { x: -12, y: 20 })
  await advance(38)
  report('встречный бой и обход', { forces: situation(), losses })
  const counterattack = observed(a.replica, 1).map(unit => unit.id)
  if (counterattack.length) await send(a, { type: 'stance', units: counterattack, stance: 'aggressive' })

  let lastLoss = stats.deaths
  let quietRounds = 0
  let longestQuiet = 0
  for (let round = 0; round < 44; round++) {
    if (isDefeated(sim, 3) && isDefeated(sim, 4)) break
    assert.ok(!isDefeated(sim, 1) || !isDefeated(sim, 2), 'Союз потерял обе базы')
    const enemy = isDefeated(sim, 3) ? 4 : 3
    const goal = bases[enemy - 1]
    await push(a, enemy, { x: goal.x, y: 21 })
    await push(b, enemy, { x: goal.x + (enemy === 3 ? 15 : -15), y: 26 })
    if (!isDefeated(sim, 3)) await push(c, 1, { x: -33, y: -23 })
    if (!isDefeated(sim, 4)) await push(d, round < 4 ? 1 : 2, { x: round < 4 ? -15 : 33, y: -23 })
    if (round === 1 || round === 5) {
      for (const client of clients) {
        const { factory, airfield, barracks } = bases[client.player - 1]
        await train(client, [[factory, 'lancer'], [airfield, 'bomber'], [barracks, 'flamer'], [barracks, 'rocketeer']])
      }
    }
    if (round >= 8 && round % 4 === 0) {
      for (const client of clients) {
        const { barracks } = bases[client.player - 1]
        if (observed(client.replica, client.player).length >= 6) continue
        await train(client, [[barracks, 'rocketeer'], [barracks, 'flamer'], [barracks, 'rocketeer'], [barracks, 'flamer']])
      }
    }
    await advance(12)
    quietRounds = stats.deaths === lastLoss ? quietRounds + 1 : 0
    longestQuiet = Math.max(quietRounds, longestQuiet)
    lastLoss = stats.deaths
    if (round % 3 === 0 || isDefeated(sim, 3) && isDefeated(sim, 4)) report('фронт', { forces: situation() })
  }
  await advance(1)
  report('итог', {
    defeats, forces: situation(), production, orders, losses, ...stats.summary(),
    longestQuietSeconds: longestQuiet * 12, fourClientBytes: match.receivedBytes - bytesBefore,
    notifications: clients.map(client => client.replica.chat.filter(line => Array.isArray(line.text) && line.text[0] === 'defeated').length),
  })
  assert.deepEqual(Object.keys(defeats).sort(), ['Cygnus', 'Delta'], 'Условия победы союза не выполнены')
  assert.ok(allied(sim, 1, 2))
  assert.ok(stats.rearmed > 0, 'Прогон не зафиксировал пополнения боеприпасов у выживших')
  for (const client of [c, d]) {
    assert.ok(client.replica.chat.some(line => Array.isArray(line.text) && line.text[0] === 'defeated'), `Нет уведомления о поражении у ${client.name}`)
  }
} finally {
  await match.close()
}
