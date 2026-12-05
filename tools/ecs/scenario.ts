import { createHash } from 'node:crypto'
import { SIDE, type Motion } from './system'
export { SIDE } from './system'

export const scenarios = ['march', 'battle', 'logistics'] as const
export type Scenario = typeof scenarios[number]
export const OWNERS = 16

export interface UnitState extends Motion {
  active: boolean
}

export interface Order {
  id: number
  goalX: number
  goalY: number
  toggle: boolean
}

export interface Fixture {
  scenario: Scenario
  units: readonly Readonly<UnitState>[]
  orders: readonly (readonly Order[])[]
}

export function emptyUnit(): UnitState {
  return { x: 0, y: 0, goalX: 0, goalY: 0, health: 0, cargo: 0, active: false }
}

export function copyUnit(from: Readonly<UnitState>, into: UnitState) {
  into.x = from.x
  into.y = from.y
  into.goalX = from.goalX
  into.goalY = from.goalY
  into.health = from.health
  into.cargo = from.cargo
  into.active = from.active
}

export function createFixture(scenario: Scenario, entities: number, ticks: number, seed: number): Fixture {
  const random = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return seed / 2 ** 32
  }
  const units = Array.from({ length: entities }, (_, id): UnitState => {
    const battle = scenario === 'battle'
    const x = battle ? 216 + random() * 80 : 2 + random() * (SIDE - 4)
    const y = battle ? 216 + random() * 80 : 2 + random() * (SIDE - 4)
    return {
      x, y, goalX: scenario === 'logistics' ? x + 0.125 : SIDE - x,
      goalY: scenario === 'logistics' ? y : SIDE - y,
      health: 25 + id % 30, cargo: 5 + id % 19,
      active: scenario === 'march' || id % 20 < (battle ? 18 : 4),
    }
  })
  const perTick = scenario === 'march' ? 0.001 : scenario === 'battle' ? 0.004 : 0.02
  const ordersPerTick = entities ? Math.max(1, Math.floor(entities * perTick)) : 0
  const orders = Array.from({ length: ticks }, () => Array.from({ length: ordersPerTick }, (): Order => ({
    id: Math.floor(random() * entities), goalX: 2 + random() * (SIDE - 4), goalY: 2 + random() * (SIDE - 4),
    toggle: scenario !== 'march' && random() < 0.5,
  })))
  return { scenario, units, orders }
}

export function applyOrder(state: UnitState, order: Order) {
  state.goalX = order.goalX
  state.goalY = order.goalY
  if (order.toggle) state.active = !state.active
}

/** Контрольная сумма в порядке ID. Обход таблиц и распределение по воркерам могут иметь свой порядок. */
export function stateHash(source: { size: number; read(id: number, into: UnitState): void; delivered: Float64Array }) {
  const state = emptyUnit()
  const values = new Float64Array(source.size * 7)
  for (let id = 0, at = 0; id < source.size; id++, at += 7) {
    source.read(id, state)
    values[at] = state.x
    values[at + 1] = state.y
    values[at + 2] = state.goalX
    values[at + 3] = state.goalY
    values[at + 4] = state.health
    values[at + 5] = state.cargo
    values[at + 6] = +state.active
  }
  return createHash('sha256').update(new Uint8Array(values.buffer)).update(new Uint8Array(source.delivered.buffer)).digest('hex')
}
