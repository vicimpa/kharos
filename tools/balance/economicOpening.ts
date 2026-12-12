import type { Entity } from '@kharos/engine/ecs'
import { type Sim, TICKS_PER_SECOND, createSim } from '@kharos/sim'
import { BUILDINGS, type BuildingType, canBuild, canPlace, freeCredits } from '@kharos/sim/base'
import { Building, Builds, Owner, Position, Site, Trade, Unit } from '@kharos/sim/components'
import {
  RESOURCE_SPECS, REWARDS, type Topic, canSell, creditsOf, economyOf, exchangeLack, hasResearch, isTrigger, networkOf, rewardsOf, stockOf, topicsBefore,
} from '@kharos/sim/economy'
import { TRUCK_CAPACITY, pipeRoute } from '@kharos/sim/logistics'
import { type DepositSpot, depositIn, tilesAround } from '@kharos/sim/terrain'
import { UNITS, type UnitType, spawnStartingUnits } from '@kharos/sim/units'
import { clock, printTable, round } from './report'
import { TICK, countBuildings, newSim, rectOf, rectsApart, spotNear } from './scenario'

/** Состояние разгона: что уже построено и кто свободен. */
interface Opening {
  mcv: Entity
  core?: Entity
  plant?: Entity
  port?: Entity
  builders: Entity[]
}

/** Сколько юнитов этого вида у игрока. */
function countUnits(sim: Sim, type: UnitType) {
  let count = 0
  for (const [, unit, owner] of sim.world.query(Unit, Owner)) if (owner.player === 1 && unit.type === type) count++
  return count
}

/** Шаг разгона: что игрок делает, когда на это хватает денег. */
interface Step {
  title: string
  /** Сколько кредитов нужно, чтобы шаг начался. */
  cost: number
  run: (sim: Sim, opening: Opening) => boolean
  done: (sim: Sim, opening: Opening) => boolean
}

/** Свободный строитель: не занят стройкой. */
const freeBuilder = (sim: Sim, opening: Opening) => opening.builders.find((builder) => !sim.world.has(builder, Builds))

/** Порядок разгона: от разворота MCV до биржи на собственных компонентах. */
function makeSteps(sim: Sim, core: { x: number; y: number }, deposit: DepositSpot): Step[] {
  const mine = rectOf('mine', deposit.x, deposit.y)
  const silicon = nearestDeposit(sim, core, 'silicon')
  const kharite = nearestDeposit(sim, core, 'kharite')
  const extraMetal = nearestDeposit(sim, core, 'metal', deposit)
  /**
   * Шаг стройки: место ищется в момент, когда до шага дошли деньги, — соседние здания уже стоят.
   * Кроме шахты, все здания ставятся в стороне от месторождения: займи они его, шахту будет не поставить.
   */
  const build = (title: string, type: BuildingType, count: number, x: number, y: number): Step => ({
    title,
    cost: BUILDINGS[type].cost,
    run(sim, opening) {
      const builder = freeBuilder(sim, opening)
      if (builder === undefined) return false
      const suit = (tx: number, ty: number) =>
        canBuild(sim, 1, type, tx, ty) && (type === 'mine' || rectsApart(rectOf(type, tx, ty), mine, 1))
      const tile = spotNear(x, y, suit, 20)
      if (!tile) return false
      sim.send(1, { type: 'build', building: type, x: tile.x, y: tile.y, builders: [builder] })
      return true
    },
    // Заложено: дальше к площадке тянут трубу, по ней придут материалы стройки.
    done: (sim) => countBuildings(sim, 1, type, true) >= count,
  })
  /** Готово: здание достроено. */
  const ready = (title: string, type: BuildingType, count: number): Step => ({
    title,
    cost: 0,
    run: () => true,
    done: (sim) => countBuildings(sim, 1, type) >= count,
  })
  /**
   * Подключение трубой: каждое здание этого вида, готовое или заложенное, — к сети главного здания. Труба — протяжкой, как игрок:
   * трасса от основания до ближайшей своей сети (pipeRoute), заказ — командой «pipes».
   */
  const connect = (type: BuildingType): Step => {
    const loose = (sim: Sim, opening: Opening) => {
      const home = opening.core === undefined ? undefined : networkOf(sim, opening.core)
      for (const [entity, building, owner] of sim.world.query(Building, Owner)) {
        if (owner.player === 1 && building.type === type && networkOf(sim, entity) !== home) return entity
      }
      return undefined
    }
    return {
      title: `труба к зданию «${type}»`,
      cost: 0,
      run(sim, opening) {
        const entity = loose(sim, opening)
        const builder = freeBuilder(sim, opening)
        if (entity === undefined || builder === undefined || opening.core === undefined) return entity === undefined
        const home = networkOf(sim, opening.core)
        const position = sim.world.get(entity, Position)!
        const tiles = pipeRoute(sim, 1, position.x, position.y, BUILDINGS[type].width, BUILDINGS[type].height, (zone) => zone === home)
        if (!tiles?.length) return false
        sim.send(1, { type: 'pipes', tiles, builders: [builder] })
        return true
      },
      done: (sim, opening) => loose(sim, opening) === undefined,
    }
  }
  const produce = (title: string, unit: UnitType, count: number): Step => ({
    title,
    cost: UNITS[unit].cost * count,
    run(sim, opening) {
      if (opening.core === undefined) return false
      for (let i = countUnits(sim, unit); i < count; i++) sim.send(1, { type: 'produce', producer: opening.core, unit })
      return true
    },
    done: (sim) => countUnits(sim, unit) >= count,
  })
  /** Тема исследования: игрок ставит её в очередь, лаборатории ведут её сами; готово — когда тема изучена. */
  const research = (topic: Topic): Step => ({
    title: `исследовано: ${topic}`,
    cost: 0,
    run(sim) {
      // Открытия (наука, месторождение в обзоре) засчитываются сами и на тик позже события: до них тему не поставить,
      // как не поставит её и игрок — в окне исследований она ещё красная.
      if (!topicsBefore(topic).every(before => !isTrigger(before) || hasResearch(sim, 1, before))) return false
      sim.send(1, { type: 'research', topic })
      return true
    },
    done: (sim) => hasResearch(sim, 1, topic),
  })
  const construct = (name: string, type: BuildingType, x: number, y: number, count = 1) =>
    [build(`заложено: ${name}`, type, count, x, y), ready(name, type, count)]
  return [
    {
      title: 'разворот MCV',
      cost: 0,
      run(sim, opening) {
        sim.send(1, { type: 'deploy', unit: opening.mcv })
        return true
      },
      done: (_sim, opening) => opening.core !== undefined,
    },
    // Строителей в стартовом наборе нет: их заказывают в развёрнутом главном здании.
    produce('строители', 'builder', 2),
    // Электростанция у главного здания: энергия общая на зону, трубы ей не нужны — да их ещё и не исследовали.
    ...construct('электростанция', 'generator', core.x + 5, core.y - 4),
    ...construct('генератор материи', 'matter', core.x + 2, core.y - 4),
    ...construct('шахта', 'mine', deposit.x, deposit.y),
    // До плавки и исследования труб первый грузовик возит руду в лабораторию и переработку.
    produce('грузовик', 'truck', 1),
    ...construct('лаборатория', 'lab', core.x - 4, core.y - 4),
    research('metalOre'),
    ...construct('переработка', 'smelter', core.x + 5, core.y + 4),
    ...construct('хранилище', 'metalYard', core.x + 4, core.y + 7),
    // Космопорт вывел бы первую электростанцию из строя перегрузкой.
    ...construct('вторая электростанция', 'generator', core.x - 5, core.y - 4, 2),
    ...construct('космопорт', 'spaceport', core.x + 8, core.y + 4),
    research('pipes'),
    connect('mine'),
    connect('smelter'),
    connect('metalYard'),
    connect('spaceport'),
    ...construct('второй генератор материи', 'matter', core.x - 2, core.y - 4, 2),
    // Руду с дальних шахт возят грузовики. Переработка и завод компонентов стоят у порта.
    produce('четыре грузовика', 'truck', 4),
    ...construct('третья электростанция', 'generator', core.x - 6, core.y + 4, 3),
    ...construct('четвёртая электростанция', 'generator', core.x - 6, core.y + 7, 4),
    ...construct('шахта кремния', 'mine', silicon.x, silicon.y, 2),
    research('siliconOre'),
    ...construct('переработка кремния', 'siliconWorks', core.x - 5, core.y + 3),
    ...construct('склад кремния', 'siliconStore', core.x - 3, core.y + 4),
    ...construct('шахта харита', 'mine', kharite.x, kharite.y, 3),
    research('khariteOre'),
    ...construct('обогатитель', 'enricher', core.x - 4, core.y + 6),
    ...construct('склад харита', 'khariteVault', core.x - 2, core.y + 6),
    research('blocks'),
    research('parts'),
    ...construct('завод компонентов', 'partsPlant', core.x - 1, core.y + 6),
    ...construct('шкаф компонентов', 'partsLocker', core.x + 1, core.y + 6),
    {
      title: 'включён завод компонентов',
      cost: 0,
      run(sim, opening) {
        if (opening.plant === undefined) return false
        sim.send(1, { type: 'work', building: opening.plant, on: true })
        return true
      },
      done: () => true,
    },
    // Первую залежь к открытию биржи вырабатываем почти целиком.
    ...construct('вторая шахта металла', 'mine', extraMetal.x, extraMetal.y, 4),
    research('exchange'),
    ...construct('биржа', 'exchange', core.x + 8, core.y + 8),
  ]
}

/** Обновляет, что уже построено и кто свободен. */
function refresh(sim: Sim, opening: Opening) {
  for (const [entity, building, owner] of sim.world.query(Building, Owner)) {
    if (owner.player !== 1 || sim.world.has(entity, Site)) continue
    if (building.type === 'command') opening.core = entity
    if (building.type === 'partsPlant') opening.plant = entity
    if (building.type === 'spaceport') opening.port = entity
  }
  opening.builders = []
  for (const [entity, unit, owner] of sim.world.query(Unit, Owner)) {
    if (owner.player !== 1) continue
    if (unit.type === 'builder') opening.builders.push(entity)
  }
}

/** Стартовая точка разгона: месторождение металла и место под главное здание рядом. */
function startSpot(sim: Sim) {
  for (const cell of tilesAround(0, 0, 6)) {
    const spot = depositIn(sim, cell.x, cell.y)
    if (!spot || spot.kind !== 'metal') continue
    // Главное здание не строят: его разворачивает MCV на своё место, поэтому проверяется только место.
    // От месторождения оно стоит в стороне: займи оно его, шахту будет не поставить.
    const suit = (x: number, y: number) => canPlace(sim, 'command', x, y, 2) && rectsApart(rectOf('command', x, y), rectOf('mine', spot.x, spot.y), 1)
    const core = spotNear(spot.x + 1, spot.y + 1, suit, 12)
    if (core) return { spot, core }
  }
  throw new Error('Не нашлось места под старт у месторождения металла')
}

/** Русские имена наград: в таблице наград они названы по-английски, игроку они знакомы по-русски. */
const REWARD_NAMES: Record<string, string> = {
  deploy: 'разворот MCV', unit: 'первый юнит', generator: 'электростанция',
  matter: 'генератор материи', mine: 'шахта', metalYard: 'хранилище', sale: 'первая продажа',
}

// Стенд знает расположение залежей. Открытия игрок получает обычным путём при постройке шахт.
function nearestDeposit(sim: Sim, core: { x: number; y: number }, kind: 'metal' | 'silicon' | 'kharite', skip?: DepositSpot) {
  let nearest: DepositSpot | undefined
  let distance = Infinity
  for (const cell of tilesAround(0, 0, 9)) {
    const spot = depositIn(sim, cell.x, cell.y)
    if (spot?.kind !== kind || (spot.x === skip?.x && spot.y === skip.y)) continue
    const gap = Math.hypot(spot.x - core.x, spot.y - core.y)
    if (gap < distance) {
      nearest = spot
      distance = gap
    }
  }
  if (!nearest) throw new Error(`Не нашлось месторождения ${kind}`)
  return nearest
}

/** В тик выплаты порт может принять новый заказ. Проверяем рейс до шага. */
function payment(sim: Sim, port: Entity) {
  const order = sim.world.get(port, Trade)
  return order?.left === 1 ? order.wanted : 0
}

function manualSale(sim: Sim, port: Entity, keep: number) {
  if (!canSell(sim, 1, port)) return
  const amount = Math.floor(stockOf(sim, 1).items.metal ?? 0) - keep
  if (amount >= TRUCK_CAPACITY) sim.send(1, { type: 'sell', port, resource: 'metal', amount })
}

/** 4. Разгон настоящими командами. Автоматизацию сравниваем с момента ввода биржи на общей базе. */
export function printOpening() {
  const sim = newSim()
  const start = startSpot(sim)
  const center = { x: start.core.x + 1, y: start.core.y + 1 }
  // Стартовый набор настоящего игрока: MCV, бойцы и кредиты — MCV встаёт на место главного здания.
  const units = spawnStartingUnits(sim, 1, center.x, center.y)
  const mcv = units.find((unit) => sim.world.get(unit, Unit)?.type === 'mcv')!
  const position = sim.world.get(mcv, Position)!
  Object.assign(position, { x: center.x, y: center.y })
  const opening: Opening = { mcv, builders: [] }
  const steps = makeSteps(sim, center, start.spot)

  const limit = 1800
  const events: { time: number; text: string }[] = []
  const curve: (string | number)[][] = []
  const known = new Set(rewardsOf(sim, 1))
  let index = 0
  let started = false
  let sold = 0
  let minuteIncome = 0

  for (let tick = 0; tick < Math.round(limit / TICK); tick++) {
    const time = (tick + 1) * TICK
    // Первую партию продаём целиком. Затем держим запас металла для исследований и стройки.
    const port = opening.port
    if (port !== undefined && index < steps.length) manualSale(sim, port, sold ? 150 : 0)
    const step = steps[index]
    // Стройку закладывают на свободные кредиты: за вычетом обещанного начатым, см. freeCredits.
    if (step && !started && freeCredits(sim, 1) >= step.cost && step.run(sim, opening)) {
      started = true
    }
    const landing = port === undefined ? 0 : payment(sim, port)
    sim.advance(TICK)
    refresh(sim, opening)
    // Учитываем работающую базу и выплаченные продажи без разовых наград и расходов на стройку.
    minuteIncome += economyOf(sim, 1).income * TICK + landing * RESOURCE_SPECS.metal.price
    if (landing && !sold) events.push({ time, text: 'первая продажа металла' })
    sold += landing
    for (const key of rewardsOf(sim, 1)) {
      if (known.has(key)) continue
      known.add(key)
      const amount = REWARDS[key as keyof typeof REWARDS] ?? 0
      events.push({ time, text: `награда: ${REWARD_NAMES[key] ?? key} +${amount}` })
    }
    if (step && started && step.done(sim, opening)) {
      events.push({ time, text: step.title })
      index++
      started = false
    }
    if ((tick + 1) % (60 * TICKS_PER_SECOND) === 0) {
      curve.push([clock(time), creditsOf(sim, 1), round(minuteIncome / 60, 1), sold, Math.floor(stockOf(sim, 1).items.metal ?? 0)])
      minuteIncome = 0
    }
    if (index === steps.length && port !== undefined && canSell(sim, 1, port)) break
  }

  const port = opening.port
  if (!sold || index < steps.length || port === undefined || !canSell(sim, 1, port) || exchangeLack(sim, port)) {
    sim.destroy()
    throw new Error(`Старт остановился на шаге «${steps[index]?.title ?? 'продажа через биржу'}»`)
  }
  console.log('\nРазгон базы от стартового набора до биржи')
  for (const event of events) console.log(`  ${clock(event.time).padStart(5)}  ${event.text}`)
  printTable(['минута', 'кредиты', 'доход/с', 'продано', 'металл'], curve)
  const snapshot = sim.save()
  sim.destroy()
  console.log('\nТри минуты с одной базы после постройки биржи. Вручную продаём от одного кузова, оставляя 50.')
  printTable(['режим', 'выручка¹', 'рейсы', 'продано', 'кредиты', 'металл'],
    [undefined, 0, 50, 100].map(keep => compareSales(snapshot, port, keep)))
  console.log('  ¹ Время от начала сравнения до первой выплаты за металл.')
}

function compareSales(snapshot: ReturnType<Sim['save']>, port: Entity, keep?: number) {
  const sim = createSim(snapshot)
  if (keep !== undefined) sim.send(1, { type: 'autoSale', port, resource: 'metal', keep })
  let first = 0
  let sales = 0
  let sold = 0
  for (let tick = 1; tick <= 180 * TICKS_PER_SECOND; tick++) {
    if (keep === undefined) manualSale(sim, port, 50)
    const landing = payment(sim, port)
    sim.advance(TICK)
    if (landing) {
      first ||= tick * TICK
      sales++
      sold += landing
    }
  }
  const credits = creditsOf(sim, 1)
  const metal = Math.floor(stockOf(sim, 1).items.metal ?? 0)
  sim.destroy()
  const mode = keep === undefined ? 'вручную' : `оставлять ${keep}`
  if (!sales) throw new Error(`Нет выплаты за металл в режиме «${mode}»`)
  return [mode, clock(first), sales, sold, credits, metal]
}
