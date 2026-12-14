import { configuredWorkers } from '@kharos/server/workers'
import assert from 'node:assert/strict'
import { batchLand, DEFAULT_CONFIG, setTile, Terrain } from '@kharos/engine/terrain'
import { ridgeTile } from './ridge'
import type { Entity } from '@kharos/engine/ecs'
import { createWorldWriter, loadWorld } from '@kharos/server/worldFile'
import { createSim } from '@kharos/sim'
import { BUILDINGS, type BuildingSpec, type BuildingType, canBuild } from '@kharos/sim/base'
import { interceptorLack, warheadLack } from '@kharos/sim/combat'
import { Building, Chaser, Drop, Flight, Hauler, Interceptor, Missile, Owner, Position, Shield, Silo, Site } from '@kharos/sim/components'
import { type Topic, networkOf } from '@kharos/sim/economy'
import { pipeRoute, salvagePlan } from '@kharos/sim/logistics'
import type { PlayerCommand } from '@kharos/sim/orders'
import { allied, isDefeated } from '@kharos/sim/players'
import { DEPOSIT_KINDS, type DepositSpot, addDeposit } from '@kharos/sim/terrain'
import { recallable, spawnStartingUnits, unitSpec } from '@kharos/sim/units'
import { battleStats } from './battleStats'
import { campaignBase, type BaseSite, type CampaignBase } from './campaignBase'
import { battleOrders, fightersOf, muster, setRally } from './campaignBattle'
import { network, until } from './network'
import { tickProfile } from './tickProfile'

const names = ['Atlas', 'Borey', 'Cygnus', 'Delta']
const mode = process.argv[2]
const resume = process.env.KHAROS_CAMPAIGN_RESUME
const saved = resume ? (await loadWorld(resume))?.state : undefined
if (resume && !saved) throw new Error(`Нет сохранения кампании: ${resume}`)
if ((mode === '--war' || mode === '--strategic' || mode === '--replay') && !saved) throw new Error('Для этой фазы нужно сохранение укреплённых баз')
const profile = process.env.KHAROS_CAMPAIGN_PROFILE ? tickProfile() : undefined
const sim = createSim(saved?.sim ?? { generator: { ...DEFAULT_CONFIG, blank: true }, size: 192, rules: { protection: 0 } }, { ...profile?.hooks, rows: configuredWorkers() })
profile?.attach(sim)
const { time, world } = sim
const report = (event: string, data: object) => console.log(JSON.stringify({ event, seconds: Math.round(time.tick * time.step), ...data }))
const tokens = names.map(name => `campaign-${name}`)
const ordersPath = process.env.KHAROS_CAMPAIGN_ORDERS
interface RecordedBattle {
  orders: { tick: number; player: number; command: PlayerCommand }[]
  end: number
  checksum: string
}
const orders: RecordedBattle['orders'] = []

if (!saved) batchLand(sim.land, () => {
  for (let y = -96; y < 96; y++) for (let x = -96; x < 96; x++) {
    const ridge = y >= -4 && y < 4 && Math.abs(x) > 9 && Math.abs(x) < 33
    const swamp = Math.abs(y) < 13 && Math.abs(x) > 62 && Math.abs(x) < 80
    if (ridge) ridgeTile(sim.land, x, y)
    else setTile(sim.land, x, y, { terrain: swamp ? Terrain.Swamp : Terrain.Rock, tier: 0, cliff: false, biome: 0 })
  }
})

const veins: ReadonlyArray<readonly [DepositSpot['kind'], number, number]> = [
  ['metal', -8, 4], ['metal', 8, 4], ['metal', -11, -6], ['metal', 11, -6], ['silicon', -4, -10],
  ['silicon', 4, -10], ['fuel', -7, 9], ['fuel', 7, 9], ['kharite', -13, 0], ['uranium', 13, 0], ['lithium', 0, -13],
]
// На карте есть только залежи и стандартные стартовые юниты. Ни построек, ни готовых материалов.
const sites: BaseSite[] = [[-46, -52], [46, -52], [-46, 52], [46, 52]].map(([x, y], i) => {
  const front = y < 0 ? 1 : -1
  const deposits = veins.map(([kind, dx, dy]) => ({ kind, x: x + dx, y: y + dy * front, reserve: DEPOSIT_KINDS[kind].max }))
  if (!saved) {
    for (const deposit of deposits) addDeposit(sim, deposit)
    spawnStartingUnits(sim, i + 1, x, y)
  }
  return { x, y, front, deposits }
})
const match = network(sim, saved ?? {
  players: Object.fromEntries(tokens.map((token, i) => [token, i + 1])),
  names: Object.fromEntries(names.map((name, i) => [i + 1, name])),
}, {
  replicationPhase: profile?.replicationPhase,
  onCommand(player, command) {
    if (ordersPath && mode === '--war') orders.push({ tick: time.tick, player, command })
  },
})
const stats = battleStats(sim, match, names, name => report('поражение', { player: name }), profile?.sample)
const bases: CampaignBase[] = []

const parallel = <T>(action: (base: CampaignBase, index: number) => Promise<T>) => Promise.all(bases.map(action))
const tick = (seconds: number) => match.advance(Math.round(seconds / time.step))

async function stage(label: string, action: (base: CampaignBase, index: number) => Promise<boolean>, limit = 600, participants = bases) {
  const start = time.tick
  for (let elapsed = 0; elapsed <= limit; elapsed += 5) {
    const complete = await Promise.all(participants.map(action))
    if (complete.every(Boolean)) {
      report(label, { duration: Math.round((time.tick - start) * time.step) })
      return
    }
    if (elapsed % 10 === 0) await parallel(base => base.trade())
    if (elapsed > 0 && elapsed % 180 === 0) {
      report('длительный этап', { label, elapsed, complete, fighters: bases.map(base => fightersOf(base).length) })
    }
    await tick(5)
  }
  report('этап не завершён', { label, bases: bases.map(base => base.summary()) })
  throw new Error(label)
}

function construction(type: BuildingType, count = 1, dx = 0, dy = 0, participants = bases) {
  const spec: BuildingSpec = BUILDINGS[type]
  return stage(`строительство: ${type} × ${count}`, async base => {
    if (base.ready(type).length >= count) return true
    if ((spec.power ?? 0) < 0) {
      const power = base.power()
      // Учитываем полную нагрузку. Просадка генераторов уменьшает выработку ещё до их разрушения.
      const needed = power.peak + -spec.power! * (spec.crowding ? power.crowd + 1 : 1)
      if (power.produced < needed + 3) {
        await base.build('generator', base.ready('generator').length + 1,
          { ...base.site, x: base.site.x + 7, y: base.site.y - 5 * base.site.front })
        return false
      }
    }
    return base.build(type, count, { ...base.site, x: base.site.x + dx, y: base.site.y + dy * base.site.front })
  }, 600, participants)
}
const science = (topic: Topic, participants = bases) => stage(`исследование: ${topic}`, base => base.study(topic), 600, participants)
async function mine(index: number) {
  await stage(`шахта: ${sites[0].deposits[index].kind} (${index + 1})`, base => {
    const at = base.site.deposits[index]
    return base.build('mine', 1, { ...base.site, ...at }, true)
  })
}

async function develop() {
  await parallel(async base => {
    const mcv = base.units().find(unit => unit.type === 'mcv')!
    await base.send({ type: 'deploy', unit: mcv.id })
  })
  await tick(10)
  assert.ok(bases.every(base => base.ready('command').length === 1))
  await parallel(base => base.send({
    type: 'rally', building: base.ready('command')[0], x: base.site.x, y: base.site.y + base.site.front * 6,
  }))
  await stage('наём строителей', base => base.staff('builder', 2))
  await construction('generator', 1, 4, -3)
  await construction('matter', 1, 1, -3)
  await construction('lab', 1, -5, -4)
  await stage('первые грузовики', base => base.staff('truck', 2))
  await mine(0)
  await science('metalOre')
  await construction('smelter', 1, -7, 1)
  await construction('metalYard', 1, -5, 1)
  await construction('generator', 2, 5, -4)
  await construction('spaceport', 1, 4, 1)
  await construction('matter', 2, -3, -5)
  await stage('строительные бригады', base => base.staff('builder', 5))
  await stage('парк грузовиков', base => base.staff('truck', 10))
  await mine(1)
  await mine(2)
  await mine(3)
  await construction('smelter', 3, 5, 3)
  await construction('generator', 4, 6, -6)
  await construction('matter', 3, -3, -5)
  await construction('lab', 2, -4, -7)
  await mine(4)
  await mine(5)
  await mine(6)
  await mine(7)
  await mine(8)
  await mine(9)
  await mine(10)
  await science('siliconOre')
  await construction('siliconWorks', 2, -2, -9)
  await construction('siliconStore', 1, 1, -9)
  await science('fuelOre')
  await construction('distillery', 2, 3, 8)
  await construction('fuelTank', 1, 0, 7)
  await construction('generator', 6, 8, -8)
  await science('ammo')
  await construction('ammoPlant', 1, -3, 4)
  await construction('ammoBunker', 2, 2, 4)
  await parallel(base => base.work('ammoPlant', true))
  await science('blocks')
  await construction('blockPlant', 2, -3, -7)
  await construction('blockYard', 2, -3, -4)
  await parallel(base => base.work('blockPlant', true))
  await science('khariteOre')
  await construction('enricher', 1, -11, 1)
  await construction('khariteVault', 1, -10, -1)
  await science('parts')
  await construction('partsPlant', 1, -7, -7)
  await construction('partsLocker', 2, -7, -5)
  await parallel(base => base.work('partsPlant', true))
  await science('radar')
  await construction('radar', 1, 0, 3)
  await science('vehicles')
  await construction('factory', 3, 3, -8)
  await science('rockets')
  await science('flamer')
  await construction('barracks', 3, -7, 5)
  await science('batteries')
  await science('kerosene')
  await construction('batteryPlant', 1, 0, -8)
  await construction('kerosenePlant', 1, 2, 8)
  await construction('fuelPad', 1, 7, 3)
  await parallel(base => base.work('batteryPlant', true))
  await parallel(base => base.work('kerosenePlant', true))
  await science('gunship')
  await science('bombing')
  await construction('airfield', 2, 7, 5)
  await science('siege')
  await science('shields')
  await science('repair')
  await science('gates')
  report('экономики', { bases: bases.map(base => base.summary()) })
}

async function fortify() {
  await construction('spaceport', 2, -3, 5)
  await construction('repairStation', 2, 0, 7)
  await construction('supplyDepot', 2, 6, 9)
  await construction('turret', 4, -7, 14)
  await construction('rocketTurret', 4, 6, 14)
  await construction('cannonTurret', 4, 0, 14)
  await construction('laserTurret', 2, 0, 11)
  await construction('shieldGenerator', 2, 0, 10)
  const line = (base: CampaignBase) => {
    const { x, y, front } = base.site
    const tiles = []
    for (let dx = -14; dx <= 14; dx++) {
      if (Math.abs(dx) === 7) continue
      tiles.push(x + dx, y + front * 21)
    }
    return tiles
  }
  await stage('стены укрепрайонов', async base => {
    if (base.ready('wall').length >= line(base).length / 2) return true
    const tiles = line(base)
    const open = []
    for (let i = 0; i < tiles.length; i += 2) if (canBuild(base.view, base.player, 'wall', tiles[i], tiles[i + 1])) {
      open.push(tiles[i], tiles[i + 1])
    }
    const workers = base.builders()
    if (open.length && workers.length) await base.send({ type: 'walls', tiles: open, builders: workers })
    return false
  })
  for (const dx of [-7, 7]) {
    await stage(`ворота ${dx}`, base => base.build('gate', 1,
      { ...base.site, x: base.site.x + dx, y: base.site.y + base.site.front * 21 }, true))
  }
  await stage('полевые авиамастерские', base => base.staff('airTender', 1))
  await parallel(setRally)
  await stage('крупные армии четырёх игроков', base => muster(base), 1500)
  report('армии и оборона', { forces: bases.map(base => ({ fighters: fightersOf(base).length, ...base.summary() })) })
}

function connectStock(base: CampaignBase, anchor: Entity, type: BuildingType) {
  return stage(`трубы к складу ${type}`, async () => {
    const { view, player } = base
    const { world } = view
    const home = networkOf(view, anchor)
    if (!home) return false
    const sources = base.ready(type)
    if (sources.some(id => networkOf(view, id) === home)) return true
    for (const [, pending, owner] of world.query(Site, Owner)) if (owner.player === player && pending.type === 'pipe') return false
    const workers = base.builders()
    if (!workers.length) return false
    const pathFrom = (id: Entity) => {
      const { x, y } = world.get(id, Position)!
      const { width, height } = BUILDINGS[world.get(id, Building)!.type]
      return pipeRoute(view, player, x, y, width, height, zone => zone === home)
    }
    let path = sources.map(pathFrom).find(route => !!route?.length)
    if (!path) {
      const target = world.get(sources[0], Position)!
      const via = Array.from(world.query(Building, Owner, Position), ([id, b, owner, p]) => ({ id, b, owner: owner.player, x: p.x, y: p.y }))
        .filter(at => at.owner === player && at.b.type !== 'pipe' && !world.has(at.id, Site) && networkOf(view, at.id) !== home)
        .sort((a, b) => Math.hypot(a.x - target.x, a.y - target.y) - Math.hypot(b.x - target.x, b.y - target.y))
      for (const { id } of via) {
        path = pathFrom(id)
        if (path?.length) break
      }
    }
    if (path?.length) await base.send({ type: 'pipes', tiles: path, builders: workers })
    return false
  }, 300, [base])
}

async function nuclearDefense() {
  const [, defender, attacker] = bases
  for (const base of [attacker, defender]) {
    const units = fightersOf(base).map(unit => unit.id)
    if (units.length) await base.send({ type: 'move', units, x: base.site.x + 25, y: base.site.y + 2 * base.site.front })
  }
  await tick(28)
  await science('uraniumOre', [attacker])
  await construction('uraniumMill', 1, 11, -1, [attacker])
  await construction('uraniumCask', 1, 10, -1, [attacker])
  await science('rods', [attacker])
  await construction('rodPlant', 1, 9, -8, [attacker])
  await construction('rodRack', 1, 9, -6, [attacker])
  await attacker.work('rodPlant', true)
  await science('warheads', [attacker])
  await construction('interceptor', 1, 0, 7, [defender])
  await construction('silo', 1, 8, -8, [attacker])
  const silo = attacker.ready('silo')[0]
  const battery = defender.ready('interceptor')[0]
  await science('pipes', [attacker, defender])
  await connectStock(attacker, silo, 'rodRack')
  await connectStock(attacker, silo, 'partsLocker')
  await connectStock(defender, battery, 'partsLocker')
  await connectStock(defender, battery, 'fuelTank')
  await stage('сборка боеголовки и перехватчика', async base => {
    if (base === defender) {
      const state = base.view.world.get(battery, Interceptor)
      if (state?.missiles) return true
      if (base.view.time.tick % 1200 < 100) report('снабжение перехвата', { state, lack: interceptorLack(base.view, battery) })
      return false
    }
    const stock = base.view.world.get(silo, Silo)
    if (stock?.ready) return true
    const lack = warheadLack(base.view, base.player, silo)
    if (!lack) await base.send({ type: 'warhead', silo })
    else if (base.view.time.tick % 1200 < 100) report('снабжение ракетной шахты', { state: stock, lack })
    return false
  }, 900, [defender, attacker])
  await attacker.send({ type: 'launch', silo, x: defender.site.x, y: defender.site.y })
  let intercepted = false
  let launched = false
  for (let elapsed = 0; elapsed < 90; elapsed += 0.5) {
    await tick(0.5)
    if (world.count(Missile)) launched = true
    if (world.count(Chaser)) intercepted = true
    if (intercepted && !world.count(Missile)) break
  }
  assert.ok(launched && intercepted && !world.count(Missile), 'Пуск не был перехвачен')
  assert.ok(defender.ready('command').length, 'Штаб цели уничтожен')
  report('ядерная угроза и перехват', { launch: attacker.name, interceptor: defender.name, launched, intercepted })
}

async function war() {
  const [a, b, c, d] = bases
  const { push } = battleOrders()
  const bytesBefore = match.receivedBytes
  stats.sample()
  const shields = new Set<number>()
  const sampleShields = () => {
    for (const [id, shield] of world.query(Shield)) if (shield.hit >= 0) shields.add(id)
  }
  const ready = (base: CampaignBase) => !isDefeated(sim, base.player)
  await parallel(async base => {
    const units = fightersOf(base).map(unit => unit.id)
    await base.send({ type: 'stance', units, stance: base === a ? 'defensive' : 'aggressive' })
  })
  await parallel((base, i) => push(base, bases[(i + 2) % 4], { x: base.site.x, y: base.site.front * 15 }, ['scout']))
  // Оставляем снабжение под прикрытием стен. На открытом месте первые разведчики срывали подвоз.
  await parallel(async base => {
    const units = base.units().filter(unit => unit.type === 'airTender').map(unit => unit.id)
    if (!units.length) return
    // Две базы выделяют отдельный грузовик, две оставляют заявки свободному парку.
    const truck = base.units().find(unit => unit.type === 'truck')
    if (truck && base.player % 2 === 0) await base.send({ type: 'serve', units: [truck.id], buildings: units })
    await base.send({ type: 'move', units, x: base.site.x + 4, y: base.site.y + base.site.front * 17 })
  })
  await stats.advance(10)
  await parallel(async base => {
    const low = base.units().filter(unit => {
      const capacity = unitSpec(unit.type).flight?.seconds
      const flight = base.view.world.get(unit.id, Flight)
      return capacity && flight && flight.seconds < capacity * 0.75
    })
    const units = recallable(base.view, base.player, low.map(unit => unit.id))
    if (units.length) await base.send({ type: 'recall', units })
  })
  await stats.advance(10)
  await a.send({ type: 'ping', x: c.site.x, y: 25 })
  const collecting = new Set<number>()
  let rearAssault = false
  for (let round = 0; round < 105 && (ready(c) || ready(d)); round++) {
    assert.ok(ready(a) || ready(b), 'Союз потерял обе базы')
    const enemy = ready(c) ? c : d
    if (enemy === d && !rearAssault) {
      rearAssault = true
      report('обход укрепрайона Delta', { forces: [a, b].map(base => fightersOf(base).length) })
      await Promise.all([a, b].filter(ready).map(async (base, i) => {
        const units = fightersOf(base).map(unit => unit.id)
        if (!units.length) return
        await base.send({ type: 'stance', units, stance: 'hold' })
        await base.send({ type: 'move', units, x: -10 + i * 6, y: 76 + i * 6 })
        await base.send({ type: 'move', units, x: 27 + i * 11, y: 75 + i * 7, queue: true })
      }))
      await stats.advance(72)
      await Promise.all([a, b].filter(ready).map(async base => {
        const units = fightersOf(base).map(unit => unit.id)
        if (units.length) await base.send({ type: 'stance', units, stance: 'aggressive' })
      }))
    }
    // Первую минуту союз отражает атаку у своих баз. Затем обе армии идут к одной цели с разных сторон.
    if (round >= 5) {
      if (ready(a)) await push(a, enemy, { x: enemy.site.x - 19, y: rearAssault ? 75 : 21 })
      if (ready(b)) await push(b, enemy, rearAssault ? { x: 38, y: 82 } : { x: enemy.site.x + 20, y: 24 })
    }
    if (ready(c)) await push(c, ready(a) ? a : b, { x: -47, y: -21 })
    if (ready(d) && round % 5 < 3) await push(d, ready(b) ? b : a, { x: 45, y: -15 })
    await parallel(async base => {
      if (!ready(base)) return
      await base.trade()
      // Один свободный грузовик на базу. Выбор района только по реплике своего игрока.
      if (round >= 3 && !collecting.has(base.player)) {
        const truck = base.units().find(({ id, type }) => {
          const job = base.view.world.get(id, Hauler)
          return type === 'truck' && job && !job.serve.length && !job.route.length && !job.order &&
            job.mine === -1 && job.supply === -1 && job.from === -1 && job.to === -1
        })
        if (truck) {
          let count = 0
          let best
          for (const [, drop, { x, y }] of base.view.world.query(Drop, Position)) {
            if (!drop.expires || Math.hypot(base.site.x - x, base.site.y - y) > 36) continue
            const { piles } = salvagePlan(base.view, base.player, [truck.id], x, y)
            if (piles.length <= count) continue
            count = piles.length
            best = { x, y }
          }
          if (best) {
            await base.send({ type: 'salvage', units: [truck.id], ...best })
            collecting.add(base.player)
          }
        }
      }
      if (round % 2 === 0) await muster(base, true)
    })
    await stats.advance(12)
    sampleShields()
    if (round % 4 === 0) report('ход войны', {
      forces: bases.map(base => ({ name: base.name, fighters: fightersOf(base).length, headquarters: base.ready('command').length })),
      losses: stats.deaths,
    })
  }
  report('итог кампании', {
    defeats: stats.defeats, forces: bases.map(base => ({ fighters: fightersOf(base).length, ...base.summary() })),
    orders: bases.map(base => base.sent), losses: stats.losses, production: stats.production, shieldHits: shields.size,
    fourClientBytes: match.receivedBytes - bytesBefore, ...stats.summary(),
  })
  if (profile) report('профиль', profile.summary())
  assert.deepEqual(Object.keys(stats.defeats).sort(), ['Cygnus', 'Delta'], 'Условия победы союза не выполнены')
  assert.ok(allied(sim, 1, 2))
  assert.ok(shields.size > 0, 'Оборонительные щиты не получили попаданий')
  for (const base of bases) {
    assert.ok(base.view.chat.filter(line => Array.isArray(line.text) && line.text[0] === 'defeated').length >= 2)
  }
  if (ordersPath && mode === '--war') {
    await Bun.write(ordersPath, JSON.stringify({ orders, end: time.tick, checksum: checksum() } satisfies RecordedBattle))
  }
}

const checksum = () => Bun.CryptoHasher.hash('sha256', JSON.stringify(sim.save()), 'hex')

async function replay() {
  assert.ok(ordersPath, 'Нужна запись приказов KHAROS_CAMPAIGN_ORDERS')
  const battle = await Bun.file(ordersPath).json() as RecordedBattle
  stats.sample()
  for (const { tick, player, command } of battle.orders) {
    if (tick > time.tick) await stats.advance((tick - time.tick) * time.step)
    assert.equal(time.tick, tick)
    await bases[player - 1].client.command(command)
  }
  await stats.advance((battle.end - time.tick) * time.step)
  const hash = checksum()
  report('повтор', { orders: battle.orders.length, checksum: hash, defeats: stats.defeats, ...stats.summary() })
  if (profile) report('профиль', profile.summary())
  assert.equal(hash, battle.checksum, 'Повтор приказов изменил состояние мира')
}

try {
  for (let i = 0; i < names.length; i++) bases.push(campaignBase(await match.join(names[i], tokens[i]), sites[i]))
  const [a, b] = bases
  assert.deepEqual(bases.map(base => base.player), [1, 2, 3, 4])
  assert.equal(new Set(bases.map(base => base.client.id)).size, 4)
  assert.equal(match.host.peers, 4)
  if (!saved) {
    await tick(1)
    a.client.message({ type: 'chat', text: '/ally Borey' })
    b.client.message({ type: 'chat', text: '/ally Atlas' })
    await until('Atlas и Borey не заключили союз', () => allied(sim, 1, 2))
    await develop()
    if (process.env.KHAROS_CAMPAIGN_SAVE) await createWorldWriter(process.env.KHAROS_CAMPAIGN_SAVE)(match.host.save())
  }
  if (mode === '--replay') await replay()
  else if (mode === '--strategic') await nuclearDefense()
  else if (mode !== '--develop') {
    if (mode !== '--war') await fortify()
    if (process.env.KHAROS_CAMPAIGN_DEPTH_SAVE) await createWorldWriter(process.env.KHAROS_CAMPAIGN_DEPTH_SAVE)(match.host.save())
    await war()
  }
} finally {
  await match.close()
}
