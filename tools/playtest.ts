import { createInterface } from 'node:readline'
import type { Component, Entity } from '@kharos/engine/ecs'
import { DEFAULT_CONFIG, Terrain, isCliffFoot, terrainAt } from '@kharos/engine/terrain'
import { createHost, type Peer } from '@kharos/session/host'
import { createWorld, LOCAL_PLAYER } from '@kharos/session/local'
import { decodeServer } from '@kharos/session/protocol'
import { createReplica, type Replica } from '@kharos/session/replica'
import {
  BUILDABLE, BUILDINGS, type BuildingType, CORE, canBuild, canDeploy, canDeployAt, deploySite, isUnlocked,
} from '@kharos/sim/base'
import { Building, Drop, Ghost, Health, Owner, Position, SAVED, Site, Unit } from '@kharos/sim/components'
import { RESEARCH, creditsOf, hasResearch, planOf, zoneEconomies } from '@kharos/sim/economy'
import { DEFAULT_BATTLE_CONFIG } from '@kharos/sim/settings'
import { seesDeposit } from '@kharos/sim/terrain'
import { UNITS } from '@kharos/sim/units'
import { knownReserve } from '@kharos/sim/vision'
import { currentStep, stepTarget, stepsDone } from '@kharos/web/game/firstSteps'

const seed = Number(process.argv[2] ?? DEFAULT_CONFIG.seed)
const preset = process.argv[3] ?? 'start'
if (!Number.isSafeInteger(seed) || (preset !== 'start' && preset !== 'sandbox')) {
  throw new Error('bun tools/playtest.ts [seed] [start|sandbox]')
}

// Игра идёт в памяти. Запросы чтения работают с той же репликой, которую получает браузер.
const sim = createWorld({ generator: { ...DEFAULT_CONFIG, seed }, size: 512 }, preset === 'start' ? 'play' : 'sandbox', DEFAULT_BATTLE_CONFIG)
const host = createHost(sim, LOCAL_PLAYER)
let replica: Replica | undefined
let peer: Peer
peer = host.join(data => {
  const message = decodeServer(data)
  if (replica) replica.receive(message)
  else if (message.type === 'welcome') replica = createReplica(message, text => peer.receive(text), () => peer.leave())
  else throw new Error('Хост не прислал приветствие первым')
})
if (!replica) throw new Error('Хост не открыл партию')
const game: Replica = replica
const player = peer.player
const world = game.world
const catalogs: readonly Readonly<Record<string, object>>[] = [BUILDINGS, UNITS, RESEARCH]

class RequestError extends Error {}

function requestOf(line: string): Record<string, unknown> {
  let request: unknown
  try {
    request = JSON.parse(line)
  } catch (reason) {
    if (!(reason instanceof SyntaxError)) throw reason
    throw new RequestError(reason.message)
  }
  if (!request || typeof request !== 'object' || Array.isArray(request)) throw new RequestError('Запрос должен быть объектом JSON')
  return request as Record<string, unknown>
}

function advance(ticks: number) {
  for (let tick = 0; tick < ticks; tick++) {
    host.advance(game.time.step)
    game.advance(0)
  }
}

function integer(value: unknown, name: string, min: number, max: number) {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max) {
    throw new RequestError(`${name} должно быть целым числом от ${min} до ${max}`)
  }
  return value
}

function observe() {
  const entities = []
  for (const [id, position] of world.query(Position)) {
    const unit = world.get(id, Unit)
    const building = world.get(id, Building)
    const site = world.get(id, Site)
    const drop = world.has(id, Drop)
    if (!unit && !building && !site && !drop) continue
    const health = world.get(id, Health)
    const owner = world.get(id, Owner)?.player
    entities.push({
      id, owner, type: unit?.type ?? site?.type ?? building?.type ?? 'drop',
      kind: unit ? 'unit' : site ? 'site' : building ? 'building' : 'drop',
      x: +position.x.toFixed(2), y: +position.y.toFixed(2), health: health && +(health.value / health.max).toFixed(3),
      remembered: world.has(id, Ghost) || undefined,
      deploy: owner === player && unit?.type === 'mcv' ? { ...deploySite(game, id), allowed: canDeploy(game, player, id) } : undefined,
    })
  }
  const deposits = [...game.deposits.cells.values()].flat()
    .map(spot => ({ x: spot.x, y: spot.y, kind: spot.kind, left: knownReserve(game, player, spot), visible: seesDeposit(game, player, spot) }))
  const next = currentStep(stepsDone(game, player))
  return {
    player, seed, preset, bounds: game.bounds, credits: creditsOf(game, player), economy: zoneEconomies(game, player),
    research: { known: Object.keys(RESEARCH).filter(topic => hasResearch(game, player, topic as keyof typeof RESEARCH)), queue: planOf(game, player) },
    tutorial: next && { step: next.key, target: stepTarget(game, player, next.key) },
    entities, deposits,
  }
}

const glyph = { [Terrain.Swamp]: '~', [Terrain.Sand]: '.', [Terrain.Rock]: '#', [Terrain.Mountain]: '^' }
const { left, top, right, bottom } = game.bounds

function map(input: Record<string, unknown>) {
  const x = integer(input.x, 'x', left, right - 1)
  const y = integer(input.y, 'y', top, bottom - 1)
  const width = integer(input.width, 'width', 1, Math.min(40, right - x))
  const height = integer(input.height, 'height', 1, Math.min(40, bottom - y))
  const rows = Array.from({ length: height }, (_, dy) => Array.from({ length: width }, (_, dx) => {
    const tx = x + dx
    const ty = y + dy
    if (!game.vision.explored(player, tx, ty)) return '?'
    if (game.occupancy.at(tx, ty) !== undefined) return 'B'
    if (isCliffFoot(game.land, tx, ty)) return '!'
    return glyph[terrainAt(game.land, tx, ty)]
  }).join(''))
  return { x, y, rows }
}

function sites(input: Record<string, unknown>) {
  const x = integer(input.x, 'x', left, right - 1)
  const y = integer(input.y, 'y', top, bottom - 1)
  const radius = input.radius === undefined ? 12 : integer(input.radius, 'radius', 0, 40)
  const unit = input.unit === undefined ? undefined : integer(input.unit, 'unit', 1, Number.MAX_SAFE_INTEGER) as Entity
  const type = unit === undefined ? input.building : CORE
  if (typeof type !== 'string' || !Object.hasOwn(BUILDINGS, type)) throw new RequestError('Укажите building или unit для MCV')
  const kind = type as BuildingType
  const { width, height } = BUILDINGS[kind]
  const found: { x: number; y: number; distance: number }[] = []
  const explored = (x: number, y: number) => {
    for (let ty = y; ty < y + height; ty++) {
      for (let tx = x; tx < x + width; tx++) if (!game.vision.explored(player, tx, ty)) return false
    }
    return true
  }
  for (let ty = Math.max(top, y - radius); ty <= Math.min(bottom - height, y + radius); ty++) {
    for (let tx = Math.max(left, x - radius); tx <= Math.min(right - width, x + radius); tx++) {
      if (!explored(tx, ty)) continue
      const allowed = unit === undefined ? canBuild(game, player, kind, tx, ty) : canDeployAt(game, player, unit, tx, ty)
      if (allowed) found.push({ x: tx, y: ty, distance: (tx - x) ** 2 + (ty - y) ** 2 })
    }
  }
  return { unlocked: unit === undefined ? isUnlocked(game, player, kind) : undefined, sites: found.sort((a, b) => a.distance - b.distance).slice(0, 12).map(({ x, y }) => ({ x, y })) }
}

function dispatch(input: Record<string, unknown>) {
  switch (input.op) {
    case 'observe': return observe()
    case 'map': return map(input)
    case 'sites': return sites(input)
    case 'inspect': {
      const id = integer(input.id, 'id', 1, Number.MAX_SAFE_INTEGER) as Entity
      if (!world.alive(id)) throw new RequestError('Этой сущности нет в реплике')
      return { id, components: Object.fromEntries([...SAVED, Ghost].map((component: Component) => [component.key, world.get(id, component)])) }
    }
    case 'catalog': {
      if (input.entry === undefined) return { buildings: BUILDABLE, units: Object.keys(UNITS), research: Object.keys(RESEARCH) }
      const entry = input.entry
      if (typeof entry !== 'string') throw new RequestError('entry должно быть именем вида или исследования')
      const specs = catalogs.flatMap(catalog => Object.hasOwn(catalog, entry) ? [catalog[entry]] : [])
      if (!specs.length) throw new RequestError('В каталогах нет такой записи')
      return { entry, specs }
    }
    case 'wait':
      advance(integer(input.ticks, 'ticks', 1, 2400))
      return {}
    case 'command': {
      const command = input.command
      if (!command || typeof command !== 'object' || !('type' in command) || typeof command.type !== 'string') throw new RequestError('command должно содержать type')
      const ticks = input.ticks === undefined ? 1 : integer(input.ticks, 'ticks', 1, 2400)
      peer.receive(JSON.stringify({ type: 'command', command }))
      advance(ticks)
      return { sent: command.type }
    }
    default: throw new RequestError('Запросы: observe, inspect, map, sites, catalog, command, wait')
  }
}

try {
  const initialLand = game.land
  const deadline = performance.now() + 5000
  while (game.land === initialLand) {
    if (performance.now() > deadline) throw new Error('Карта не пришла за 5 секунд')
    await Bun.sleep(1)
    game.advance(0)
  }
  advance(1)
  const input = createInterface({ input: process.stdin, terminal: false })
  for await (const line of input) {
    if (!line.trim()) continue
    let response: object
    try {
      response = dispatch(requestOf(line))
    } catch (reason) {
      if (!(reason instanceof RequestError)) throw reason
      response = { error: reason.message }
    }
    console.log(JSON.stringify({ ...response, tick: game.time.tick, seconds: +(game.time.tick * game.time.step).toFixed(2) }))
  }
} finally {
  game.destroy()
  sim.destroy()
}
