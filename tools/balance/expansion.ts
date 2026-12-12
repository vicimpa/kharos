import { DEFAULT_CONFIG } from '@kharos/engine/terrain'
import { createSim, type Sim, TICKS_PER_SECOND } from '@kharos/sim'
import { placeBuilding } from '@kharos/sim/base'
import { Assembly, Collection, Inventory, SupplyLine, Trade } from '@kharos/sim/components'
import { PRODUCT_SPECS, addCredits, amountOf, canSell, networkOf, saleStockOf } from '@kharos/sim/economy'
import { addDeposit, reserveLeft } from '@kharos/sim/terrain'
import { spawnUnit } from '@kharos/sim/units'
import { printTable, round } from './report'

/** Обе базы получают одну и ту же местную сеть с запасом энергии и местом под готовую продукцию. */
function base(sim: Sim, y: number) {
  const { world } = sim
  const station = placeBuilding(world, 'requestStation', 0, y, 1)
  const smelter = placeBuilding(world, 'smelter', 3, y - 1, 1)
  const silicon = placeBuilding(world, 'siliconWorks', 7, y, 1)
  const blocks = placeBuilding(world, 'blockPlant', 11, y, 1)
  const port = placeBuilding(world, 'spaceport', 14, y - 1, 1)
  placeBuilding(world, 'command', 0, y + 3, 1)
  placeBuilding(world, 'generator', 4, y + 3, 1)
  placeBuilding(world, 'generator', 7, y + 3, 1)
  placeBuilding(world, 'metalYard', 10, y + 3, 1)
  placeBuilding(world, 'siliconStore', 14, y + 3, 1)
  placeBuilding(world, 'blockYard', 18, y + 3, 1)
  for (let x = 0; x <= 18; x++) placeBuilding(world, 'pipe', x, y + 2, 1)
  return { station, smelter, silicon, blocks, port }
}

const deposits = [
  { x: -55, y: -7, kind: 'metal', reserve: 1500 },
  { x: -55, y: 7, kind: 'metal', reserve: 1500 },
  { x: -60, y: 0, kind: 'silicon', reserve: 1500 },
] as const

/** В сохранении есть два готовых участка, три нетронутые залежи и один парк на все варианты. */
function start() {
  const sim = createSim({ generator: { ...DEFAULT_CONFIG, blank: true }, size: 256, fog: false, rules: { techTree: false } })
  try {
    addCredits(sim, 1, 10000)
    const north = base(sim, -35)
    const south = base(sim, 35)
    const mines = deposits.map(spot => {
      addDeposit(sim, spot)
      return placeBuilding(sim.world, 'mine', spot.x, spot.y, 1)
    })
    const source = placeBuilding(sim.world, 'requestStation', -50, 0, 1)
    for (const y of [-3, 0, 3]) spawnUnit(sim, 'truck', 1, -52, y)
    const large = spawnUnit(sim, 'heavyTruck', 1, -48, 3)
    return { save: sim.save(), north, south, mines, source, large }
  } finally { sim.destroy() }
}

type Mode = 'direct' | 'hub' | 'line'

function measure(starting: ReturnType<typeof start>, mode: Mode) {
  const { save, north, south, mines, source, large } = starting
  const sim = createSim(save)
  try {
    const { world } = sim
    for (const area of [north, south]) {
      const network = networkOf(sim, area.station)
      for (const id of [area.smelter, area.silicon, area.blocks, area.port]) {
        if (!network?.buildings.includes(id)) throw new Error('Внутренняя сеть участка не собрана')
      }
    }
    const switchArea = (area: ReturnType<typeof base>, on: boolean) => {
      for (const building of [area.smelter, area.silicon, area.blocks]) sim.send(1, { type: 'work', building, on })
    }
    if (mode === 'line') sim.send(1, { type: 'collect', mines, station: source })
    let payout = 0
    const run = (area: ReturnType<typeof base>, idle: ReturnType<typeof base>) => {
      switchArea(idle, false)
      switchArea(area, true)
      if (mode === 'hub') sim.send(1, { type: 'collect', mines, station: area.station })
      if (mode === 'line') sim.send(1, { type: 'linkSupply', from: source, to: area.station, trucks: [large] })
      let first = 0, output = 0, stopped = 0, ordered = false
      let metalAt = 0, siliconAt = 0
      const smelter = world.get(area.smelter, Inventory)!
      const silicon = world.get(area.silicon, Inventory)!
      for (let tick = 1; tick <= 300 * TICKS_PER_SECOND; tick++) {
        if (area === north && !ordered && tick % TICKS_PER_SECOND === 0 && (saleStockOf(sim, 1).metal ?? 0) >= 10 && canSell(sim, 1, area.port)) {
          sim.send(1, { type: 'sell', port: area.port, resource: 'metal', amount: 10 })
          ordered = true
        }
        if (world.get(north.port, Trade)?.left === 1) payout = round((sim.time.tick + 1) / TICKS_PER_SECOND)
        const processing = world.get(area.blocks, Assembly)!.progress > 0
        sim.advance(sim.time.step)
        if (tick === 1) {
          if (mode === 'hub' && mines.some(mine => world.get(mine, Collection)?.station !== area.station)) {
            throw new Error('Шахты не получили адрес сбора')
          }
          if (mode === 'line' && world.get(source, SupplyLine)?.to !== area.station) {
            throw new Error('Не назначена поставка между станциями')
          }
        }
        if (!metalAt && amountOf(smelter, 'metal') > 0) metalAt = round(tick / TICKS_PER_SECOND)
        if (!siliconAt && amountOf(silicon, 'silicon') > 0) siliconAt = round(tick / TICKS_PER_SECOND)
        if (world.get(area.blocks, Assembly)!.progress > 0) continue
        if (!processing) stopped++
        else {
          output += PRODUCT_SPECS.blocks.yield
          if (!first) first = round(tick / TICKS_PER_SECOND)
        }
      }
      return [metalAt || '—', siliconAt || '—', first || '—', output, round(stopped / TICKS_PER_SECOND)]
    }
    const first = run(north, south)
    const second = run(south, north)
    const mined = deposits.reduce((sum, spot) => sum + spot.reserve - reserveLeft(sim, spot.x, spot.y), 0)
    return [payout || '—', ...first, ...second, round(mined)]
  } finally { sim.destroy() }
}

export function runExpansion() {
  const starting = start()
  console.log('Две базы по пять минут. После смены участка старая переработка выключается.')
  console.log('Три обычных грузовика и один большой. Две шахты металла, одна кремния. Общий пункт рядом с переработкой.')
  console.log('Выплата за 10 металла от старта. Первый продукт и простой цеха от включения участка в секундах. Добыча за оба этапа.')
  console.log('Металл и кремний отмечены по выпуску местной переработки. Цех Б может начать раньше на готовом запасе со склада А.')
  printTable(['Схема', 'Выплата', 'Металл А', 'Крем. А', 'Блок А', 'Блоки А', 'Простой', 'Металл Б', 'Крем. Б', 'Блок Б', 'Блоки Б', 'Простой', 'Добыто'], [
    ['Напрямую', ...measure(starting, 'direct')],
    ['Один пункт', ...measure(starting, 'hub')],
    ['Два пункта', ...measure(starting, 'line')],
  ])
}
