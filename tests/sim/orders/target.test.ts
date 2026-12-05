import { DEFAULT_CONFIG, Terrain, setTile } from '@kharos/engine/terrain'
import { expect, test } from 'bun:test'
import { decodeSave, encodeSave } from '@kharos/session/save'
import { type Sim, createSim } from '@kharos/sim'
import { canPlace } from '@kharos/sim/base'
import { Armed, Hauler, Orders, Path, Position, Tactics } from '@kharos/sim/components'
import { addCredits } from '@kharos/sim/economy'
import { dropItems } from '@kharos/sim/logistics'
import { apply, resolveOrder } from '@kharos/sim/orders'
import { protect, protectionLeft } from '@kharos/sim/players'
import { depositIn } from '@kharos/sim/terrain'
import { spawnUnit } from '@kharos/sim/units'
import { blankWorld } from '../../fixtures/world'
import { TICK } from '../../fixtures/time'

const options = { generator: DEFAULT_CONFIG, size: 1024, rules: { techTree: false } }

/** Симуляция и месторождение, справа от которого ровная скала. */
function start() {
  const sim = createSim(options)
  for (let cellY = -5; cellY < 5; cellY++) {
    for (let cellX = -5; cellX < 5; cellX++) {
      const spot = depositIn(sim, cellX, cellY)
      if (spot && spot.kind === 'metal' && canPlace(sim, 'metalYard', spot.x + 3, spot.y)) return { sim, spot }
    }
  }
  throw new Error('В мире не нашлось месторождения')
}

/** Приказ точкой и тик, чтобы он выполнился. */
function order(sim: Sim, player: number, units: number[], x: number, y: number, queue = false) {
  sim.send(player, { type: 'order', units, x, y, queue })
  sim.advance(TICK)
}

test('приказ точкой грузовику: дроп на виду — вывозить, дроп в тумане — просто ехать', () => {
  const { sim, spot } = start()
  const truck = spawnUnit(sim, 'truck', 1, spot.x + 3, spot.y)
  const near = dropItems(sim, spot.x + 5, spot.y, { metal: 10 })!
  const far = dropItems(sim, spot.x + 80, spot.y, { metal: 10 })!
  sim.advance(TICK)
  expect(sim.vision.sees(1, spot.x + 80, spot.y)).toBe(false)
  order(sim, 1, [truck], spot.x + 5.5, spot.y + 0.5)
  expect(sim.world.get(truck, Hauler)!.pickup).toBe(near)
  order(sim, 1, [truck], spot.x + 80.5, spot.y + 0.5)
  expect(sim.world.get(truck, Hauler)!.pickup).not.toBe(far)
  expect(sim.world.get(truck, Hauler)!.pickup).toBe(-1)
  // Сама симуляция без тумана (редактор) цель там находит.
  expect(resolveOrder(sim, 1, [truck], { x: spot.x + 80.5, y: spot.y + 0.5 }, 0.3, false)).toEqual([{ type: 'pickup', units: [truck], drop: far }])
})

test('приказ точкой бойцу: с Shift встаёт в очередь атакой, чужими юнитами не командует, мусор не роняет тик', () => {
  const { sim, spot } = start()
  const gunner = spawnUnit(sim, 'infantry', 1, spot.x + 3, spot.y)
  const foe = spawnUnit(sim, 'truck', 2, spot.x + 6, spot.y)
  const at = sim.world.get(foe, Position)!
  sim.advance(TICK)
  // Чужой игрок приказывает моим юнитом: ничего не происходит.
  order(sim, 2, [gunner], at.x, at.y)
  expect(sim.world.get(gunner, Armed)!.ordered).toBe(false)
  expect(sim.world.has(gunner, Path)).toBe(false)
  // С Shift приказ встаёт в очередь уже атакой.
  order(sim, 1, [gunner], spot.x + 3.5, spot.y + 2.5)
  order(sim, 1, [gunner], at.x, at.y, true)
  expect(sim.world.get(gunner, Orders)!.list.map((item) => item.command)).toMatchObject([{ type: 'attack', target: foe }])
  // Попал рядом с юнитом, в пределах допуска, — всё равно атака.
  order(sim, 1, [gunner], at.x + 0.2, at.y)
  expect(sim.world.get(gunner, Armed)).toMatchObject({ target: foe, ordered: true })
  for (const junk of [NaN, Infinity, '5', null, {}, JSON.parse('{"toString":0,"valueOf":0}')]) {
    sim.send(1, { type: 'order', units: [gunner], x: junk, y: junk } as never)
    sim.send(1, { type: 'order', units: junk, x: 1, y: 1 } as never)
  }
  expect(() => sim.advance(TICK)).not.toThrow()
  expect(sim.world.get(gunner, Armed)).toMatchObject({ target: foe, ordered: true })
})

test('в смешанной группе приказ грузовику подобрать груз сохраняет очередь сопровождения', () => {
  const sim = createSim({ ...options, generator: { ...options.generator, blank: true }, fog: false })
  const truck = spawnUnit(sim, 'truck', 1, 0, 0)
  const escort = spawnUnit(sim, 'buggy', 1, 1, 0)
  const drop = dropItems(sim, 4, 0, { metal: 12 })!
  order(sim, 1, [escort], 15, 5)
  order(sim, 1, [escort], 15, 15, true)
  const queue = structuredClone(sim.world.get(escort, Orders)!.list)
  order(sim, 1, [truck, escort], 4.5, 0.5)
  expect(sim.world.get(truck, Hauler)?.pickup).toBe(drop)
  expect(sim.world.get(escort, Orders)?.list).toEqual(queue)
})

test('зенитка и транспорт со своим маршрутом не задерживают атаку танка из общей очереди', () => {
  const sim = createSim({ ...options, generator: { ...options.generator, blank: true }, fog: false })
  const tank = spawnUnit(sim, 'tank', 1, 0, 0)
  const flak = spawnUnit(sim, 'flak', 1, 0, 2)
  const truck = spawnUnit(sim, 'truck', 1, 0, 4)
  const foe = spawnUnit(sim, 'truck', 2, 4, 0)
  order(sim, 1, [flak, truck], 25, 4)
  order(sim, 1, [tank, flak, truck], 4.5, 0.5, true)
  expect(sim.world.get(flak, Orders)?.list ?? []).toHaveLength(0)
  expect(sim.world.get(truck, Orders)?.list ?? []).toHaveLength(0)
  expect(Array.from(sim.world.query(Armed), ([, armed]) => armed.ordered && armed.target === foe)).toContain(true)
})

test('прежнее сохранение со смешанной очередью выпускает танк в бой, пока грузовик едет', async () => {
  const sim = createSim({ ...options, generator: { ...options.generator, blank: true }, fog: false })
  const tank = spawnUnit(sim, 'tank', 1, 0, 0)
  const truck = spawnUnit(sim, 'truck', 1, 0, 4)
  const foe = spawnUnit(sim, 'truck', 2, 4, 0)
  order(sim, 1, [truck], 25, 4)
  for (const entity of [tank, truck]) sim.world.add(entity, Orders({ list: [{ group: 18, command: { type: 'attack', target: foe, units: [] } }] }))
  const loaded = createSim((await decodeSave(await encodeSave(sim.save()))).save)
  loaded.advance(TICK)
  expect(Array.from(loaded.world.query(Armed), ([, armed]) => armed.ordered && armed.target === foe)).toContain(true)
  expect(loaded.world.has(truck, Path)).toBe(true)
  expect(loaded.world.get(truck, Orders)?.list).toBeEmpty()
})

test('точка вне карты сохраняет активное движение и прежнюю очередь', () => {
  const sim = blankWorld()
  const unit = spawnUnit(sim, 'buggy', 1, 0, 0)
  expect(apply(sim, 1, { type: 'move', units: [unit], x: 10, y: 1 })).toBe(true)
  expect(apply(sim, 1, { type: 'move', units: [unit], x: 20, y: 1, queue: true })).toBe(true)
  for (const type of ['order', 'move'] as const) for (const queue of [true, false]) {
    expect(apply(sim, 1, { type, units: [unit], x: sim.bounds.right, y: 1, queue })).toBe(false)
  }
  expect(sim.world.get(unit, Path)?.goalX).toBe(10)
  expect(sim.world.get(unit, Orders)?.list).toHaveLength(1)
})

test('две симуляции на разных тиках сохраняют независимость отложенных групп и целей', () => {
  const sim = blankWorld()
  const other = blankWorld()
  const a = spawnUnit(sim, 'buggy', 1, -8, 0)
  const b = spawnUnit(sim, 'buggy', 1, 8, 0)
  const c = spawnUnit(other, 'buggy', 1, 0, 0)
  other.advance(other.time.step)
  apply(other, 1, { type: 'move', units: [c], x: 15, y: 0, queue: true })
  apply(sim, 1, { type: 'move', units: [a], x: -20, y: 0, queue: true })
  apply(other, 1, { type: 'move', units: [c], x: 20, y: 0, queue: true })
  apply(sim, 1, { type: 'move', units: [b], x: 20, y: 0, queue: true })
  sim.advance(sim.time.step)
  expect(sim.world.get(a, Path)?.goalX).toBe(-20)
  expect(sim.world.get(b, Path)?.goalX).toBe(20)
})

test('боевой приказ пехоте использует доступное подножие обрыва', () => {
  const sim = blankWorld()
  setTile(sim.land, 2, 0, { terrain: Terrain.Rock, biome: 0, tier: 2, cliff: true })
  setTile(sim.land, 1, 0, { terrain: Terrain.Rock, biome: 0, tier: 1, cliff: false })
  const unit = spawnUnit(sim, 'infantry', 1, -3, 0)
  sim.send(1, { type: 'order', units: [unit], x: 1.5, y: 0.5 })
  sim.advance(sim.time.step)
  expect(sim.world.get(unit, Path)).toMatchObject({ goalX: 1, goalY: 0 })
})

test('бойцы не преследуют по скрытым координатам цель точечного приказа, в том числе из очереди', () => {
  for (const queue of [false, true]) {
    const sim = blankWorld()
    const fighter = spawnUnit(sim, 'infantry', 1, 0, 0)
    const enemy = spawnUnit(sim, 'truck', 2, 4, 0)
    if (queue) sim.send(1, { type: 'move', units: [fighter], x: -3, y: 0 })
    sim.send(1, { type: 'order', units: [fighter], x: 4.5, y: 0.5, queue })
    sim.advance(sim.time.step)
    if (queue) expect(sim.world.get(fighter, Orders)?.list).toHaveLength(1)
    else expect(sim.world.get(fighter, Armed)?.target).toBe(enemy)
    // Вне разведки враг сменил позицию. Погоня не должна получить эту новую точку.
    sim.world.set(enemy, Position, { x: 43.5, y: 43.5 })
    for (let i = 0; i < 80; i++) sim.advance(sim.time.step)
    expect(sim.vision.seesEntity(1, enemy)).toBe(false)
    expect(sim.world.get(fighter, Armed)?.target).toBe(-1)
    expect(sim.world.get(fighter, Position)!.x).toBeLessThan(5)
  }
})

test('отклонённая атака зенитки на землю сохраняет патруль и защиту новичка', () => {
  const sim = blankWorld()
  sim.rules.protection = 1
  addCredits(sim, 1, 100)
  protect(sim, 1)
  const flak = spawnUnit(sim, 'flak', 1, 0, 0)
  const target = spawnUnit(sim, 'truck', 2, 2, 2)
  expect(apply(sim, 1, { type: 'patrol', units: [flak], points: [5, 0] })).toBe(true)
  expect(apply(sim, 1, { type: 'attack', units: [flak], target })).toBe(false)
  expect(protectionLeft(sim, 1)).toBeGreaterThan(0)
  expect(sim.world.get(flak, Tactics)?.patrol).toEqual([0, 0, 5, 0])
})
