import { BUILDING_TYPES } from '@kharos/sim/base'
import { GOODS, RESOURCES, TOPICS } from '@kharos/sim/economy'
import type { PlayerCommand } from '@kharos/sim/orders'
import { DIG_KINDS, PAVE_KINDS } from '@kharos/sim/terrain'
import { STANCES, UNIT_TYPES } from '@kharos/sim/units'

type Check = (value: unknown) => boolean
type Fields = {
  [Order in PlayerCommand as Order['type']]: {
    [Key in Exclude<keyof Order, 'type' | 'queue'>]: Check
  }
}

const oneOf = (choices: readonly unknown[]): Check => value => choices.includes(value)
const flag: Check = value => value === undefined || typeof value === 'boolean'
const id = Number.isSafeInteger
const number = Number.isFinite
const ids: Check = value => Array.isArray(value) && value.every(id)
const good = oneOf(GOODS)
const amounts: Check = value => typeof value === 'object' && value !== null && !Array.isArray(value)
  && Object.entries(value).every(([key, amount]) => good(key) && number(amount))

const point = { x: number, y: number }
const coordinate: Check = value => value === undefined || number(value)
const tiles = { tiles: ids, builders: ids }
const trade = { port: id, resource: oneOf(RESOURCES), amount: number }
const topic = oneOf(TOPICS)

/** Поля JSON до постановки в очередь. Механики остаются в симуляции. */
const fields: Fields = {
  order: { units: ids, ...point },
  salvage: { units: ids, ...point },
  move: { units: ids, ...point },
  stop: { units: ids },
  recall: { units: ids },
  autoSupply: { units: ids, resource: good, on: value => typeof value === 'boolean' },
  land: { units: ids, landed: value => typeof value === 'boolean' },
  airlift: { plane: id, units: ids, ...point, repeat: flag, from: value => value === undefined || id(value),
    resource: value => value === undefined || good(value), amount: value => value === undefined || number(value) },
  embark: { plane: id, units: ids },
  stopAirlift: { plane: id },
  rally: { building: id, ...point },
  deploy: { unit: id, x: coordinate, y: coordinate },
  cancelDeploy: { unit: id },
  pack: { building: id },
  produce: { producer: id, unit: oneOf(UNIT_TYPES) },
  cancelProduction: { producer: id },
  build: { building: oneOf(BUILDING_TYPES), ...point, builders: ids },
  haul: { units: ids, mine: id },
  supply: { units: ids, target: id },
  sell: trade,
  autoSale: { port: id, resource: trade.resource, keep: value => Number.isSafeInteger(value) && Number(value) >= 0 },
  stopAutoSale: { port: id },
  buy: trade,
  closeSale: { port: id },
  ferry: { port: id, to: id, credits: number, goods: amounts },
  gift: { units: ids, to: id },
  scuttle: { units: ids },
  work: { building: id, on: value => typeof value === 'boolean' },
  ping: point,
  cancelBuild: { site: id },
  demolish: { building: id, builders: ids },
  upgrade: { building: id, builders: ids },
  cancelUpgrade: { building: id },
  research: { topic, front: flag },
  dequeue: { topic },
  cancelResearch: {},
  warhead: { silo: id },
  cancelWarhead: { silo: id },
  launch: { silo: id, ...point },
  abortLaunch: { silo: id },
  route: { units: ids, stops: ids },
  serve: { units: ids, buildings: ids },
  filter: { units: ids, goods: value => Array.isArray(value) && value.every(good) },
  carry: { units: ids, from: id, to: id, resource: good, amount: number },
  reserve: { buildings: ids, amount: number },
  collect: { mines: ids, station: id },
  linkSupply: {
    from: id, to: id, resource: value => value === undefined || good(value),
    keep: coordinate, target: coordinate, trucks: value => value === undefined || ids(value),
  },
  want: { buildings: ids, resource: good, amount: number },
  surrender: {},
  stance: { units: ids, stance: oneOf(STANCES) },
  patrol: { units: ids, points: ids, append: flag },
  pave: { ...tiles, kind: oneOf(PAVE_KINDS) },
  pipes: tiles,
  walls: { ...tiles, gate: flag },
  wells: tiles,
  unpave: tiles,
  dig: { ...tiles, kind: oneOf(DIG_KINDS) },
}

export function isPlayerCommand(value: unknown): value is PlayerCommand {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const command = value as Record<string, unknown>
  const { type } = command
  if (typeof type !== 'string' || !Object.hasOwn(fields, type) || !flag(command.queue)) return false
  const checks: Record<string, Check> = fields[type as keyof Fields]
  for (const key in checks) if (!checks[key](command[key])) return false
  for (const key in command) if (key !== 'type' && key !== 'queue' && !Object.hasOwn(checks, key)) return false
  return true
}
