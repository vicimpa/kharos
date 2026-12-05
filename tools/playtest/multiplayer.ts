import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Entity } from '@kharos/engine/ecs'
import { batchLand, DEFAULT_CONFIG, peakOf, Terrain } from '@kharos/engine/terrain'
import { createWorldWriter, loadWorld } from '@kharos/server/worldFile'
import { type GameView, createSim } from '@kharos/sim'
import { BUILDINGS, type BuildingType, canBuild, isOpenGate, placeBuilding, siteAt } from '@kharos/sim/base'
import {
  Building, Chaser, Drop, Ghost, Hauler, Health, Interceptor, Inventory, Mark, Missile, Off, Owner, Path,
  Position, Producer, Silo, Site, Tactics, Trade, Transfer, Unit, Upgrade,
} from '@kharos/sim/components'
import { addCredits, amountOf, creditsOf, grantResearch, hasResearch, networkOf, planOf, put } from '@kharos/sim/economy'
import { paint } from '@kharos/sim/editor'
import type { PlayerCommand } from '@kharos/sim/orders'
import { allied, isDefeated } from '@kharos/sim/players'
import { addDeposit, isPaved } from '@kharos/sim/terrain'
import { spawnUnit } from '@kharos/sim/units'
import { editTile } from '@kharos/sim/vision'
import { network, until } from './network'

type Client = Awaited<ReturnType<ReturnType<typeof network>['join']>>
const names = ['Atlas', 'Borey', 'Cygnus', 'Delta'] as const
const sim = createSim({ generator: DEFAULT_CONFIG, size: 512, rules: { protection: 0 } })
// Выбирается то же стартовое место при повторном прогоне сетевых игроков.
let seed = 1337
const random = () => ((seed = Math.imul(seed, 1664525) + 1013904223 >>> 0) / 2 ** 32)
let chatTime = 0
const match = network(sim, undefined, { random, now: () => chatTime + sim.time.tick * sim.time.step * 1000 })
const world = sim.world
const results: { name: string; status: 'pass' | 'fail'; tick: number; details?: string }[] = []

async function check(name: string, run: () => Promise<string | void>) {
  try {
    const details = await run()
    results.push({ name, status: 'pass', tick: sim.time.tick, ...(details ? { details } : {}) })
  } catch (reason) {
    results.push({ name, status: 'fail', tick: sim.time.tick, details: reason instanceof Error ? reason.message : String(reason) })
  }
  console.log(JSON.stringify(results[results.length - 1]))
}
const pos = (view: GameView, id: Entity) => view.world.get(id, Position)!
const stock = (view: GameView, id: Entity, resource: Parameters<typeof put>[1]) => amountOf(view.world.get(id, Inventory)!, resource)
function owned(view: GameView, player: number, type: BuildingType) {
  for (const [id, building, owner] of view.world.query(Building, Owner)) if (building.type === type && owner.player === player) return id
}
function unit(view: GameView, player: number, type: string) {
  for (const [id, body, owner] of view.world.query(Unit, Owner)) if (body.type === type && owner.player === player) return id
  throw new Error(`Нет ${type} игрока ${player}`)
}
function buildAt(client: Client, kind: BuildingType, at: { x: number; y: number }) {
  for (let radius = 0; radius <= 14; radius++) {
    for (let y = at.y - radius; y <= at.y + radius; y++) {
      for (let x = at.x - radius; x <= at.x + radius; x++) {
        if (canBuild(client.replica, client.player, kind, x, y)) return { x, y }
      }
    }
  }
  throw new Error(`${client.name}: нет площадки для ${kind}`)
}
async function orders(commands: readonly (readonly [Client, PlayerCommand])[], ticks: number) {
  for (const [client, command] of commands) await client.command(command)
  await match.advance(ticks)
}
async function chat(from: Client, text: string, ready: () => boolean) {
  chatTime += 500
  from.message({ type: 'chat', text })
  await until(`${from.name}: ${text}`, ready)
}
const saw = (client: Client, key: string, after = 0) =>
  client.replica.chat.slice(after).some(line => Array.isArray(line.text) ? line.text[0] === key : line.text === key)

function flat(left: number, top: number, right: number, bottom: number) {
  batchLand(sim.land, () => {
    for (let y = top; y < bottom; y++) for (let x = left; x < right; x++) {
      editTile(sim, x, y, { terrain: Terrain.Rock, biome: 0, tier: 0, cliff: false })
    }
  })
}
function district(player: number, x: number, y: number, types: BuildingType[]) {
  let at = x
  const ids = types.map(type => {
    const id = placeBuilding(world, type, at, y, player)
    at += BUILDINGS[type].width + 1
    return id
  })
  for (let i = x; i < at - 1; i++) placeBuilding(world, 'pipe', i, y - 1, player)
  return ids
}

try {
  const a = await match.join(names[0])
  const b = await match.join(names[1])
  const c = await match.join(names[2])
  const d = await match.join(names[3])
  const clients = [a, b, c, d]
  await match.advance(12)
  const mcvs = clients.map(client => unit(client.replica, client.player, 'mcv'))
  await check('Четыре личности, отдельные реплики и старт под туманом', async () => {
    assert.deepEqual(clients.map(client => client.player), [1, 2, 3, 4])
    assert.equal(new Set(clients.map(client => client.id)).size, 4)
    for (const client of clients) {
      assert.equal(client.replica.players.filter(player => player.online).length, 4)
      for (const other of clients) assert.equal(client.replica.world.alive(mcvs[other.player - 1]), client === other)
    }
    return JSON.stringify(clients.map(client => ({ player: client.player, name: client.name, ...pos(client.replica, mcvs[client.player - 1]) })))
  })

  await check('Приглашение, встречное согласие, обзор и приватность союза', async () => {
    await chat(a, '/ally Borey', () => saw(b, 'allyAsked'))
    assert.equal(allied(sim, 1, 2), false)
    await chat(b, '/ally Atlas', () => allied(sim, 1, 2))
    await match.advance(15)
    for (const pair of [[a, b], [b, a]]) assert.equal(pair[0].replica.world.alive(mcvs[pair[1].player - 1]), true)
    for (const outside of [c, d]) {
      assert.equal(outside.replica.world.alive(mcvs[0]), false)
      assert.equal(outside.replica.world.alive(mcvs[1]), false)
    }
    assert.equal(allied(sim, 3, 4), false)
    assert.equal(allied(sim, 1, 3), false)
  })

  await check('Публичный чат и личное сообщение', async () => {
    await chat(c, 'check-public', () => clients.every(client => saw(client, 'check-public')))
    await chat(a, '/msg Borey check-private', () => saw(a, 'check-private') && saw(b, 'check-private'))
    await match.advance(4)
    assert.equal(saw(c, 'check-private') || saw(d, 'check-private'), false)
  })

  await check('Подарок кредитов разрешён союзнику', async () => {
    const before = clients.map(client => creditsOf(sim, client.player))
    await chat(a, '/give Borey 75', () => saw(b, 'giveGot'))
    assert.equal(creditsOf(sim, 1), before[0] - 75)
    assert.equal(creditsOf(sim, 2), before[1] + 75)
    await chat(a, '/give Cygnus 75', () => saw(a, 'giveNoAlly'))
    assert.equal(creditsOf(sim, 3), before[2])
    await match.advance(10)
    assert.equal(creditsOf(b.replica, 2), creditsOf(sim, 2))
  })

  await orders(clients.map((client, i) => [client, { type: 'deploy', unit: mcvs[i] }] as const), 200)
  const cores = clients.map(client => {
    const core = owned(client.replica, client.player, 'command')
    assert.ok(core, `${client.name}: главного здания нет`)
    return core
  })
  await check('Все четыре базы развернулись и произвели строителя и грузовик', async () => {
    await orders(clients.flatMap((client, i) => [
      [client, { type: 'produce', producer: cores[i], unit: 'builder' }],
      [client, { type: 'produce', producer: cores[i], unit: 'truck' }],
    ] as const), 480)
    for (const client of clients) {
      unit(client.replica, client.player, 'builder')
      unit(client.replica, client.player, 'truck')
      assert.equal(client.replica.world.get(cores[client.player - 1], Producer)?.queue.length, 0)
    }
  })
  await check('Отмена выпуска, точка сбора и сворачивание MCV', async () => {
    const core = cores[3]
    const at = pos(d.replica, core)
    await orders([
      [d, { type: 'rally', building: core, x: at.x + 4, y: at.y + 1 }],
      [d, { type: 'produce', producer: core, unit: 'builder' }],
    ], 15)
    assert.ok(d.replica.world.get(core, Producer)?.queue.length)
    await orders([[d, { type: 'cancelProduction', producer: core }]], 30)
    assert.equal(d.replica.world.get(core, Producer)?.queue.length, 0)
    await orders([[d, { type: 'pack', building: core }]], 200)
    const mcv = unit(d.replica, 4, 'mcv')
    await orders([[d, { type: 'deploy', unit: mcv }], [d, { type: 'cancelDeploy', unit: mcv }]], 20)
    assert.equal(unit(d.replica, 4, 'mcv'), mcv)
    // Упаковка ставит машину в центр прежнего основания.
    await orders([[d, { type: 'deploy', unit: mcv, x: at.x, y: at.y }]], 240)
    const replaced = owned(d.replica, 4, 'command')
    assert.ok(replaced)
    cores[3] = replaced
  })
  const builders = clients.map(client => unit(client.replica, client.player, 'builder'))
  await check('Четыре игрока строят и включают энергетику', async () => {
    await orders(clients.map((client, i) => [client, {
      type: 'build', building: 'generator', ...buildAt(client, 'generator', pos(client.replica, cores[i])), builders: [builders[i]],
    }] as const), 480)
    for (const client of clients) assert.ok(owned(client.replica, client.player, 'generator'))
  })

  await check('Союзная метка видна только двум игрокам', async () => {
    const markers = clients.map(client => [...client.replica.world.query(Mark)].length)
    await orders([[a, { type: 'ping', x: 0, y: 0 }]], 5)
    assert.deepEqual(clients.map((client, i) => [...client.replica.world.query(Mark)].length - markers[i]), [1, 1, 0, 0])
  })

  // Подготовка поздних механик в том же матче. Дальше действия по-прежнему идут через WebSocket.
  console.log(JSON.stringify({ setup: 'Подготовленные районы для поздних механик', tick: sim.time.tick }))
  flat(-80, -22, 86, 34)
  for (const client of clients) addCredits(sim, client.player, 30000)
  const [extraCore, powerA, portA, portA2, fuelA, shelfA, blocksA] = district(1, -70, -9, ['command', 'generator', 'spaceport', 'spaceport', 'fuelTank', 'metalYard', 'blockYard'])
  const [extraCoreB, , , shelfB] = district(2, 20, -9, ['command', 'generator', 'spaceport', 'metalYard'])
  const [coreC, powerC, labC, refineryC, yardC] = district(3, -17, 15, ['command', 'generator', 'lab', 'smelter', 'metalYard'])
  const mineAt = { x: -26, y: 17 }
  const miningTruck = spawnUnit(sim, 'truck', 3, -21, 21)
  const builderC = spawnUnit(sim, 'builder', 3, -23, 18)
  addDeposit(sim, { ...mineAt, kind: 'metal', reserve: 500 })
  const tank = spawnUnit(sim, 'tank', 1, -63, -13)
  put(world.get(fuelA, Inventory)!, 'fuel', 30)
  put(world.get(shelfA, Inventory)!, 'metal', 30)
  await match.advance(25)

  await check('Чужим юнитом нельзя командовать, подарок союзнику переносит владение', async () => {
    const origin = { ...pos(sim, tank) }
    await orders([[c, { type: 'move', units: [tank], x: -55, y: -15 }]], 8)
    assert.deepEqual(pos(sim, tank), origin)
    await orders([[a, { type: 'gift', units: [tank], to: d.player }]], 8)
    assert.equal(world.get(tank, Owner)?.player, a.player)
    await orders([[a, { type: 'gift', units: [tank], to: b.player }]], 20)
    for (const view of [a, b]) assert.equal(view.replica.world.get(tank, Owner)?.player, b.player)
    const goal = { x: -56, y: -14 }
    await orders([[b, { type: 'move', units: [tank], ...goal }]], 18)
    assert.ok(a.replica.world.has(tank, Path) && b.replica.world.has(tank, Path))
    assert.equal(c.replica.world.alive(tank) || d.replica.world.alive(tank), false)
    await orders([[b, { type: 'stop', units: [tank] }]], 10)
  })

  await check('Добыча, подвоз руды и технологическая очередь', async () => {
    assert.ok(hasResearch(sim, 3, 'prospecting'))
    await orders([[c, { type: 'build', building: 'mine', ...mineAt, builders: [builderC] }]], 400)
    let mine: Entity | undefined
    for (const [id, building, at] of world.query(Building, Position)) {
      if (building.type === 'mine' && at.x === mineAt.x && at.y === mineAt.y) mine = id
    }
    assert.ok(mine, 'Шахта не построилась')
    await orders([
      [c, { type: 'work', building: refineryC, on: false }],
      [c, { type: 'order', units: [miningTruck], ...mineAt }],
      [c, { type: 'research', topic: 'metalOre' }],
    ], 80)
    assert.equal(world.get(miningTruck, Hauler)?.mine, mine)
    assert.ok(planOf(sim, 3).includes('metalOre'))
    await match.advance(120)
    const waitsAtMine = world.get(miningTruck, Hauler)?.to === -1 && stock(sim, mine, 'metalOre') > 0
    await orders([[c, { type: 'order', units: [miningTruck], ...pos(c.replica, labC) }]], 20)
    assert.equal(world.get(miningTruck, Hauler)?.supply, labC)
    await match.advance(1400)
    assert.ok(hasResearch(c.replica, 3, 'metalOre'), JSON.stringify({
      mine: stock(sim, mine, 'metalOre'), lab: stock(sim, labC, 'metalOre'), refinery: stock(sim, refineryC, 'metalOre'),
      truck: world.get(miningTruck, Hauler), queue: planOf(sim, 3),
    }))
    await orders([[c, { type: 'work', building: refineryC, on: true }], [c, { type: 'order', units: [miningTruck], ...mineAt }]], 900)
    assert.ok(stock(c.replica, yardC, 'metal') + stock(c.replica, refineryC, 'metal') > 0)
    return `Привязанный к шахте грузовик ждал переработчика: ${waitsAtMine}. Приказ на лабораторию доставил руду. Металл в сети: ${stock(c.replica, yardC, 'metal') + stock(c.replica, refineryC, 'metal')}`
  })

  await check('Управление постройкой и энергией', async () => {
    await orders([[c, { type: 'work', building: labC, on: false }]], 45)
    assert.ok(world.has(labC, Off), 'Хост не выключил лабораторию')
    assert.ok(c.replica.world.has(labC, Off))
    await orders([[c, { type: 'work', building: labC, on: true }]], 45)
    assert.equal(world.has(labC, Off), false, 'Хост не включил лабораторию')
    assert.equal(c.replica.world.has(labC, Off), false, 'Включённая на хосте лаборатория осталась выключенной в реплике')
    assert.equal(networkOf(sim, labC), networkOf(sim, powerC))
  })

  await check('Корабль везёт деньги и металл союзнику', async () => {
    const balance = creditsOf(sim, 2)
    const before = stock(sim, shelfA, 'metal')
    await orders([[a, { type: 'ferry', port: portA, to: b.player, credits: 80, goods: { metal: 5 } }]], 15)
    assert.ok(a.replica.world.has(portA, Transfer), 'Корабль не отправился')
    assert.equal(stock(sim, shelfA, 'metal'), before - 5)
    assert.equal(c.replica.world.has(portA, Transfer), false)
    await match.advance(500)
    assert.equal(world.has(portA, Transfer), false)
    assert.ok(creditsOf(sim, 2) >= balance + 80)
    return `Получатель ${b.name}, +80 кредитов. Основная база: ${cores[1]}; склад испытательного района: ${shelfB}.`
  })

  await check('Две заявки на один запас топлива не останавливают обе продажи', async () => {
    const balance = creditsOf(sim, 1)
    await orders([
      [a, { type: 'sell', port: portA, resource: 'fuel', amount: 30 }],
      [a, { type: 'sell', port: portA2, resource: 'fuel', amount: 30 }],
    ], 1600)
    for (const port of [portA, portA2]) {
      assert.equal(world.get(port, Trade), undefined)
      assert.ok(stock(sim, port, 'fuel') < 1e-6)
    }
    assert.ok(stock(sim, fuelA, 'fuel') < 1e-6)
    assert.ok(creditsOf(sim, 1) > balance)
  })

  await check('Разведка и бой двух независимых противников', async () => {
    const attacker = spawnUnit(sim, 'buggy', 3, 6, 24)
    const target = spawnUnit(sim, 'truck', 4, 10, 24)
    assert.equal(c.replica.world.alive(target), false)
    await match.advance(12)
    assert.ok(c.replica.world.alive(target))
    assert.equal(a.replica.world.alive(target) || b.replica.world.alive(target), false)
    const at = pos(c.replica, target)
    const hp = world.get(target, Health)!.value
    await orders([[c, { type: 'order', units: [attacker], x: at.x, y: at.y }]], 110)
    assert.ok(!world.alive(target) || world.get(target, Health)!.value < hp)
    assert.ok(!d.replica.world.alive(target) || d.replica.world.get(target, Health)!.value < hp)
  })

  for (const client of clients) grantResearch(sim, client.player)
  await match.advance(15)

  await check('Улучшение, отмена и ремонт электростанции', async () => {
    const builder = spawnUnit(sim, 'builder', 1, -64, -5)
    put(world.get(blocksA, Inventory)!, 'blocks', 40)
    await match.advance(12)
    await orders([[a, { type: 'upgrade', building: powerA, builders: [builder] }]], 12)
    assert.ok(a.replica.world.has(powerA, Upgrade))
    await orders([[a, { type: 'cancelUpgrade', building: powerA }]], 25)
    assert.equal(a.replica.world.has(powerA, Upgrade), false)
    assert.equal(stock(sim, blocksA, 'blocks'), 40)
    await orders([[a, { type: 'upgrade', building: powerA, builders: [builder] }]], 400)
    assert.equal(a.replica.world.get(powerA, Building)?.level, 2)
    world.set(powerA, Health, { value: 0.8 })
    await orders([[a, { type: 'order', units: [builder], ...pos(sim, powerA) }]], 240)
    assert.ok(a.replica.world.get(powerA, Health)!.value > 0.8)
  })

  await check('Стена и ворота, открытие союзнику и закрытие перед противником', async () => {
    const builder = spawnUnit(sim, 'builder', 1, -75, 4)
    const wall = { x: -76, y: 3 }
    const gate = { x: -75, y: 3 }
    await match.advance(10)
    await orders([
      [a, { type: 'walls', tiles: [wall.x, wall.y], builders: [builder] }],
      [a, { type: 'walls', tiles: [gate.x, gate.y], builders: [builder], gate: true }],
    ], 250)
    const id = sim.occupancy.at(gate.x, gate.y)
    assert.ok(id && !world.has(id, Site) && isOpenGate(a.replica, id), 'Ворота не готовы или не открыты')
    assert.ok(sim.occupancy.at(wall.x, wall.y))
    const visitor = spawnUnit(sim, 'infantry', 2, -74, 5)
    await match.advance(20)
    assert.ok(isOpenGate(b.replica, id))
    spawnUnit(sim, 'truck', 4, -78, 4)
    await match.advance(20)
    assert.equal(isOpenGate(a.replica, id), false)
    assert.equal(isOpenGate(b.replica, id), false)
    await orders([[b, { type: 'scuttle', units: [visitor] }]], 10)
  })

  await check('Отмена стройки и ввод в сеть наземных и подземных труб', async () => {
    const builder = spawnUnit(sim, 'builder', 1, -70, -3)
    await match.advance(12)
    await orders([[a, { type: 'build', building: 'generator', x: -72, y: -7, builders: [] }]], 5)
    const site = siteAt(sim, -72, -7)
    assert.ok(site)
    await orders([[a, { type: 'cancelBuild', site }]], 20)
    assert.equal(world.alive(site), false)
    await orders([[a, { type: 'pipes', tiles: [-70, -5, -69, -5], builders: [builder] }]], 320)
    const pipe = sim.occupancy.at(-70, -5)
    assert.ok(pipe)
    assert.equal(a.replica.world.get(pipe, Building)?.type, 'pipe')
    await orders([[a, { type: 'wells', tiles: [-72, -5, -75, -5], builders: [builder] }]], 600)
    const one = sim.occupancy.at(-72, -5)
    const two = sim.occupancy.at(-75, -5)
    assert.ok(one && two && a.replica.world.has(one, Building) && b.replica.world.has(two, Building))
    assert.equal(networkOf(sim, one), networkOf(sim, two))
  })

  await check('Земляные работы и изменение карты в союзной реплике', async () => {
    const x = -76
    const y = -2
    paint(sim, x, y, 3, { terrain: Terrain.Mountain }, 'game')
    const builder = spawnUnit(sim, 'builder', 1, -73, 1)
    await match.advance(25)
    assert.ok(peakOf(a.replica.land, x, y))
    await orders([[a, { type: 'dig', kind: 'peak', tiles: [x, y], builders: [builder] }]], 750)
    assert.equal(peakOf(sim.land, x, y), null)
    assert.equal(peakOf(a.replica.land, x, y), null)
    assert.equal(peakOf(b.replica.land, x, y), null)
  })

  await check('Орбитальная закупка и выдача оплаченного груза', async () => {
    const count = () => {
      let total = 0
      for (const [id, inventory] of world.query(Inventory)) {
        if (world.get(id, Owner)?.player === 1 || world.has(id, Drop)) total += amountOf(inventory, 'silicon')
      }
      return total
    }
    const before = count()
    await orders([[a, { type: 'buy', port: portA, resource: 'silicon', amount: 5 }]], 20)
    assert.equal(a.replica.world.get(portA, Trade)?.buy, true)
    await match.advance(550)
    assert.equal(a.replica.world.has(portA, Trade), false)
    assert.ok(count() >= before + 5)
  })

  await check('Фундамент, дорога и разбор покрытия доходят до союзника', async () => {
    const builder = spawnUnit(sim, 'builder', 1, -72, -3)
    const x = -69
    const y = -4
    await match.advance(15)
    await orders([[a, { type: 'pave', kind: 'foundation', tiles: [x, y], builders: [builder] }]], 220)
    assert.ok(isPaved(a.replica, 'foundation', x, y))
    assert.ok(isPaved(b.replica, 'foundation', x, y))
    assert.equal(isPaved(c.replica, 'foundation', x, y) || isPaved(d.replica, 'foundation', x, y), false)
    await orders([[a, { type: 'pave', kind: 'road', tiles: [x, y], builders: [builder] }]], 220)
    assert.ok(isPaved(b.replica, 'road', x, y))
    await orders([[a, { type: 'unpave', tiles: [x, y], builders: [builder] }]], 220)
    assert.equal(isPaved(a.replica, 'road', x, y) || isPaved(b.replica, 'road', x, y), false)
  })

  await check('Ручной рейс, фильтр, маршрут и заявка склада', async () => {
    const truck = spawnUnit(sim, 'truck', 2, 19, -4)
    const destination = placeBuilding(world, 'metalYard', 32, -2, 2)
    const station = placeBuilding(world, 'requestStation', 36, -2, 2)
    put(world.get(shelfB, Inventory)!, 'metal', 18)
    await match.advance(15)
    const before = stock(sim, destination, 'metal')
    await orders([[b, { type: 'carry', units: [truck], from: shelfB, to: destination, resource: 'metal', amount: 8 }]], 500)
    assert.ok(stock(b.replica, destination, 'metal') >= before + 8)
    await orders([
      [b, { type: 'route', units: [truck], stops: [shelfB, destination] }],
      [b, { type: 'filter', units: [truck], goods: ['metal'] }],
      [b, { type: 'want', buildings: [station], resource: 'metal', amount: 4 }],
      [b, { type: 'reserve', buildings: [destination], amount: 2 }],
    ], 15)
    assert.deepEqual(b.replica.world.get(truck, Hauler)?.route, [shelfB, destination])
    assert.deepEqual(b.replica.world.get(truck, Hauler)?.filter, ['metal'])
    assert.equal(b.replica.world.get(destination, Inventory)?.reserve, 2)
    assert.equal(c.replica.world.has(truck, Hauler), false)
  })

  await check('Грузовик перестраивает подъезд к складу после перекрытия выбранной точки', async () => {
    const destination = placeBuilding(world, 'metalYard', 64, 15, 2)
    const truck = spawnUnit(sim, 'truck', 2, 54, 15)
    put(world.get(truck, Inventory)!, 'metal', 8)
    await match.advance(12)
    await orders([[b, { type: 'carry', units: [truck], from: -1, to: destination, resource: 'metal', amount: 8 }]], 2)
    const first = world.get(truck, Path)
    assert.ok(first?.interaction)
    assert.ok(b.replica.world.has(truck, Path))
    const { goalX, goalY } = first
    // Участок меняется после назначения рейса, пока грузовик едет к выбранной стороне склада.
    placeBuilding(world, 'wall', goalX, goalY, 2)
    let rerouted = false
    for (let ticks = 0; ticks < 260 && stock(sim, destination, 'metal') < 8; ticks += 5) {
      await match.advance(5)
      const path = world.get(truck, Path)
      if (path?.interaction && (path.goalX !== goalX || path.goalY !== goalY)) rerouted = true
    }
    assert.ok(rerouted)
    assert.equal(stock(sim, destination, 'metal'), 8)
    assert.equal(stock(b.replica, destination, 'metal'), 8)
  })

  await check('Патруль, смена стойки и остановка', async () => {
    const patrol = spawnUnit(sim, 'infantry', 4, 74, 25)
    await match.advance(12)
    await orders([[d, { type: 'stance', units: [patrol], stance: 'passive' }]], 12)
    assert.equal(world.get(patrol, Tactics)?.stance, 'passive')
    for (let ticks = 0; ticks < 20 && d.replica.world.get(patrol, Tactics)?.stance !== 'passive'; ticks++) {
      await match.advance(1)
    }
    assert.equal(d.replica.world.get(patrol, Tactics)?.stance, 'passive')
    await orders([[d, { type: 'patrol', units: [patrol], points: [80, 25, 80, 29] }]], 40)
    assert.ok(d.replica.world.has(patrol, Path))
    await orders([[d, { type: 'stop', units: [patrol] }]], 20)
    assert.equal(d.replica.world.has(patrol, Path), false)
  })

  await check('Подготовка пуска, отмена, предупреждение четырём игрокам и перехват', async () => {
    const [, , , silo, rods, parts] = district(1, -74, -18, ['command', 'generator', 'generator', 'silo', 'rodRack', 'partsLocker'])
    const [, , interceptor] = district(4, 48, -17, ['command', 'generator', 'interceptor'])
    put(world.get(rods, Inventory)!, 'rods', 20)
    put(world.get(parts, Inventory)!, 'parts', 10)
    world.set(interceptor, Interceptor, { missiles: 1 })
    await match.advance(15)
    await orders([[a, { type: 'warhead', silo }]], 3800)
    assert.ok(a.replica.world.get(silo, Silo)?.ready, 'Боеголовка не собралась')
    const at = pos(sim, interceptor)
    await orders([[a, { type: 'launch', silo, ...at }]], 30)
    await orders([[a, { type: 'abortLaunch', silo }]], 20)
    assert.equal(a.replica.world.get(silo, Silo)?.start, -1)
    const health = world.get(interceptor, Health)?.value
    await orders([[a, { type: 'launch', silo, ...at }]], 630)
    for (const client of clients) assert.ok([...client.replica.world.query(Missile)].length, `${client.name}: не получил ракету`)
    for (let i = 0; i < 10 && ![...world.query(Chaser)].length; i++) await match.advance(40)
    assert.ok([...world.query(Chaser)].length || world.get(interceptor, Interceptor)?.missiles === 0)
    await match.advance(600)
    assert.equal([...world.query(Missile)].length, 0)
    assert.equal(world.get(interceptor, Health)?.value, health)
  })

  let allyClient = b
  await check('Сохранение и переподключение при действующем союзе', async () => {
    const saved = match.host.save()
    const dir = await mkdtemp(join(tmpdir(), 'kharos-multiplayer-'))
    try {
      const file = join(dir, 'match.kharos')
      await createWorldWriter(file)(saved)
      const loaded = await loadWorld(file)
      assert.ok(loaded)
      assert.deepEqual(loaded.state.players, saved.players)
      assert.equal(Object.keys(loaded.state.players).length, 4)
      const restored = createSim(loaded.state.sim)
      try {
        assert.equal(restored.time.tick, sim.time.tick)
        assert.ok(allied(restored, 1, 2))
        assert.ok(restored.world.has(cores[3], Building))
      } finally { restored.destroy() }
    } finally { await rm(dir, { recursive: true, force: true }) }
    const token = b.id
    await b.leave()
    await until('Хост не закрыл подключение', () => match.host.peers === 3)
    await match.advance(15)
    assert.equal(a.replica.players.find(player => player.player === 2)?.online, false)
    const again = await match.join('Borey', token)
    await match.advance(15)
    assert.equal(again.player, b.player)
    assert.equal(again.id, token)
    assert.ok(again.replica.world.has(cores[1], Building) && again.replica.world.has(cores[0], Building))
    allyClient = again
  })

  await check('Выход из союза убирает живой обзор, встречный союз возвращает его', async () => {
    await chat(allyClient, '/unally', () => !allied(sim, 1, 2))
    await match.advance(30)
    assert.ok(a.replica.world.has(cores[1], Ghost))
    assert.equal(a.replica.vision.seesEntity(1, cores[1]), false)
    await chat(a, '/ally Borey', () => saw(allyClient, 'allyAsked'))
    await chat(allyClient, '/ally Atlas', () => allied(sim, 1, 2))
    await match.advance(30)
    assert.ok(a.replica.world.has(cores[1], Building))
    assert.equal(a.replica.world.has(cores[1], Ghost), false)
  })

  await check('Сдача и возрождение четвёртого игрока, остальные остаются в партии', async () => {
    await orders([[d, { type: 'surrender' }]], 850)
    assert.ok(isDefeated(d.replica, d.player))
    assert.equal(match.host.peers, 4)
    for (const id of [extraCore, extraCoreB, coreC]) assert.ok(world.has(id, Building))
    d.message({ type: 'respawn' })
    await until('Возрождение не выдало стартовый отряд', () => !isDefeated(sim, d.player))
    await match.advance(20)
    unit(d.replica, d.player, 'mcv')
    assert.ok(allied(sim, a.player, b.player))
    assert.equal(c.replica.time.tick, sim.time.tick)
  })

  await check('Новый сервер узнаёт все четыре сохранённых подключения', async () => {
    const saved = match.host.save()
    const restored = createSim(saved.sim)
    const next = network(restored, saved)
    try {
      for (const client of clients) {
        const returning = await next.join(client.name, client.id)
        assert.equal(returning.player, client.player)
        assert.equal(returning.id, client.id)
      }
      await next.advance(15)
      assert.equal(next.host.peers, 4)
      assert.ok(allied(restored, 1, 2))
      assert.equal(allied(restored, 3, 4), false)
      assert.ok(owned(restored, 1, 'command'))
      unit(restored, 4, 'mcv')
    } finally { await next.close() }
  })
} finally {
  await match.close()
  console.log(JSON.stringify({ total: results.length, passed: results.filter(result => result.status === 'pass').length, tick: sim.time.tick }))
}
if (results.some(result => result.status === 'fail')) process.exitCode = 1
