import { DEFAULT_CONFIG } from '@kharos/engine/terrain'
import { expect, test } from 'bun:test'
import type { HudState } from '@kharos/web/game/hud/read'
import { testHost, join, run } from '../../fixtures/match'
import { NONE, type Sim, createSim } from '@kharos/sim'
import { type BuildingType, canPlace, placeBuilding } from '@kharos/sim/base'
import { turretsOf } from '@kharos/sim/combat'
import { Converting, Deploys, Doomed, Hauler, Inventory, Owner, Path, Tactics, Unit } from '@kharos/sim/components'
import { addCredits, amountOf } from '@kharos/sim/economy'
import type { Command } from '@kharos/sim/orders'
import { giftable, handOver, offerAlliance } from '@kharos/sim/players'
import { spawnUnit } from '@kharos/sim/units'
import { commandsOf, type Page } from '@kharos/web/ui/commands/pages'
import { TICK, seconds } from '../../fixtures/time'

const options = { generator: DEFAULT_CONFIG, size: 256, fog: false, rules: { protection: 0, techTree: false } }
/** Игрока без счёта мир не знает: Player появляется вместе с первым начислением. */
const account = (sim: Sim, ...players: number[]) => {
  for (const player of players) addCredits(sim, player, 0)
}
const ally = (sim: Sim, a: number, b: number) => {
  offerAlliance(sim, a, b)
  expect(offerAlliance(sim, b, a)).toBe('allied')
}
/** Ровное место под здание. */
const spot = (sim: Sim, type: BuildingType) => {
  for (let y = -80; y < 80; y++) for (let x = -80; x < 80; x++) if (canPlace(sim, type, x, y)) return { x, y }
  throw new Error(`Не нашлось места под ${type}`)
}

test('отдать юнитов можно только союзнику и только своих — и только раз', () => {
  const sim = createSim(options)
  account(sim, 1, 2, 3)
  const truck = spawnUnit(sim, 'truck', 1, 4, 4)
  // Не союзник: юниты остаются у хозяина.
  expect(handOver(sim, 1, 2, [truck])).toBe(0)
  expect(sim.world.get(truck, Owner)!.player).toBe(1)
  ally(sim, 1, 2)
  expect(handOver(sim, 1, 1, [truck])).toBe(0)
  // Чужой юнит не отдать, даже если оба — союзники: юнит не его. Третьего зовёт глава — двойка уже рядовая.
  ally(sim, 1, 3)
  expect(handOver(sim, 3, 2, [truck])).toBe(0)
  expect(sim.world.get(truck, Owner)!.player).toBe(1)
  expect(handOver(sim, 1, 2, [truck])).toBe(1)
  expect(sim.world.get(truck, Owner)!.player).toBe(2)
  // Юнит уже не свой: второй раз отдавать нечего.
  expect(handOver(sim, 1, 2, [truck])).toBe(0)
})

test('в список на отдачу не идут чужие, турели на носителе и обречённые; повтор в списке — один раз', () => {
  const sim = createSim(options)
  const tank = spawnUnit(sim, 'tank', 1, 4, 4)
  const [turret] = turretsOf(sim, tank)
  const doomed = spawnUnit(sim, 'truck', 1, 6, 6)
  sim.world.add(doomed, Doomed({ left: 500 }))
  const foreign = spawnUnit(sim, 'truck', 3, 8, 8)
  account(sim, 1, 2)
  ally(sim, 1, 2)
  expect(giftable(sim, 1, [tank, turret, doomed, foreign, tank])).toEqual([tank])
})

test('юниты переходят там же, где стоят: работа брошена, турели уходят за носителем', () => {
  const sim = createSim(options)
  const tank = spawnUnit(sim, 'tank', 1, 4, 4)
  const truck = spawnUnit(sim, 'truck', 1, 6, 6)
  sim.world.set(truck, Hauler, { mine: 11, pickup: 12, from: 13, to: 14, amount: 5, full: true, route: [15, 16], stop: 1, resource: 'metal' })
  sim.world.set(truck, Path, { points: [6, 6, 9, 9], goalX: 9, goalY: 9 })
  sim.world.set(truck, Tactics, { away: true, homeX: 6, homeY: 6 })
  account(sim, 1, 2)
  ally(sim, 1, 2)

  expect(handOver(sim, 1, 2, [tank, truck])).toBe(2)
  // Работа снята, маршрут и патруль забыты, путь брошен — и всё это там же, где юниты стояли.
  expect(sim.world.get(truck, Hauler)).toMatchObject({ mine: NONE, pickup: NONE, from: NONE, to: NONE, amount: 0, full: false, route: [], stop: 0 })
  expect(sim.world.has(truck, Path)).toBe(false)
  expect(sim.world.get(truck, Tactics)!.away).toBe(false)
  expect(sim.world.get(truck, Owner)!.player).toBe(2)
  // Турели не остаются на союзной технике чужими.
  expect(turretsOf(sim, tank).length).toBeGreaterThan(0)
  for (const turret of turretsOf(sim, tank)) expect(sim.world.get(turret, Owner)!.player).toBe(2)
})

test('груз остаётся в кузове и довозится уже новому хозяину — в его хранилище', () => {
  const sim = createSim(options)
  const at = spot(sim, 'metalYard')
  const yard = placeBuilding(sim.world, 'metalYard', at.x, at.y, 2)
  const truck = spawnUnit(sim, 'truck', 1, at.x - 2, at.y)
  sim.world.get(truck, Inventory)!.items.metal = 20
  account(sim, 1, 2)
  ally(sim, 1, 2)

  expect(handOver(sim, 1, 2, [truck])).toBe(1)
  // Груз не вывалился и не пропал: он в кузове, и грузовик уже намерен его сгрузить.
  expect(amountOf(sim.world.get(truck, Inventory)!, 'metal')).toBe(20)
  expect(sim.world.get(truck, Hauler)).toMatchObject({ full: true, resource: 'metal' })
  expect(sim.world.get(truck, Owner)!.player).toBe(2)

  seconds(sim, 6)
  expect(amountOf(sim.world.get(yard, Inventory)!, 'metal')).toBe(20)
  expect(amountOf(sim.world.get(truck, Inventory)!, 'metal')).toBe(0)
})

test('приказ gift из меню юнитов меняет хозяина в ближайшем тике, а несоюзнику — ничего', () => {
  const sim = createSim(options)
  const truck = spawnUnit(sim, 'truck', 1, 4, 4)
  const tank = spawnUnit(sim, 'tank', 1, 6, 6)
  account(sim, 1, 2, 3)
  ally(sim, 1, 2)

  // Третьему — не союзник: в очередь команда уходит, но мир её отвергает.
  sim.send(1, { type: 'gift', units: [truck], to: 3 })
  sim.advance(TICK)
  expect(sim.world.get(truck, Owner)!.player).toBe(1)

  sim.send(1, { type: 'gift', units: [truck, tank], to: 2 })
  sim.advance(TICK)
  expect(sim.world.get(truck, Owner)!.player).toBe(2)
  expect(sim.world.get(tank, Owner)!.player).toBe(2)
})

test('о передаче юнитов весть идёт обеим сторонам, а чужим — молчание', () => {
  const host = testHost(createSim({ generator: DEFAULT_CONFIG, size: 256 }))
  const first = join(host, undefined, 'Вася')
  const second = join(host, undefined, 'Петя')
  const ours = spawnUnit(host.sim, 'truck', first.player, 4, 4)
  const all = [first, second]
  run(host, all, 0.5)

  // Не союзник: ни перехода, ни вести.
  first.sim.send({ type: 'gift', units: [ours], to: second.player })
  run(host, all, 0.2)
  expect(first.chat).not.toContain('giftSent')
  expect(host.sim.world.get(ours, Owner)!.player).toBe(first.player)

  first.say('/ally Петя')
  second.say('/ally Вася')
  first.sim.send({ type: 'gift', units: [ours], to: second.player })
  run(host, all, 0.2)
  expect(first.chat).toContain('giftSent')
  expect(second.chat).toContain('giftGot')
  expect(host.sim.world.get(ours, Owner)!.player).toBe(second.player)
  // Пустой отдать нечего — и весть об этом не идёт.
  first.sim.send({ type: 'gift', units: [ours], to: second.player })
  run(host, all, 0.2)
  expect(first.chat.filter((line) => line === 'giftSent')).toHaveLength(1)
  expect(second.chat.filter((line) => line === 'giftGot')).toHaveLength(1)
})

/** Меню юнитов: выбранные юниты gift (null — ничего не выбрано) и список игроков. */
function menu(gift: number[] | null, players: unknown[]) {
  const state = { gift, players, units: [], credits: 0 } as unknown as HudState
  let page: Page = 'root'
  const sent: Command[] = []
  const nothing = () => {}
  const actions = {
    send: (command: Command) => void sent.push(command), place: nothing, pave: nothing, route: nothing, serve: nothing, freight: nothing, carry: nothing, patrol: nothing, aim: nothing, deploy: nothing, tech: nothing,
    open: (next: Page) => void (page = next), pick: nothing, draft: nothing,
  }
  const grid = (at: Page) => commandsOf(state, at, actions)
  const press = (at: Page, label: string) => grid(at).find((slot) => slot?.label === label)!.run()
  return { sent, grid, press, page: () => page }
}

test('меню юнитов: «Отдать союзнику» ведёт к списку союзников, и клик по имени отдаёт выбранных', () => {
  const { sent, grid, press, page } = menu([12, 13], [
    { player: 1, name: 'Вася', own: true, relation: null },
    { player: 2, name: 'Петя', own: false, relation: 'ally' },
    // Кто союз только предложил — ещё не союзник: в списке получателей его нет.
    { player: 3, name: 'Коля', own: false, relation: 'allyOffered' },
  ])
  expect(grid('root')[11]).toMatchObject({ label: 'Отдать союзнику', disabled: false })
  press('root', 'Отдать союзнику')
  expect(page()).toBe('gift')
  expect(grid('gift').filter(Boolean).map((slot) => slot!.label)).toEqual(['Петя', 'Назад'])
  press('gift', 'Петя')
  expect(sent).toEqual([{ type: 'gift', units: [12, 13], to: 2 }])
  expect(page()).toBe('root')
})

test('меню юнитов: без выбранных юнитов отдавать нечего, а без союзников — некому', () => {
  const players = [
    { player: 1, name: 'Вася', own: true, relation: null },
    { player: 2, name: 'Петя', own: false, relation: 'ally' },
  ]
  // Ничего не выбрано — ячейки передачи нет вовсе.
  expect(menu(null, players).grid('root')[11]).toBeNull()
  // Союзников нет — ячейка есть, но недоступна.
  const lone = menu([12], players.slice(0, 1))
  expect(lone.grid('root')[11]).toMatchObject({ label: 'Отдать союзнику', disabled: true, title: 'Союзников нет: предложите союз в списке по Tab' })
})

test('передача MCV союзнику отменяет поездку и уже начатое развёртывание', () => {
  for (const traveling of [true, false]) {
    const sim = createSim(options)
    account(sim, 1, 2)
    ally(sim, 1, 2)
    const at = spot(sim, 'command')
    const mcv = spawnUnit(sim, 'mcv', 1, at.x + (traveling ? 6 : 1), at.y + 1)
    sim.send(1, traveling ? { type: 'deploy', unit: mcv, x: at.x, y: at.y } : { type: 'deploy', unit: mcv })
    sim.advance(TICK)
    expect(sim.world.has(mcv, traveling ? Deploys : Converting)).toBe(true)
    sim.send(1, { type: 'gift', units: [mcv], to: 2 })
    sim.advance(TICK)
    expect(sim.world.has(mcv, Deploys)).toBe(false)
    expect(sim.world.has(mcv, Converting)).toBe(false)
    seconds(sim, 15)
    expect(sim.world.get(mcv, Owner)?.player).toBe(2)
    expect(sim.world.get(mcv, Unit)?.type).toBe('mcv')
    expect(sim.world.has(mcv, Deploys)).toBe(false)
    expect(sim.world.has(mcv, Converting)).toBe(false)
  }
})
