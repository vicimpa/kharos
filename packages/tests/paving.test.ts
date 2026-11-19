import { expect, test } from 'bun:test'
import type { Entity } from '@kharos/ecs'
import { DEFAULT_SETTINGS } from '@kharos/shared/settings'
import { Terrain, isCliffFoot, terrainAt } from '@kharos/shared/terrain'
import {
  BRIDGE_COST, Building, Path, CORE, FOUNDATION_COST, NO_PAVE, Owner, Pave, Position, ROAD_COST, ROAD_SPEED, Site, Unit,
  FOUNDATION_SPEED, buildSpeed, canBuild, canPave, canPlace, createSim, creditsOf, isPaved, paveCode, paveOwnerAt, spawnStartingUnits, type Sim,
} from '@kharos/sim-ts'
import { orderMove, spawnUnit, terrainSpeed } from '@kharos/sim-ts/units'
import { canDeploy } from '@kharos/sim-ts/conversion'
import { breakSlabs } from '@kharos/sim-ts/combat'
import { Burst } from '@kharos/sim-ts/components'
import { settlePave } from '@kharos/sim-ts/paved'
import { addBuilders } from './builders'
import { throughJson } from './throughJson'

const options = { generator: DEFAULT_SETTINGS.generator, size: 1024, rules: { techTree: false } }
const TICK = 1 / 20
const seconds = (sim: Sim, time: number) => {
  for (let i = 0; i < Math.round(time / TICK); i++) sim.advance(TICK)
}
function unitsOf(sim: Sim, type: string) {
  const found: Entity[] = []
  for (const [entity, unit] of sim.world.query(Unit)) if (unit.type === type) found.push(entity)
  return found
}

/** Игрок 1 развернул главное здание на просторной скале; рядом строители. */
/** База на сплошной скале; fits — что ещё нужно тесту от места вокруг (x, y). */
function start(fits: (sim: Sim, x: number, y: number) => boolean = () => true) {
  const sim = createSim(options)
  const rock = (x: number, y: number) => {
    for (let tileY = y; tileY < y + 12; tileY++) {
      for (let tileX = x; tileX < x + 12; tileX++) if (terrainAt(sim.land, tileX, tileY) !== Terrain.Rock || isCliffFoot(sim.land, tileX, tileY)) return false
    }
    return true
  }
  for (let y = 0; y < 400; y++) {
    for (let x = 0; x < 400; x++) {
      if (!rock(x, y) || !fits(sim, x, y)) continue
      spawnStartingUnits(sim, 1, x + 2, y + 2)
      addBuilders(sim, 1, x + 2, y + 2)
      sim.send(1, { type: 'deploy', unit: unitsOf(sim, 'mcv')[0] })
      seconds(sim, 6)
      let core: Entity | undefined
      for (const [entity, building, owner] of sim.world.query(Building, Owner)) if (building.type === CORE && owner.player === 1) core = entity
      return { sim, core: core!, builders: unitsOf(sim, 'builder'), x, y }
    }
  }
  throw new Error('В мире не нашлось места под базу')
}

/** Ближайший к (x, y) квадрат side×side сплошной местности terrain. */
function find(sim: Sim, terrain: Terrain, x: number, y: number, side: number) {
  for (let radius = 0; radius < 200; radius++) {
    for (let dy = -radius; dy <= radius; dy++) {
      for (let dx = -radius; dx <= radius; dx++) {
        if (Math.max(Math.abs(dx), Math.abs(dy)) !== radius) continue
        let all = true
        for (let ty = 0; ty < side && all; ty++) for (let tx = 0; tx < side && all; tx++) all = terrainAt(sim.land, x + dx + tx, y + dy + ty) === terrain
        if (all) return { x: x + dx, y: y + dy }
      }
    }
  }
  throw new Error('Не нашлось местности')
}

/** Кладёт готовое покрытие без строителей. */
const lay = (sim: Sim, kind: 'foundation' | 'road', x: number, y: number) => sim.paving.lay(x, y, paveCode(kind, 1))

test('строители кладут дорогу: тайлы оплачены сразу, достраиваются и ускоряют наземных', () => {
  const { sim, builders, x, y } = start()
  const credits = creditsOf(sim, 1)
  const tiles = [x + 5, y + 9, x + 6, y + 9, x + 7, y + 9]
  sim.send(1, { type: 'pave', kind: 'road', tiles, builders })
  seconds(sim, TICK)
  expect(creditsOf(sim, 1)).toBe(credits - 3 * ROAD_COST)
  expect(isPaved(sim, 'road', x + 5, y + 9)).toBe(false)
  // На уже покрытый тайл второй раз не кладут.
  expect(canPave(sim, 1, 'road', x + 5, y + 9)).toBe(false)
  seconds(sim, 15)
  for (let i = 0; i < tiles.length; i += 2) expect(isPaved(sim, 'road', tiles[i], tiles[i + 1])).toBe(true)
  expect(terrainSpeed(sim, 'buggy', x + 6, y + 9)).toBe(ROAD_SPEED)
  expect(terrainSpeed(sim, 'buggy', x + 6, y + 10)).toBe(1)
  // По фундаменту — быстрее скалы, но медленнее дороги.
  lay(sim, 'foundation', x + 6, y + 10)
  expect(terrainSpeed(sim, 'buggy', x + 6, y + 10)).toBe(FOUNDATION_SPEED)
  expect(FOUNDATION_SPEED).toBeGreaterThan(1)
  expect(FOUNDATION_SPEED).toBeLessThan(ROAD_SPEED)
})

test('дорога по болоту — мост: дороже, болото под ним не вязнет', () => {
  const { sim, x, y } = start()
  const swamp = find(sim, Terrain.Swamp, x, y, 1)
  expect(terrainSpeed(sim, 'tank', swamp.x, swamp.y)).toBeLessThan(1)
  // Фундамент на болото не кладут.
  expect(canPave(sim, 1, 'foundation', swamp.x, swamp.y)).toBe(false)
  expect(canPave(sim, 1, 'road', swamp.x, swamp.y)).toBe(true)
  const credits = creditsOf(sim, 1)
  sim.send(1, { type: 'pave', kind: 'road', tiles: [swamp.x, swamp.y], builders: [] })
  seconds(sim, TICK)
  expect(creditsOf(sim, 1)).toBe(credits - BRIDGE_COST)
  settlePave(sim, sim.paving.at(swamp.x, swamp.y)!)
  // Колёсные по мосту едут быстрее, гусеничные — как по скале: болото под мостом не вязнет, но и дорога им не помогает.
  expect(terrainSpeed(sim, 'buggy', swamp.x, swamp.y)).toBe(ROAD_SPEED)
  expect(terrainSpeed(sim, 'tank', swamp.x, swamp.y)).toBe(1)
})

test('фундамент на песке разрешает стройку, но зону не заменяет', () => {
  const { sim, x, y } = start()
  const sand = find(sim, Terrain.Sand, x + 40, y + 40, 2)
  expect(canPlace(sim, 'generator', sand.x, sand.y)).toBe(false)
  for (let dy = 0; dy < 2; dy++) for (let dx = 0; dx < 2; dx++) lay(sim, 'foundation', sand.x + dx, sand.y + dy)
  expect(canPlace(sim, 'generator', sand.x, sand.y)).toBe(true)
  // Здание, которому нужна зона, вне её не ставят и на фундаменте; оборону — можно.
  expect(canBuild(sim, 1, 'generator', sand.x, sand.y)).toBe(false)
  expect(canBuild(sim, 1, 'turret', sand.x, sand.y)).toBe(true)
  // На песке с фундаментом строят чуть медленнее, чем на голой скале.
  expect(buildSpeed(sim, 'generator', sand.x, sand.y)).toBeLessThan(1)

})

test('снимают покрытие строители: недостроенное — сразу с возвратом, готовое разбирают; без строителей — никак', () => {
  const { sim, builders, x, y } = start()
  const credits = creditsOf(sim, 1)
  const far = find(sim, Terrain.Rock, x + 60, y + 60, 1)
  sim.send(1, { type: 'pave', kind: 'foundation', tiles: [far.x, far.y], builders: [] })
  seconds(sim, TICK)
  expect(creditsOf(sim, 1)).toBe(credits - FOUNDATION_COST)
  sim.send(1, { type: 'unpave', tiles: [far.x, far.y], builders: [] })
  seconds(sim, TICK)
  expect(sim.paving.at(far.x, far.y)).toBeDefined()
  const before = creditsOf(sim, 1)
  sim.send(1, { type: 'unpave', tiles: [far.x, far.y], builders })
  seconds(sim, TICK)
  expect(sim.paving.at(far.x, far.y)).toBeUndefined()
  expect(creditsOf(sim, 1)).toBe(before + FOUNDATION_COST)

  lay(sim, 'road', x + 6, y + 9)
  sim.send(1, { type: 'unpave', tiles: [x + 6, y + 9], builders })
  seconds(sim, TICK)
  // Пока разбирают, дорога ещё работает.
  expect(sim.world.get(sim.paving.at(x + 6, y + 9)!, Pave)!.remove).toBe(true)
  expect(isPaved(sim, 'road', x + 6, y + 9)).toBe(true)
  seconds(sim, 10)
  expect(sim.paving.at(x + 6, y + 9)).toBeUndefined()
  expect(isPaved(sim, 'road', x + 6, y + 9)).toBe(false)
})

test('на фундаменте на скале здание строится вдвое быстрее', () => {
  const progress = (paved: boolean) => {
    const { sim, builders, x, y } = start()
    const at = { x: x + 7, y: y + 4 }
    if (paved) for (let dy = 0; dy < 2; dy++) for (let dx = 0; dx < 2; dx++) lay(sim, 'foundation', at.x + dx, at.y + dy)
    sim.send(1, { type: 'build', building: 'generator', x: at.x, y: at.y, builders })
    seconds(sim, 4)
    for (const [, site] of sim.world.query(Site)) if (site.type === 'generator') return site.progress
    return Infinity
  }
  const bare = progress(false)
  const paved = progress(true)
  expect(bare).toBeGreaterThan(0)
  expect(paved).toBeGreaterThan(bare * 1.5)
})

test('по покрытию не стреляют и оно не мешает ходить', () => {
  const { sim, x, y } = start()
  lay(sim, 'road', x + 5, y + 10)
  expect(sim.occupancy.at(x + 5, y + 10)).toBeUndefined()
})

test('наземный взрыв разбивает фундамент под собой, пуля — нет', () => {
  const { sim, x, y } = start()
  for (let dx = 0; dx < 3; dx++) lay(sim, 'foundation', x + 4 + dx, y + 10)
  const slab = (dx: number) => isPaved(sim, 'foundation', x + dx, y + 10)
  breakSlabs(sim, x + 5.5, y + 10.5, 0.2)
  expect(slab(5)).toBe(true)
  breakSlabs(sim, x + 5.5, y + 10.5, 1)
  expect(slab(5)).toBe(false)
  expect(slab(4)).toBe(true)
  breakSlabs(sim, x + 5, y + 10.5, 3)
  expect(slab(4)).toBe(false)
  expect(slab(6)).toBe(false)
})

test('взрыв в бою разбивает фундамент вокруг себя, дальние плиты целы', () => {
  const { sim, x, y } = start()
  for (let dx = 0; dx < 5; dx++) lay(sim, 'foundation', x + 3 + dx, y + 10)
  const slab = (dx: number) => isPaved(sim, 'foundation', x + dx, y + 10)
  // Авария радиусом 2 в середине полосы: плиты, чьи центры ближе тайла, уходят, дальние остаются.
  sim.world.spawn(Position({ x: x + 5.5, y: y + 10.5 }), Burst({ radius: 2, damage: 0 }))
  sim.advance(1 / 20)
  expect([3, 4, 5, 6, 7].map(slab)).toEqual([true, false, false, false, true])
})

test('MCV разворачивается на фундаменте, лежащем на песке', () => {
  const { sim, x, y } = start()
  const sand = find(sim, Terrain.Sand, x + 40, y + 40, 3)
  const mcv = spawnUnit(sim, 'mcv', 1, sand.x + 1, sand.y + 1)
  expect(canDeploy(sim, 1, mcv)).toBe(false)
  for (let dy = 0; dy < 3; dy++) for (let dx = 0; dx < 3; dx++) lay(sim, 'foundation', sand.x + dx, sand.y + dy)
  expect(canDeploy(sim, 1, mcv)).toBe(true)
  sim.send(1, { type: 'deploy', unit: mcv })
  seconds(sim, 6)
  expect(sim.occupancy.at(sand.x + 1, sand.y + 1)).toBeDefined()
})

test('широкому юниту узкая дорога не помогает: ему нужна полоса в два тайла', () => {
  const { sim, x, y } = start()
  for (let dx = 0; dx < 4; dx++) lay(sim, 'road', x + 4 + dx, y + 9)
  expect(terrainSpeed(sim, 'truck', x + 5, y + 9)).toBe(ROAD_SPEED)
  expect(terrainSpeed(sim, 'artillery', x + 5, y + 9)).toBe(1)
  for (let dx = 0; dx < 4; dx++) lay(sim, 'road', x + 4 + dx, y + 10)
  expect(terrainSpeed(sim, 'artillery', x + 5, y + 9)).toBe(ROAD_SPEED)
  expect(terrainSpeed(sim, 'artillery', x + 5, y + 10)).toBe(ROAD_SPEED)
})

test('путь колёсных сворачивает на дорогу, если по ней быстрее; гусеничные едут напрямик', () => {
  const sim = createSim(options)
  // Полоса скалы 30×7: дорога идёт вдоль неё в двух тайлах от прямой между началом и целью.
  let at = { x: 0, y: 0 }
  search: for (let ty = -200; ty < 200; ty++) {
    for (let tx = -200; tx < 200; tx++) {
      let ok = true
      for (let yy = ty; yy < ty + 7 && ok; yy++) for (let xx = tx; xx < tx + 30 && ok; xx++) ok = terrainAt(sim.land, xx, yy) === Terrain.Rock
      if (ok) {
        at = { x: tx, y: ty }
        break search
      }
    }
  }
  const row = at.y + 5
  for (let tx = at.x + 1; tx < at.x + 29; tx++) lay(sim, 'road', tx, row)
  const onRoad = (type: 'buggy' | 'tank') => {
    const unit = spawnUnit(sim, type, 1, at.x + 1, at.y + 2)
    orderMove(sim, unit, at.x + 28, at.y + 2)
    const points = sim.world.get(unit, Path)!.points
    sim.world.destroy(unit)
    let count = 0
    for (let i = 0; i < points.length; i += 2) if (Math.floor(points[i + 1]) === row) count++
    return count
  }
  expect(onRoad('buggy')).toBeGreaterThan(0)
  expect(onRoad('tank')).toBe(0)
})

test('дорогу ищут в обзоре юнита, а показалась она на ходу — путь перестраивается с ней', () => {
  const sim = createSim(options)
  let at = { x: 0, y: 0 }
  search: for (let ty = -200; ty < 200; ty++) {
    for (let tx = -200; tx < 200; tx++) {
      let ok = true
      for (let yy = ty; yy < ty + 7 && ok; yy++) for (let xx = tx; xx < tx + 40 && ok; xx++) ok = terrainAt(sim.land, xx, yy) === Terrain.Rock
      if (ok) {
        at = { x: tx, y: ty }
        break search
      }
    }
  }
  const buggy = spawnUnit(sim, 'buggy', 1, at.x + 1, at.y + 2)
  // Дорога далеко за пределами обзора: путь прокладывается без неё.
  for (let tx = at.x + 30; tx < at.x + 39; tx++) lay(sim, 'road', tx, at.y + 5)
  orderMove(sim, buggy, at.x + 38, at.y + 2)
  expect(sim.world.get(buggy, Path)!.roads).toBe(false)
  // Рядом с юнитом легла дорога — он её замечает и прокладывает путь с ней.
  for (let tx = at.x + 2; tx < at.x + 30; tx++) lay(sim, 'road', tx, at.y + 5)
  for (let i = 0; i < 25; i++) sim.advance(1 / 20)
  expect(sim.world.get(buggy, Path)?.roads).toBe(true)
})

test('готовое покрытие — слой карты: переживает сохранение, а сохранённое сущностями уходит в слой при загрузке', () => {
  const { sim, x, y } = start()
  lay(sim, 'road', x + 6, y + 9)
  // Так готовое покрытие хранилось до слоя: сущностью.
  sim.world.spawn(Position({ x: x + 7, y: y + 9 }), Pave({ kind: 'foundation', done: true, work: 1 }), Owner({ player: 1 }))
  const loaded = createSim(throughJson(sim.save()))
  expect(isPaved(loaded, 'road', x + 6, y + 9)).toBe(true)
  expect(isPaved(loaded, 'foundation', x + 7, y + 9)).toBe(true)
  expect(paveOwnerAt(loaded, x + 7, y + 9)).toBe(1)
  expect(loaded.world.count(Pave)).toBe(0)
})

test('фундамент кладут и под своё здание: строители работают с края; дорогу под здание и фундамент под чужое — нельзя', () => {
  const { sim, core, builders } = start()
  const at = sim.world.get(core, Position)!
  expect(canPave(sim, 1, 'road', at.x + 1, at.y + 1)).toBe(false)
  expect(canPave(sim, 2, 'foundation', at.x + 1, at.y + 1)).toBe(false)
  const tiles: number[] = []
  for (let dy = 0; dy < 3; dy++) for (let dx = 0; dx < 3; dx++) tiles.push(at.x + dx, at.y + dy)
  sim.send(1, { type: 'pave', kind: 'foundation', tiles, builders })
  seconds(sim, 30)
  for (let i = 0; i < tiles.length; i += 2) expect(isPaved(sim, 'foundation', tiles[i], tiles[i + 1])).toBe(true)
})

test('на дороге не строят: она для транспорта; фундамент меняют на дорогу и обратно, прежнее действует, пока новое не готово', () => {
  const { sim, builders, x, y } = start()
  const at = { x: x + 7, y: y + 4 }
  expect(canPlace(sim, 'generator', at.x, at.y)).toBe(true)
  lay(sim, 'road', at.x, at.y)
  expect(canPlace(sim, 'generator', at.x, at.y)).toBe(false)
  expect(canPlace(sim, 'pipe', at.x, at.y)).toBe(false)
  // Ту же дорогу второй раз не кладут, чужую не меняют, свою на фундамент — можно.
  expect(canPave(sim, 1, 'road', at.x, at.y)).toBe(false)
  expect(canPave(sim, 2, 'foundation', at.x, at.y)).toBe(false)
  expect(canPave(sim, 1, 'foundation', at.x, at.y)).toBe(true)
  sim.send(1, { type: 'pave', kind: 'foundation', tiles: [at.x, at.y], builders })
  seconds(sim, TICK)
  expect(isPaved(sim, 'road', at.x, at.y)).toBe(true)
  seconds(sim, 15)
  expect(isPaved(sim, 'foundation', at.x, at.y)).toBe(true)
  expect(isPaved(sim, 'road', at.x, at.y)).toBe(false)
  expect(canPlace(sim, 'generator', at.x, at.y)).toBe(true)
  // И обратно.
  sim.send(1, { type: 'pave', kind: 'road', tiles: [at.x, at.y], builders })
  seconds(sim, 15)
  expect(isPaved(sim, 'road', at.x, at.y)).toBe(true)
})

test('один приказ снимает всю выбранную полосу, продолжает начатое и сохраняет чужую дорогу', () => {
  const sim = createSim({ generator: { ...DEFAULT_SETTINGS.generator, blank: true }, size: 64, rules: { techTree: false } })
  const builder = spawnUnit(sim, 'builder', 1, 4, 5)
  for (const x of [0, 1, 4]) lay(sim, 'road', x, 0)
  lay(sim, 'foundation', 3, 0)
  sim.paving.lay(2, 0, paveCode('road', 2))

  sim.send(1, { type: 'unpave', tiles: [0, 0], builders: [builder] })
  sim.advance(TICK)
  const first = sim.paving.at(0, 0)
  expect(first).toBeDefined()
  // Первая работа уже идёт. В полосе есть повтор, пустой тайл, фундамент и дорога другого игрока.
  sim.send(1, { type: 'unpave', tiles: [0, 0, 1, 0, 2, 0, 3, 0, 3, 0, 4, 0, 5, 0], builders: [builder] })
  sim.advance(TICK)
  expect(sim.paving.at(0, 0)).toBe(first)
  expect(sim.world.count(Pave)).toBe(4)
  for (const game of [sim, createSim(throughJson(sim.save()))]) {
    seconds(game, 30)
    for (const x of [0, 1, 3, 4, 5]) expect(game.paving.laid(x, 0)).toBe(NO_PAVE)
    expect(game.paving.laid(2, 0)).toBe(paveCode('road', 2))
    expect(game.world.count(Pave)).toBe(0)
  }
})
