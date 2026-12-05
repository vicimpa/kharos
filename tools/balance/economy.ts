/**
 * Раздел «economy»: рудник, производство и разгон.
 *
 *   1. Потолок по описаниям: сколько даёт шахта, во что обходится линия и когда она окупается.
 *   2. Замер живой линии в симуляции: шахта, переработка, хранилище и космопорт на одной сети труб и продажа —
 *      сколько кредитов в секунду выходит на самом деле, с доставкой по трубам и полётом корабля.
 *   3. Производство: сколько кредитов и материалов в секунду тратит здание и сколько линий его кормят.
 *   4. Разгон настоящими командами: типовой порядок нового игрока от стартового набора — разворот MCV, строители,
 *      лаборатория и первые темы, линия металла и космопорт — до второго генератора материи: когда появляются первые
 *      деньги и на что их хватает.
 *
 * Раздел отвечает на главный вопрос стабилизации: сколько линий добычи кормит одну производственную.
 */
import { type Sim, TICKS_PER_SECOND } from '@kharos/sim'
import { BUILDINGS, BUILDING_TYPES, buildingSpec, placeBuilding } from '@kharos/sim/base'
import { TURRETS, type TurretSpec, WEAPONS, type WeaponSpec } from '@kharos/sim/combat'
import { Inventory, Trade } from '@kharos/sim/components'
import {
  type Amounts, PRODUCTS, PRODUCT_SPECS, REFINE_RATE, RESOURCE_SPECS, type Resource, amountOf, canSell,
  creditsOf, cycleSeconds, economyOf, entriesOf, isProduct, productSpec, recipeOf, stockOf, totalOf,
} from '@kharos/sim/economy'
import { TRUCK_CAPACITY, connectAll } from '@kharos/sim/logistics'
import { DEPOSIT_KINDS, DEPOSIT_TYPES, depositIn, tilesAround } from '@kharos/sim/terrain'
import { unitSpec } from '@kharos/sim/units'
import type { Entity } from '@kharos/engine/ecs'
import { clock, printTable, round } from './report'
import { TICK, countBuildings, newSim, placeNearMine } from './scenario'
import { printOpening } from './economicOpening'

/** Цена линии добычи: шахта на месторождении и переработка, которая делает из руды товар. Трубы — отдельно, по длине. */
const LINE_COST = BUILDINGS.mine.cost + BUILDINGS.smelter.cost

/** 1. Потолок по описаниям: добыча месторождения, цена продажи, окупаемость линии и сколько шахт кормит завод. */
function printLineMath() {
  console.log('\nДобыча и продажа: потолок по описаниям, без дороги и полёта корабля')
  printTable(
    ['ресурс', 'добыча/с', 'цена', 'выручка/с', 'шахт на завод', 'окупаемость', 'запас'],
    DEPOSIT_TYPES.map((kind) => {
      const { rate, min, max } = DEPOSIT_KINDS[kind]
      const revenue = rate * RESOURCE_SPECS[kind].price
      return [
        kind, round(rate, 1), RESOURCE_SPECS[kind].price, round(revenue, 1), round(REFINE_RATE / rate, 1),
        `${Math.round(LINE_COST / revenue)} с`, `${min}–${max}`,
      ]
    }),
  )
  console.log(`  линия — шахта (${BUILDINGS.mine.cost}) и переработка (${BUILDINGS.smelter.cost}) = ${LINE_COST} кр; трубы — ${BUILDINGS.pipe.cost} кр за тайл сверх того`)
  console.log(`  переработка принимает ${REFINE_RATE} руды/с: столько шахт она держит; вторая шахта на том же заводе — ${BUILDINGS.mine.cost} кр`)
  console.log('  запас — сколько даёт одно месторождение')
}

/** Рудник в симуляции: шахта, переработка, база рядом и космопорт — всё на одной сети труб. */
interface Mine {
  sim: Sim
  port: Entity
  /** Сколько тайлов трубы ушло на то, чтобы связать рудник в одну сеть. */
  pipes: number
}

/**
 * База у ближайшего к началу мира месторождения металла: всё готовое — меряется поток, а не стройка.
 * Энергии две электростанции — на переработку, космопорт и генератор материи. Грузовиков нет: внутри сети
 * руду и металл носят трубы.
 */
function mineScene(): Mine {
  const sim = newSim()
  for (const cell of tilesAround(0, 0, 6)) {
    const spot = depositIn(sim, cell.x, cell.y)
    if (!spot || spot.kind !== 'metal') continue
    placeBuilding(sim.world, 'mine', spot.x, spot.y, 1)
    const cx = spot.x + 1
    const cy = spot.y + 1
    const core = placeNearMine(sim, spot, 'command', cx + 7, cy, 1)
    const silo = placeNearMine(sim, spot, 'metalYard', cx + 4, cy + 6, 1)
    const refinery = placeNearMine(sim, spot, 'smelter', cx + 4, cy - 4, 1)
    const port = placeNearMine(sim, spot, 'spaceport', cx + 8, cy + 5, 1)
    const generator = placeNearMine(sim, spot, 'generator', cx + 6, cy - 5, 1)
    const generator2 = placeNearMine(sim, spot, 'generator', cx + 8, cy - 5, 1)
    const matter = placeNearMine(sim, spot, 'matter', cx + 3, cy - 5, 1)
    if (!core || !silo || !refinery || !port || !generator || !generator2 || !matter) {
      sim.destroy()
      continue
    }
    connectAll(sim, 1)
    return { sim, port, pipes: countBuildings(sim, 1, 'pipe') }
  }
  throw new Error('Не нашлось места под рудник у месторождения металла')
}

/**
 * Гоняет рудник time секунд, держа заявку на продажу металла открытой, как это делает игрок.
 * Возвращает, на какой секунде пришла первая продажа: 0 — не дождались. Продажа — это когда у космопорта
 * пропадает заявка: корабль улетел и кредиты начислены.
 */
function runMine(scene: Mine, time: number, firstSale = 0) {
  const { sim, port } = scene
  let sale = firstSale
  for (let second = 0; second < time; second++) {
    for (let tick = 0; tick < TICKS_PER_SECOND; tick++) {
      if (canSell(sim, 1, port)) {
        const stock = Math.floor(stockOf(sim, 1).items.metal ?? 0)
        if (stock >= TRUCK_CAPACITY) sim.send(1, { type: 'sell', port, resource: 'metal', amount: stock })
      }
      const ordered = sim.world.has(port, Trade)
      sim.advance(TICK)
      if (sale === 0 && ordered && !sim.world.has(port, Trade)) sale = second
    }
  }
  return sale
}

/** Сколько металла в мире: в хранилищах, на заводе и в трюме космопорта. */
function metalInWorld(sim: Sim) {
  let total = 0
  for (const [, inventory] of sim.world.query(Inventory)) total += amountOf(inventory, 'metal')
  return total
}

/** 2. Замер живой линии: пять минут рудника с продажей. Возвращает выручку линии в кредитах в секунду. */
function measureMine(): number {
  const scene = mineScene()
  const { sim, pipes } = scene
  const warmup = 120
  const firstSale = runMine(scene, warmup)
  const before = creditsOf(sim, 1)
  const held = metalInWorld(sim)
  const passive = economyOf(sim, 1).income
  runMine(scene, 180, firstSale)
  const measured = (creditsOf(sim, 1) - before) / 180
  // Продажа идёт партиями: что из окна замера осталось на складах или пришло в него с прогрева — тоже выручка линии.
  const line = Math.max(0, measured - passive + ((metalInWorld(sim) - held) * RESOURCE_SPECS.metal.price) / 180)
  const piping = pipes * BUILDINGS.pipe.cost
  const invested = BUILDINGS.mine.cost + piping + BUILDINGS.metalYard.cost + BUILDINGS.smelter.cost + BUILDINGS.spaceport.cost + 2 * BUILDINGS.generator.cost

  console.log(`\nРудник в симуляции: шахта, переработка, хранилище и космопорт на одной сети труб; продажа металла, 5 минут`)
  console.log(`  труб                   ${pipes} тайлов, ${piping} кр`)
  console.log(`  первая продажа         ${firstSale ? clock(firstSale) : 'не дождались'}`)
  console.log(`  доход всего            ${round(measured, 1)} кр/с`)
  console.log(`  пассивка               ${round(passive, 1)} кр/с (главное здание и генератор материи)`)
  console.log(`  выручка линии          ${round(line, 1)} кр/с (с металлом, который за замер лёг на склады)`)
  console.log(`  через переработку      ${round(line / RESOURCE_SPECS.metal.price, 1)} металла/с (шахта даёт 1 руды/с, завод принимает ${REFINE_RATE}/с)`)
  if (line > 0) {
    console.log(`  окупаемость линии      ${Math.round(LINE_COST / line)} с (шахта и переработка, ${LINE_COST} кр)`)
    console.log(`  вложено в рудник       ${invested} кр, окупается за ${Math.round(invested / line)} с`)
  }
  sim.destroy()
  return line
}

/** Материалы в сырых ресурсах: изделия раскладываются по рецепту цеха на то, из чего их собирают. */
function rawOf(materials: Amounts): Partial<Record<Resource, number>> {
  const raw: Partial<Record<Resource, number>> = {}
  for (const [good, amount] of entriesOf(materials)) {
    if (isProduct(good)) {
      const { recipe, yield: made } = PRODUCT_SPECS[good]
      for (const [resource, need] of entriesOf(recipe)) raw[resource as Resource] = (raw[resource as Resource] ?? 0) + (need * amount) / made
    } else raw[good as Resource] = (raw[good as Resource] ?? 0) + amount
  }
  return raw
}

/** 3. Что тратит производство и сколько линий его кормят. */
function printProduction(lineRate: number) {
  const feed = Math.max(lineRate, 0.1)
  console.log('\nПроизводство: что здание тратит в секунду, если работает без остановки')
  const rows: (string | number)[][] = []
  for (const type of BUILDING_TYPES) {
    for (const unit of buildingSpec(type).produces ?? []) {
      const info = unitSpec(unit)
      const burn = info.cost / info.buildTime
      const raw = rawOf(info.materials ?? {})
      const share = (resource: Resource) => (raw[resource] ?? 0) / info.buildTime
      const lines = (['metal', 'silicon', 'fuel', 'kharite'] as Resource[]).reduce(
        (sum, resource) => sum + share(resource) / DEPOSIT_KINDS[resource].rate,
        0,
      )
      const show = (value: number) => (value > 0 ? round(value, 2) : '—')
      // Материалы по цене продажи: столько кредитов игрок не выручил, пустив сырьё на юнит.
      const value = entriesOf(raw).reduce((sum, [resource, amount]) => sum + amount * RESOURCE_SPECS[resource as Resource].price, 0)
      rows.push([
        type, unit, info.cost, round(info.buildTime, 0), round(burn, 1),
        show(share('metal')), show(share('silicon')), show(share('fuel')), show(share('kharite')),
        round(lines, 1), round(burn / feed, 1), value ? `${Math.round((value / (value + info.cost)) * 100)}%` : '—',
      ])
    }
  }
  printTable(['здание', 'юнит', 'цена', 'время', 'кр/с', 'м/с', 'к/с', 'т/с', 'х/с', 'линий', 'по деньгам', 'материалы'], rows, 12, 8)
  console.log('  кр/с — кредитов в секунду; м/к/т/х — материалов в секунду, изделия разложены по рецепту цеха;')
  console.log('  материалы — доля сырья по цене продажи в полной цене юнита (кредиты плюс сырьё), цель 25–40%;')
  console.log(`  линий — столько шахт нужно на материалы, и каждая кормится переработкой (завод держит ${REFINE_RATE} руды/с);`)
  console.log(`  по деньгам — на кредиты при выручке ${round(feed, 1)} кр/с`)
}

/** Сколько боеприпасов в секунду тратит непрерывно стреляющая турель каждого вида. */
function ammoBurn() {
  return BUILDING_TYPES.filter((type) => buildingSpec(type).ammo).map((type) => {
    const turret: TurretSpec = TURRETS[buildingSpec(type).mounts![0].turret]
    const weapon: WeaponSpec = WEAPONS[turret.weapon!]
    return { type, burn: (weapon.ammo ?? 0) / weapon.reload, capacity: buildingSpec(type).inventory ?? 0 }
  })
}

/**
 * 4. Производные: что ест цех на каждом рецепте, сколько линий его кормят и сколько он даёт; сколько турелей
 * держит одна линия металла через цех на патронах (§3.7 design.md: цель — 2–4 турели под огнём).
 */
function printProducts() {
  console.log('\nЗаводы изделий: рецепт, что завод ест и что даёт, работая без остановки')
  const rows: (string | number)[][] = []
  for (const product of PRODUCTS) {
    const { recipe, yield: made } = productSpec(product)
    const plant = BUILDING_TYPES.find((type) => buildingSpec(type).assembles === product)
    const seconds = cycleSeconds(product)
    const show = (resource: Resource) => {
      const amount = recipe[resource]
      return amount ? round(amount / seconds, 2) : '—'
    }
    const lines = recipeOf(product).reduce((sum, [resource, need]) => sum + need / seconds / DEPOSIT_KINDS[resource].rate, 0)
    rows.push([product, round(made / seconds, 2), show('metal'), show('silicon'), show('kharite'), round(lines, 2), (plant && buildingSpec(plant).limits?.[product]) ?? '—'])
  }
  printTable(['изделие', 'штук/с', 'м/с', 'к/с', 'х/с', 'линий', 'склад'], rows)
  console.log('  линий — сколько линий добычи завод съедает, работая без остановки; склад — сколько готового он держит у себя:')
  console.log('  набрал и сеть не забирает — встаёт')

  const ammoPerLine = (PRODUCT_SPECS.ammo.yield / totalOf(PRODUCT_SPECS.ammo.recipe)) * DEPOSIT_KINDS.metal.rate
  console.log('\nБоеприпасы: что тратит турель под непрерывным огнём и сколько их держит одна линия металла')
  printTable(
    ['турель', 'патр/с', 'запас', 'хватает', 'на линию'],
    ammoBurn().map(({ type, burn, capacity }) => [type, round(burn, 2), capacity, `${Math.round(capacity / burn)} с`, round(ammoPerLine / burn, 1)]),
    14,
    10,
  )
  console.log(`  линия металла через цех даёт ${round(ammoPerLine, 1)} патронов/с; хватает — сколько турель стреляет на своём запасе`)
}

/** Раздел целиком: сначала рудник, потом производство по его выручке, потом разгон. */
export function runEconomy() {
  printLineMath()
  const lineRate = measureMine()
  printProduction(lineRate)
  printProducts()
  printOpening()
}
