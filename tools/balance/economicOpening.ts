import type { Entity } from '@kharos/engine/ecs'
import { type Sim, TICKS_PER_SECOND } from '@kharos/sim'
import { BUILDINGS, type BuildingType, canBuild, canPlace, freeCredits } from '@kharos/sim/base'
import { Building, Builds, Owner, Position, Site, Trade, Unit } from '@kharos/sim/components'
import {
  REWARDS, type Topic, canSell, creditsOf, hasResearch, isTrigger, networkOf, rewardsOf, stockOf, topicsBefore,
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
  mine?: Entity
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

/** Порядок разгона: типовой старт игрока — от разворота MCV до второго генератора материи. */
function makeSteps(opening: Opening, core: { x: number; y: number }, deposit: DepositSpot): Step[] {
  const mine = rectOf('mine', deposit.x, deposit.y)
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
  return [
    {
      title: 'разворот MCV',
      cost: 0,
      run(sim) {
        sim.send(1, { type: 'deploy', unit: opening.mcv })
        return true
      },
      done: (_sim, opening) => opening.core !== undefined,
    },
    // Строителей в стартовом наборе нет: их заказывают в развёрнутом главном здании.
    produce('строители', 'builder', 2),
    // Электростанция у главного здания: энергия общая на зону, трубы ей не нужны — да их ещё и не исследовали.
    build('заложено: электростанция', 'generator', 1, core.x + 5, core.y - 4),
    ready('электростанция', 'generator', 1),
    build('заложено: генератор материи', 'matter', 1, core.x + 2, core.y - 4),
    ready('генератор материи', 'matter', 1),
    build('заложено: шахта', 'mine', 1, deposit.x, deposit.y),
    ready('шахта', 'mine', 1),
    // До плавки и исследования труб первый грузовик возит руду в лабораторию и переработку.
    produce('грузовик', 'truck', 1),
    build('заложено: лаборатория', 'lab', 1, core.x - 4, core.y - 4),
    ready('лаборатория', 'lab', 1),
    research('metalOre'),
    build('заложено: переработка', 'smelter', 1, core.x + 5, core.y + 4),
    ready('переработка', 'smelter', 1),
    build('заложено: хранилище', 'metalYard', 1, core.x + 4, core.y + 7),
    ready('хранилище', 'metalYard', 1),
    // Космопорт вывел бы первую электростанцию из строя перегрузкой.
    build('заложено: вторая электростанция', 'generator', 2, core.x - 5, core.y - 4),
    ready('вторая электростанция', 'generator', 2),
    build('заложено: космопорт', 'spaceport', 1, core.x + 8, core.y + 4),
    ready('космопорт', 'spaceport', 1),
    research('pipes'),
    connect('mine'),
    connect('smelter'),
    connect('metalYard'),
    connect('spaceport'),
    build('заложено: второй генератор материи', 'matter', 2, core.x - 2, core.y - 4),
    ready('второй генератор материи', 'matter', 2),
  ]
}

/** Обновляет, что уже построено и кто свободен. */
function refresh(sim: Sim, opening: Opening) {
  for (const [entity, building, owner] of sim.world.query(Building, Owner)) {
    if (owner.player !== 1 || sim.world.has(entity, Site)) continue
    if (building.type === 'command') opening.core = entity
    if (building.type === 'mine') opening.mine = entity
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
  matter: 'генератор материи', mine: 'шахта', metalYard: 'хранилище',
}

/** 4. Разгон настоящими командами: от разворота MCV до второго генератора материи. */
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
  const steps = makeSteps(opening, center, start.spot)

  const limit = 600
  const events: { time: number; text: string }[] = []
  const curve: (string | number)[][] = []
  const known = new Set(rewardsOf(sim, 1))
  let index = 0
  let started = false
  let sales = 0
  let minute = creditsOf(sim, 1)
  let minuteRewards = 0
  let minuteSpend = 0

  for (let tick = 0; tick < Math.round(limit / TICK); tick++) {
    const time = tick * TICK
    // Продажа: игрок держит заявку открытой, как только есть что везти.
    const port = opening.port
    if (port !== undefined && canSell(sim, 1, port)) {
      const stock = Math.floor(stockOf(sim, 1).items.metal ?? 0)
      if (stock >= TRUCK_CAPACITY) sim.send(1, { type: 'sell', port, resource: 'metal', amount: stock })
    }
    const step = steps[index]
    // Стройку закладывают на свободные кредиты: за вычетом обещанного начатым, см. freeCredits.
    if (step && !started && freeCredits(sim, 1) >= step.cost && step.run(sim, opening)) {
      started = true
      minuteSpend += step.cost
    }
    const ordered = port !== undefined && sim.world.has(port, Trade)
    sim.advance(TICK)
    refresh(sim, opening)
    // Корабль улетел: заявка пропала, кредиты начислены.
    if (ordered && !sim.world.has(port!, Trade)) {
      sales++
      if (sales === 1) events.push({ time, text: 'первая продажа металла' })
    }
    // Награды за вехи — это тоже доход, но разовый: в доходе на графике их не считаем.
    for (const key of rewardsOf(sim, 1)) {
      if (known.has(key)) continue
      known.add(key)
      const amount = REWARDS[key as keyof typeof REWARDS] ?? 0
      minuteRewards += amount
      events.push({ time, text: `награда: ${REWARD_NAMES[key] ?? key} +${amount}` })
    }
    if (step && started && step.done(sim, opening)) {
      events.push({ time, text: step.title })
      index++
      started = false
    }
    if ((tick + 1) % TICKS_PER_SECOND === 0) {
      const second = (tick + 1) / TICKS_PER_SECOND
      const credits = creditsOf(sim, 1)
      if (second % 60 === 0) {
        // Доход — это всё, что пришло не от разовых наград: продажи и пассивка, за вычетом потраченного.
        const income = (credits - minute - minuteRewards + minuteSpend) / 60
        curve.push([clock(second), credits, round(income, 1), Math.floor(stockOf(sim, 1).items.metal ?? 0)])
        minute = credits
        minuteRewards = 0
        minuteSpend = 0
      }
    }
  }

  events.sort((a, b) => a.time - b.time)
  console.log('\nРазгон настоящими командами: от стартового набора до второго генератора материи')
  for (const event of events) console.log(`  ${clock(event.time).padStart(5)}  ${event.text}`)
  if (index < steps.length) console.log(`  застряли на шаге «${steps[index].title}»: не хватило места, денег или строителя`)
  printTable(['минута', 'кредиты', 'доход/с', 'металл'], curve)
  console.log(`  продаж за прогон: ${sales}; доход/с — продажи и пассивка, без разовых наград за вехи`)
  sim.destroy()
  if (index < steps.length || !sales) throw new Error('Экономический сценарий не дошёл до второго генератора и первой продажи')
}
