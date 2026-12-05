import { DEFAULT_CONFIG } from '@kharos/engine/terrain'
import { expect, test } from 'bun:test'
import { type Sim, createSim } from '@kharos/sim'
import { BUILDABLE, BUILDINGS } from '@kharos/sim/base'
import { TRAINING_PLAYER } from '@kharos/sim/combat'
import { Building, Owner, Site, Unit } from '@kharos/sim/components'
import { PLAN, SCENES, type SceneName } from '@kharos/sim/scenarios'
import { stanceOf } from '@kharos/sim/units'
import { TICK, seeded } from '../fixtures/time'

const PLAYER = 1

/** Мир сценки на крошечной карте без тумана; ищет зерно, на котором сценка встаёт. */
function stage(name: SceneName) {
  const random = seeded()
  for (let seed = 1; seed < 20; seed++) {
    const sim = createSim({ generator: { ...DEFAULT_CONFIG, seed }, size: 128, fog: false })
    const scene = SCENES[name](random)
    if (scene.create(sim, PLAYER)) return { sim, scene }
  }
  throw new Error(`Сценка ${name} не встала ни на одном зерне`)
}

/** Ведёт мир seconds секунд, как фон меню: сценка — раз в полсекунды. Возвращает, кончилась ли она. */
function play({ sim, scene }: ReturnType<typeof stage>, seconds: number) {
  for (let i = 0; i < seconds / TICK; i++) {
    sim.advance(TICK)
    if (i % 10 === 9 && scene.drive && !scene.drive(sim, PLAYER, 0.5)) return true
  }
  return false
}

const count = (sim: Sim, component: typeof Unit | typeof Building | typeof Site, player: number) => {
  let n = 0
  for (const [, , owner] of sim.world.query(component, Owner)) if (owner.player === player) n++
  return n
}

test('стройка: бригада поднимает здания одно за другим', () => {
  const staged = stage('construction')
  const before = count(staged.sim, Building, PLAYER)
  play(staged, 90)
  expect(count(staged.sim, Building, PLAYER)).toBeGreaterThan(before + 2)
})

test('оборона: волны идут на стену, а турели их встречают', () => {
  const staged = stage('defense')
  staged.sim.advance(TICK)
  const walls = count(staged.sim, Building, PLAYER)
  let foes = 0
  for (let i = 0; i < 60 && !foes; i++) {
    play(staged, 1)
    foes = count(staged.sim, Unit, TRAINING_PLAYER)
  }
  expect(foes).toBeGreaterThan(0)
  play(staged, 60)
  // Бой был: кто-то из волны погиб или стена пострадала.
  expect(count(staged.sim, Unit, TRAINING_PLAYER) < foes || count(staged.sim, Building, PLAYER) < walls).toBe(true)
})

test('добыча и бои встают на крошечной карте; бой кончается', () => {
  for (const name of ['mining', 'battle', 'armor', 'infantry', 'air'] as const) expect(count(stage(name).sim, Unit, PLAYER) + 1).toBeGreaterThan(1)
  expect(play(stage('infantry'), 120)).toBe(true)
})

test('в сценках боя все бойцы агрессивны: под огнём не стоят, а идут на врага', () => {
  const { sim } = stage('battle')
  let units = 0
  for (const [entity] of sim.world.query(Unit)) {
    units++
    expect(stanceOf(sim, entity)).toBe('aggressive')
  }
  expect(units).toBeGreaterThan(0)
})

test('стройка: план идёт по дереву технологий, и бригада ставит его целиком', () => {
  PLAN.forEach((type, i) => {
    expect(BUILDABLE).toContain(type)
    for (const need of BUILDINGS[type].requires ?? []) expect(need === 'command' || PLAN.slice(0, i).includes(need)).toBe(true)
  })
  const staged = stage('construction')
  const before = count(staged.sim, Building, PLAYER)
  play(staged, 400)
  expect(count(staged.sim, Building, PLAYER) - before).toBeGreaterThanOrEqual(PLAN.length)
})
