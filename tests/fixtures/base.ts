import type { Sim } from '@kharos/sim'
import { BUILDINGS, type BuildingType, canPlace, placeBuilding, storeFor } from '@kharos/sim/base'
import { Inventory, Position } from '@kharos/sim/components'
import { type Amounts, type Ware, addCredits } from '@kharos/sim/economy'

/** Ряд на скале под общей трубой. Для заданного места возвращает null, если оно занято. */
export function row(sim: Sim, layout: BuildingType[], at?: { x: number; y: number }, yard = false) {
  let width = 0
  const offsets = layout.map(type => {
    const offset = width
    width += BUILDINGS[type].width + 1
    return offset
  })
  function place(x: number, y: number) {
    if (!layout.every((type, i) => canPlace(sim, type, x + offsets[i], y))) return null
    // За базой оставляем свободную площадку для рабочих и выхода техники.
    if (yard && (!canPlace(sim, 'command', x, y + 4) || !canPlace(sim, 'command', x + 4, y + 4))) return null
    for (let dx = 0; dx < width; dx++) if (!canPlace(sim, 'pipe', x + dx, y - 1)) return null
    const buildings = layout.map((type, i) => placeBuilding(sim.world, type, x + offsets[i], y, 1))
    for (let dx = 0; dx < width; dx++) placeBuilding(sim.world, 'pipe', x + dx, y - 1, 1)
    return buildings
  }
  if (at) return place(at.x, at.y)
  for (let y = -100; y < 100; y++) for (let x = -100; x < 100; x++) {
    const buildings = place(x, y)
    if (buildings) return buildings
  }
  return null
}

// Размер и нагрузка контрольной базы не должны зависеть от новых складов и станций обслуживания.
const shelvesOfBase: BuildingType[] = [
  'metalYard', 'siliconStore', 'fuelTank', 'khariteVault', 'lithiumStore', 'uraniumCask', 'blockYard', 'ammoBunker', 'partsLocker', 'rodRack',
]

/** Добавляет к заданным зданиям склады контрольной базы и даёт игроку средства на заказы. */
export function baseWithStores(sim: Sim, layout: BuildingType[], yard = false) {
  addCredits(sim, 1, 10000)
  const all = row(sim, [...layout, ...shelvesOfBase], undefined, yard)
  if (!all) throw new Error('Не нашлось места под базу')
  const { x, y } = sim.world.get(all[0], Position)!
  const buildings = all.slice(0, layout.length)
  const shelves = all.slice(layout.length)
  const store = (item: Ware) => shelves[shelvesOfBase.indexOf(storeFor(item)!)]
  const inventory = (item: Ware) => sim.world.get(store(item), Inventory)!.items
  const stock = (item: Ware) => inventory(item)[item] ?? 0
  function stash(items: Amounts) {
    for (const [item, amount] of Object.entries(items) as [Ware, number][]) inventory(item)[item] = amount
  }
  return { sim, x, y, buildings, store, stock, stash }
}

export function productionBase(sim: Sim, extra: BuildingType[]) {
  const base = baseWithStores(sim, ['command', 'generator', 'generator', ...extra], true)
  return { ...base, core: base.buildings[0], buildings: base.buildings.slice(3) }
}
