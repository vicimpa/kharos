import { expect, test } from 'bun:test'
import type { Entity } from '@kharos/engine/ecs'
import { DEFAULT_CONFIG, Terrain, isCliffFoot, terrainAt } from '@kharos/engine/terrain'
import { type Sim, type SimEvent, createSim } from '@kharos/sim'
import {
  BUILDINGS, BUILD_RATE, CORE, WORK_RADIUS, awaitsMaterials, canBuild, canPlace, freeCredits, isUnlocked,
  placeBuilding, siteAt, siteTicks, wallStroke,
} from '@kharos/sim/base'
import { Building, Builds, Health, Inventory, Owner, Player, Position, Site, Unit } from '@kharos/sim/components'
import { REWARDS, TOPICS, addCredits, creditsOf, grantResearch, rewardsOf } from '@kharos/sim/economy'
import { isWalkable, spawnStartingUnits, spawnUnit } from '@kharos/sim/units'
import { throughJson } from '../../fixtures/throughJson'
import { addBuilders } from '../../fixtures/world'
import { TICK, seconds } from '../../fixtures/time'

const options = { generator: DEFAULT_CONFIG, size: 1024, rules: { techTree: false } }

function unitsOf(sim: Sim, type: string) {
  const found: Entity[] = []
  for (const [entity, unit] of sim.world.query(Unit)) if (unit.type === type) found.push(entity)
  return found
}

function coreOf(sim: Sim) {
  for (const [entity, building, owner] of sim.world.query(Building, Owner)) {
    if (building.type === CORE && owner.player === 1) return entity
  }
  throw new Error('Главного здания нет')
}

/** Сторона квадрата сплошной скалы без обрывов, на котором ставится тестовая база. */
const PLATEAU = 12

/** Симуляция, где игрок 1 уже развернул главное здание на просторной скале; рядом два строителя и место под генератор. */
function start() {
  const sim = createSim(options)
  const rock = (x: number, y: number) => {
    for (let tileY = y; tileY < y + PLATEAU; tileY++) {
      for (let tileX = x; tileX < x + PLATEAU; tileX++) {
        if (terrainAt(sim.land, tileX, tileY) !== Terrain.Rock || isCliffFoot(sim.land, tileX, tileY)) return false
      }
    }
    return true
  }
  for (let y = 0; y < 400; y++) {
    for (let x = 0; x < 400; x++) {
      if (!rock(x, y)) continue
      spawnStartingUnits(sim, 1, x + 2, y + 2)
      addBuilders(sim, 1, x + 2, y + 2)
      sim.send(1, { type: 'deploy', unit: unitsOf(sim, 'mcv')[0] })
      seconds(sim, 6)
      return { sim, core: coreOf(sim), builders: unitsOf(sim, 'builder'), site: { x: x + 7, y: y + 4 } }
    }
  }
  throw new Error('В мире не нашлось места под базу')
}

test('строитель возводит здание: кредиты списаны по ходу, площадка проходима, готовое здание занимает тайлы', () => {
  const { sim, builders, site } = start()
  const credits = creditsOf(sim, 1)
  sim.send(1, { type: 'build', building: 'generator', x: site.x, y: site.y, builders: [builders[0]] })
  sim.advance(TICK)
  // Закладка ничего не списывает, но обещает цену стройке: свободных кредитов меньше.
  expect(creditsOf(sim, 1)).toBe(credits)
  expect(freeCredits(sim, 1)).toBe(credits - BUILDINGS.generator.cost)
  const entity = siteAt(sim, site.x + 1, site.y + 1)!
  expect(sim.world.get(entity, Site)).toEqual({ type: 'generator', progress: 0, demolish: false, undo: false })
  // Пока строитель не доехал, площадка никому не мешает, но второе здание на неё не поставить.
  expect(isWalkable(sim, site.x, site.y)).toBe(true)
  expect(canBuild(sim, 1, 'metalYard', site.x, site.y)).toBe(false)
  expect(sim.world.get(builders[0], Builds)).toMatchObject({ site: entity })

  seconds(sim, 8)
  expect(sim.world.has(entity, Building)).toBe(true)
  expect(isWalkable(sim, site.x, site.y)).toBe(false)
  expect(sim.world.has(entity, Site)).toBe(true)

  // События каждого advance — его собственные: копятся здесь, чтобы найти среди них конец стройки.
  const events: SimEvent[] = []
  const advance = sim.advance
  sim.advance = (time) => {
    const ticks = advance(time)
    events.push(...sim.events)
    return ticks
  }
  seconds(sim, BUILDINGS.generator.cost / BUILD_RATE)
  expect(sim.world.has(entity, Site)).toBe(false)
  // Готовое здание — событие для модов, ровно одно.
  const position = sim.world.get(entity, Position)!
  expect(events.filter((event) => event.type === 'built')).toEqual([{ type: 'built', entity, player: 1, building: 'generator', x: position.x, y: position.y }])
  // Списано по ходу — цена целиком; назад пришли награда за электростанцию и доход главного здания за стройку.
  const spent = credits + REWARDS.generator - creditsOf(sim, 1)
  expect(spent).toBeLessThanOrEqual(BUILDINGS.generator.cost)
  expect(spent).toBeGreaterThan(BUILDINGS.generator.cost - 40)
  expect(sim.world.get(entity, Health)!.value).toBe(sim.world.get(entity, Health)!.max)
  expect(sim.world.get(entity, Building)!.type).toBe('generator')
  // Первый генератор приносит награду.
  expect(rewardsOf(sim, 1)).toEqual(['deploy', 'generator'])
  expect(sim.world.has(builders[0], Builds)).toBe(false)
  expect(siteAt(sim, site.x, site.y)).toBeUndefined()
})

test('два строителя строят вдвое быстрее одного', () => {
  const progress = (count: number) => {
    const { sim, builders, site } = start()
    // Лишнего строителя убираем: свободный сам пришёл бы помогать.
    for (const builder of builders.slice(count)) sim.world.destroy(builder)
    sim.send(1, { type: 'build', building: 'generator', x: site.x, y: site.y, builders: builders.slice(0, count) })
    seconds(sim, 6)
    const entity = sim.occupancy.at(site.x, site.y)!
    const before = sim.world.get(entity, Site)!.progress
    seconds(sim, 2)
    return sim.world.get(entity, Site)!.progress - before
  }
  expect(progress(1)).toBeCloseTo(40, 6)
  expect(progress(2)).toBeCloseTo(80, 6)
})

test('свои юниты уходят с площадки, и только потом начинается стройка', () => {
  const { sim, builders, site } = start()
  const [soldier] = unitsOf(sim, 'infantry')
  sim.send(1, { type: 'move', units: [soldier], x: site.x, y: site.y })
  sim.send(1, { type: 'move', units: [builders[1]], x: site.x + 1, y: site.y + 1 })
  seconds(sim, 10)
  const inside = (entity: Entity) => {
    const position = sim.world.get(entity, Position)!
    return position.x >= site.x && position.x < site.x + 2 && position.y >= site.y && position.y < site.y + 2
  }
  expect(inside(soldier)).toBe(true)
  expect(inside(builders[1])).toBe(true)
  sim.send(1, { type: 'build', building: 'generator', x: site.x, y: site.y, builders: [builders[0]] })
  seconds(sim, 10)
  // Ушёл и пехотинец, и строитель, стоявший на площадке без дела.
  expect(inside(soldier)).toBe(false)
  expect(inside(builders[1])).toBe(false)
  expect(sim.occupancy.at(site.x, site.y)).toBeDefined()
})

test('чужой юнит на площадке держит стройку, пока не уйдёт', () => {
  const { sim, builders, site } = start()
  const stranger = spawnUnit(sim, 'infantry', 0, site.x, site.y)
  sim.send(1, { type: 'build', building: 'generator', x: site.x, y: site.y, builders })
  seconds(sim, 10)
  const entity = siteAt(sim, site.x, site.y)!
  // Чужого не выгнали, стройка не началась, тайлы свободны.
  expect(Math.floor(sim.world.get(stranger, Position)!.x)).toBe(site.x)
  expect(sim.world.has(entity, Building)).toBe(false)
  expect(sim.world.get(entity, Site)!.progress).toBe(0)
  expect(sim.occupancy.at(site.x, site.y)).toBeUndefined()

  sim.send(0, { type: 'move', units: [stranger], x: site.x - 3, y: site.y })
  seconds(sim, 5)
  expect(sim.world.has(entity, Building)).toBe(true)
  expect(sim.world.get(entity, Site)!.progress).toBeGreaterThan(0)
})

test('строить можно только в радиусе контроля и только строителями, а закладывать — и без кредитов', () => {
  const { sim, builders, site } = start()
  // Кредитов — ровно на четыре электростанции с небольшим остатком.
  for (const [entity, player] of sim.world.query(Player)) if (player.id === 1) sim.world.set(entity, Player, { credits: 4 * BUILDINGS.generator.cost + 100 })
  const credits = creditsOf(sim, 1)
  expect(canBuild(sim, 1, 'generator', site.x + 60, site.y)).toBe(false)
  expect(canBuild(sim, 2, 'generator', site.x, site.y)).toBe(false)
  // Главное здание строители не возводят: его привозит MCV.
  expect(canBuild(sim, 1, CORE, site.x, site.y)).toBe(false)
  expect(canBuild(sim, 1, CORE, site.x + 60, site.y)).toBe(false)
  sim.send(2, { type: 'build', building: 'generator', x: site.x, y: site.y, builders })
  sim.send(1, { type: 'build', building: 'windtrap', x: site.x, y: site.y, builders })
  sim.advance(TICK)
  expect(siteAt(sim, site.x, site.y)).toBeUndefined()
  expect(creditsOf(sim, 1)).toBe(credits)

  // Пехотинец и чужой строитель на стройку не идут.
  const stranger = spawnUnit(sim, 'builder', 2, site.x - 1, site.y)
  sim.send(1, { type: 'build', building: 'generator', x: site.x, y: site.y, builders: [...unitsOf(sim, 'infantry'), stranger] })
  sim.advance(TICK)
  expect(siteAt(sim, site.x, site.y)).toBeDefined()
  expect(sim.world.count(Builds)).toBe(0)

  // Площадки можно закладывать и без строителей: каждая обещает свою цену из свободных кредитов.
  for (const y of [site.y - 3, site.y + 3, site.y + 6]) {
    expect(canBuild(sim, 1, 'generator', site.x, y)).toBe(true)
    sim.send(1, { type: 'build', building: 'generator', x: site.x, y, builders: [] })
    sim.advance(TICK)
  }
  expect(sim.world.count(Site)).toBe(4)
  expect(creditsOf(sim, 1)).toBe(credits)
  expect(freeCredits(sim, 1)).toBe(credits - 4 * BUILDINGS.generator.cost)

  // Пятая закладывается, хотя на неё не хватит: платят по ходу, и она подождёт кредитов.
  sim.send(1, { type: 'build', building: 'generator', x: site.x + 3, y: site.y, builders: [] })
  sim.advance(TICK)
  expect(sim.world.count(Site)).toBe(5)
  expect(creditsOf(sim, 1)).toBe(credits)
})

test('отмена разбирает недостроенное и возвращает кредиты по ходу, а приказ идти снимает строителя со стройки', () => {
  const { sim, builders, site } = start()
  const credits = creditsOf(sim, 1)
  sim.send(1, { type: 'build', building: 'generator', x: site.x, y: site.y, builders })
  seconds(sim, 7)
  const entity = sim.occupancy.at(site.x, site.y)!
  sim.send(1, { type: 'move', units: [builders[0]], x: site.x - 3, y: site.y })
  sim.send(2, { type: 'cancelBuild', site: entity })
  sim.advance(TICK)
  expect(sim.world.has(builders[0], Builds)).toBe(false)
  expect(sim.world.has(builders[1], Builds)).toBe(true)
  expect(sim.world.alive(entity)).toBe(true)

  // Строителя можно вернуть на стройку.
  sim.send(1, { type: 'assist', units: [builders[0]], site: entity })
  sim.advance(TICK)
  expect(sim.world.get(builders[0], Builds)).toMatchObject({ site: entity })

  // Отмена не убирает здание сразу: строители его разбирают, и уплаченное возвращается по ходу.
  const paid = credits - creditsOf(sim, 1)
  expect(paid).toBeGreaterThan(0)
  sim.send(1, { type: 'cancelBuild', site: entity })
  seconds(sim, 0.2)
  expect(sim.world.alive(entity)).toBe(true)
  expect(sim.world.get(entity, Site)).toMatchObject({ demolish: true, undo: true })
  expect(credits - creditsOf(sim, 1)).toBeLessThan(paid)
  seconds(sim, 8)
  expect(sim.world.alive(entity)).toBe(false)
  // Вернулось всё; сверх того — кредит-другой, который за это время принесло главное здание.
  expect(creditsOf(sim, 1) - credits).toBeGreaterThanOrEqual(-1)
  expect(creditsOf(sim, 1) - credits).toBeLessThan(5)
  expect(isWalkable(sim, site.x, site.y)).toBe(true)
  expect(sim.world.count(Builds)).toBe(0)
})

test('разбор отменённой стройки не отменить; площадку без начатой работы убирают сразу', () => {
  const { sim, builders, site } = start()
  sim.send(1, { type: 'build', building: 'generator', x: site.x, y: site.y, builders })
  seconds(sim, 8)
  const entity = sim.occupancy.at(site.x, site.y)!
  sim.send(1, { type: 'cancelBuild', site: entity })
  seconds(sim, 0.5)
  const left = sim.world.get(entity, Site)!.progress
  sim.send(1, { type: 'cancelBuild', site: entity })
  seconds(sim, 0.5)
  expect(sim.world.get(entity, Site)).toMatchObject({ demolish: true, undo: true })
  expect(sim.world.get(entity, Site)!.progress).toBeLessThan(left)

  // Площадка без начатой работы ничего не стоила — она исчезает сразу.
  sim.send(1, { type: 'build', building: 'generator', x: site.x, y: site.y + 4, builders: [] })
  sim.advance(TICK)
  const plot = siteAt(sim, site.x, site.y + 4)!
  sim.send(1, { type: 'cancelBuild', site: plot })
  sim.advance(TICK)
  expect(sim.world.alive(plot)).toBe(false)
})

test('без главного здания стройка стоит, готовые здания остаются', () => {
  const { sim, core, builders, site } = start()
  sim.send(1, { type: 'build', building: 'generator', x: site.x, y: site.y, builders: [builders[0]] })
  sim.send(1, { type: 'pack', building: core })
  seconds(sim, 10.5)
  const entity = sim.occupancy.at(site.x, site.y)!
  const frozen = sim.world.get(entity, Site)!.progress
  expect(frozen).toBeGreaterThan(0)
  seconds(sim, 5)
  expect(sim.world.get(entity, Site)!.progress).toBe(frozen)
  expect(canBuild(sim, 1, 'metalYard', site.x, site.y + 3)).toBe(false)

  // Развернулся на прежнем месте — стройка продолжается.
  sim.send(1, { type: 'deploy', unit: unitsOf(sim, 'mcv')[0] })
  seconds(sim, 20)
  expect(sim.world.has(entity, Site)).toBe(false)
  expect(sim.world.has(entity, Building)).toBe(true)
})

test('сохранение посреди стройки продолжается так же', () => {
  const { sim, builders, site } = start()
  sim.send(1, { type: 'build', building: 'generator', x: site.x, y: site.y, builders })
  seconds(sim, 7)
  const copy = createSim(throughJson(sim.save()))
  seconds(sim, 12)
  seconds(copy, 12)
  expect(copy.save()).toEqual(sim.save())
  expect(copy.world.count(Site)).toBe(0)
})

test('свободный строитель сам берётся за стройку рядом, а за далёкую и за стройку вне зоны — нет', () => {
  const { sim, core, builders, site } = start()
  sim.world.destroy(builders[1])
  sim.send(1, { type: 'build', building: 'generator', x: site.x, y: site.y, builders: [] })
  seconds(sim, 1.1)
  const entity = siteAt(sim, site.x, site.y)!
  expect(sim.world.get(builders[0], Builds)).toMatchObject({ site: entity })
  seconds(sim, 6)
  expect(sim.world.get(entity, Site)!.progress).toBeGreaterThan(0)

  // Приказ идти снимает его со стройки; уехав дальше WORK_RADIUS, он не возвращается.
  const position = sim.world.get(builders[0], Position)!
  spawnUnit(sim, 'builder', 1, site.x + WORK_RADIUS + 6, site.y)
  const far = unitsOf(sim, 'builder').find((builder) => builder !== builders[0])!
  seconds(sim, 2)
  expect(sim.world.has(far, Builds)).toBe(false)

  // Главное здание свёрнуто — стройка стоит, и браться за неё незачем.
  sim.send(1, { type: 'pack', building: core })
  seconds(sim, 10.1)
  sim.send(1, { type: 'move', units: [builders[0]], x: Math.floor(position.x) - 1, y: Math.floor(position.y) })
  seconds(sim, 3)
  expect(sim.world.has(builders[0], Builds)).toBe(false)
})

test('дерево технологий: после главного здания — электростанция, после неё шахта, лаборатория и радар, переработка и военное — ещё и после исследований', () => {
  const { sim, site } = start()
  sim.rules.techTree = true
  expect(isUnlocked(sim, 1, 'generator')).toBe(true)
  // Стену и радар открывают ещё и исследования.
  expect(isUnlocked(sim, 1, 'wall')).toBe(false)
  for (const [entity, player] of sim.world.query(Player)) if (player.id === 1) sim.world.set(entity, Player, { research: ['walls', 'radar'] })
  expect(isUnlocked(sim, 1, 'wall')).toBe(true)
  for (const type of ['matter', 'mine', 'radar', 'smelter', 'factory', 'turret', 'rocketTurret'] as const) expect(isUnlocked(sim, 1, type)).toBe(false)
  expect(canBuild(sim, 1, 'radar', site.x, site.y)).toBe(false)

  // Недостроенная электростанция ничего не открывает, готовая — открывает.
  sim.send(1, { type: 'build', building: 'generator', x: site.x, y: site.y, builders: unitsOf(sim, 'builder') })
  sim.advance(TICK)
  expect(isUnlocked(sim, 1, 'radar')).toBe(false)
  const generator = placeBuilding(sim.world, 'generator', site.x - 3, site.y + 4, 1)
  expect(isUnlocked(sim, 1, 'radar')).toBe(true)
  expect(isUnlocked(sim, 1, 'mine')).toBe(true)
  expect(isUnlocked(sim, 1, 'lab')).toBe(true)
  // Переработку открывает электростанция и исследование своей руды.
  for (const type of ['smelter', 'siliconWorks', 'distillery', 'enricher'] as const) expect(isUnlocked(sim, 1, type)).toBe(false)
  for (const [entity, player] of sim.world.query(Player)) if (player.id === 1) sim.world.set(entity, Player, { research: [...TOPICS] })
  for (const type of ['smelter', 'siliconWorks', 'distillery', 'enricher'] as const) expect(isUnlocked(sim, 1, type)).toBe(true)
  expect(isUnlocked(sim, 1, 'factory')).toBe(false)
  // Чужое здание не в счёт.
  expect(isUnlocked(sim, 2, 'radar')).toBe(false)

  placeBuilding(sim.world, 'radar', site.x + 3, site.y + 4, 1)
  for (const type of ['barracks', 'factory', 'airfield', 'turret', 'rocketTurret'] as const) expect(isUnlocked(sim, 1, type)).toBe(true)
  expect(isUnlocked(sim, 1, 'repairStation')).toBe(false)
  // Снесли электростанцию — новый радар не заложить, но военное держится на стоящем радаре.
  sim.world.destroy(generator)
  expect(isUnlocked(sim, 1, 'radar')).toBe(false)
  expect(isUnlocked(sim, 1, 'barracks')).toBe(true)
  // Главное здание строителям недоступно никогда: его привозит MCV.
  expect(isUnlocked(sim, 1, CORE)).toBe(false)
})

test('после исследования плавки строитель может поставить склад металла первым', () => {
  const { sim, builders, site } = start()
  try {
    sim.rules.techTree = true
    placeBuilding(sim.world, 'generator', site.x - 3, site.y + 4, 1)
    const build = () => {
      sim.send(1, { type: 'build', building: 'metalYard', ...site, builders })
      sim.advance(TICK)
    }
    build()
    expect(siteAt(sim, site.x, site.y)).toBeUndefined()
    grantResearch(sim, 1, ['metalOre'])
    build()
    const yard = siteAt(sim, site.x, site.y)!
    expect(sim.world.get(yard, Site)?.type).toBe('metalYard')
    seconds(sim, 20)
    expect(sim.world.get(yard, Building)?.type).toBe('metalYard')
    expect(sim.world.has(yard, Site)).toBe(false)
    expect(isUnlocked(sim, 1, 'spaceport')).toBe(false)
  } finally { sim.destroy() }
})

test('первая плавильня снабжает строительство станции без завода стройблоков', () => {
  const { sim, builders, site } = start()
  try {
    sim.rules.techTree = true
    grantResearch(sim, 1, ['metalOre'])
    expect(isUnlocked(sim, 1, 'requestStation')).toBe(false)
    const smelter = placeBuilding(sim.world, 'smelter', site.x - 3, site.y + 4, 1)
    sim.world.get(smelter, Inventory)!.items.metal = 10
    expect(isUnlocked(sim, 1, 'requestStation')).toBe(true)
    sim.send(1, { type: 'build', building: 'requestStation', ...site, builders })
    sim.advance(TICK)
    const station = siteAt(sim, site.x, site.y)!
    expect(sim.world.get(station, Inventory)?.limits).toEqual({ metal: 10 })
    seconds(sim, 45)
    expect(sim.world.has(station, Site)).toBe(false)
    expect(sim.world.get(station, Building)?.type).toBe('requestStation')
  } finally { sim.destroy() }
})

test('заложенная по прежней смете станция после загрузки достраивается за четыре блока', () => {
  const { sim, builders, site } = start()
  try {
    sim.send(1, { type: 'build', building: 'requestStation', ...site, builders })
    sim.advance(TICK)
    const station = siteAt(sim, site.x, site.y)!
    sim.world.set(station, Inventory, { capacity: 4, accepts: ['blocks'], limits: { blocks: 4 }, items: { blocks: 2 } })
    const yard = placeBuilding(sim.world, 'blockYard', site.x - 3, site.y + 4, 1)
    sim.world.get(yard, Inventory)!.items.blocks = 2
    const copy = createSim(throughJson(sim.save()))
    try {
      seconds(copy, 45)
      expect(copy.world.get(station, Building)?.type).toBe('requestStation')
      expect(copy.world.has(station, Site)).toBe(false)
      expect(copy.world.get(yard, Inventory)!.items.blocks).toBeCloseTo(0)
    } finally { copy.destroy() }
  } finally { sim.destroy() }
})

test('стройка, которая ждёт материалов, строителя не держит: он уходит на другую работу рядом', () => {
  const { sim, builders, site } = start()
  // Грузовиков нет — металл космопорту не привезут.
  for (const truck of unitsOf(sim, 'truck')) sim.world.destroy(truck)
  const [builder, ...rest] = builders
  for (const other of rest) sim.world.destroy(other)
  sim.send(1, { type: 'build', building: 'spaceport', x: site.x, y: site.y, builders: [builder] })
  seconds(sim, 1)
  const waiting = siteAt(sim, site.x, site.y)!
  expect(sim.world.get(builder, Builds)?.site).toBe(waiting)
  // Рядом — электростанция, ей материалы не нужны; заложена без строителей.
  sim.send(1, { type: 'build', building: 'generator', x: site.x + 4, y: site.y, builders: [] })
  seconds(sim, 1)
  const ready = siteAt(sim, site.x + 4, site.y)!
  seconds(sim, 15)
  // Электростанцию строит он — или уже построил.
  expect(!sim.world.has(ready, Site) || sim.world.get(builder, Builds)?.site === ready).toBe(true)
  expect(sim.world.has(ready, Building)).toBe(true)
})

test('стройка, которой не хватает лишь погрешности материалов, достраивается', () => {
  const { sim, builders, site } = start()
  sim.send(1, { type: 'build', building: 'spaceport', x: site.x, y: site.y, builders })
  seconds(sim, 1)
  const building = siteAt(sim, site.x, site.y)!
  // Луч переносит груз долями: на площадке может оказаться на крошку меньше нужного.
  sim.world.get(building, Inventory)!.items.metal = BUILDINGS.spaceport.materials!.metal! - 5e-7
  seconds(sim, 120)
  expect(sim.world.has(building, Site)).toBe(false)
})

test('стройка, которой до конца осталась лишь крошка счёта, не ждёт материалов и достраивается', () => {
  const { sim, builders, site } = start()
  sim.send(1, { type: 'build', building: 'generator', x: site.x, y: site.y, builders: [builders[0]] })
  seconds(sim, 8)
  const entity = siteAt(sim, site.x + 1, site.y + 1)!
  expect(sim.world.has(entity, Building) && sim.world.has(entity, Site)).toBe(true)
  // Доли работы сложились в 399,99999999999966 из 400, а строители как раз ушли.
  sim.world.get(entity, Site)!.progress = siteTicks('generator', TICK) - 3e-13
  sim.world.get(entity, Health)!.value = sim.world.get(entity, Health)!.max
  for (const builder of builders) sim.world.remove(builder, Builds)
  expect(awaitsMaterials(sim, entity)).toBe(false)
  seconds(sim, 10)
  expect(sim.world.has(entity, Site)).toBe(false)
})

test('стена протяжкой: закладывается по тайлам, занятое пропускается, без кредитов — тоже', () => {
  const stroke = (credits: number) => {
    const sim = createSim(options)
    let at: { x: number; y: number } | undefined
    for (let y = -200; y < 200 && !at; y++) {
      for (let x = -200; x < 200 && !at; x++) {
        let ok = true
        for (let tx = x; tx < x + 10 && ok; tx++) ok = canPlace(sim, 'wall', tx, y)
        if (ok) at = { x, y }
      }
    }
    const { x, y } = at!
    placeBuilding(sim.world, 'wall', x + 4, y, 1)
    addCredits(sim, 1, credits - creditsOf(sim, 1))
    const tiles: number[] = []
    for (let tx = x; tx < x + 10; tx++) tiles.push(tx, y)
    // Повтор тайла в протяжке второй раз не кладётся.
    tiles.push(x, y)
    expect(wallStroke(sim, 1, tiles).filter(Boolean).length).toBe(9)
    sim.send(1, { type: 'walls', tiles, builders: [] })
    seconds(sim, TICK)
    let sites = 0
    for (const [, site] of sim.world.query(Site)) if (site.type === 'wall') sites++
    return { sites, left: freeCredits(sim, 1) }
  }
  expect(stroke(BUILDINGS.wall.cost * 20)).toEqual({ sites: 9, left: BUILDINGS.wall.cost * 11 })
  // Платят по ходу стройки: протяжка ложится целиком, недостающее стройки подождут.
  expect(stroke(BUILDINGS.wall.cost * 4)).toEqual({ sites: 9, left: -BUILDINGS.wall.cost * 5 })
})

test('недостроенное здание держит удар по построенному: урон откатывает стройку, отмена разбором возвращает цену того, что стоит', () => {
  const { sim, builders, site } = start()
  const credits = creditsOf(sim, 1)
  sim.send(1, { type: 'build', building: 'generator', x: site.x, y: site.y, builders })
  const total = siteTicks('generator', TICK)
  let entity: Entity | undefined
  for (let i = 0; i < 600; i++) {
    sim.advance(TICK)
    entity = sim.occupancy.at(site.x, site.y)
    if (entity !== undefined && sim.world.get(entity, Site)!.progress >= total / 2) break
  }
  const health = () => sim.world.get(entity!, Health)!
  const share = () => sim.world.get(entity!, Site)!.progress / total
  // Прочность — доля построенного, списано — та же доля цены (с точностью до дохода главного здания за стройку).
  expect(health().value / health().max).toBeCloseTo(share(), 2)
  expect(credits - creditsOf(sim, 1)).toBeGreaterThan(BUILDINGS.generator.cost * share() - 20)
  expect(credits - creditsOf(sim, 1)).toBeLessThanOrEqual(BUILDINGS.generator.cost * share() + 1)

  // Удар сносит половину построенного: стройка откатывается, строить и платить снова.
  health().value = (health().max * share()) / 2
  sim.advance(TICK)
  expect(share()).toBeLessThan(0.3)
  const standing = share()
  const before = creditsOf(sim, 1)
  sim.send(1, { type: 'cancelBuild', site: entity! })
  seconds(sim, 10)
  expect(sim.world.alive(entity!)).toBe(false)
  const back = creditsOf(sim, 1) - before
  expect(back).toBeGreaterThan(BUILDINGS.generator.cost * standing - 20)
  expect(back).toBeLessThan(BUILDINGS.generator.cost * 0.3)
})

test('без кредитов стройка стоит, но новую закладывать можно', () => {
  const { sim, builders, site } = start()
  sim.send(1, { type: 'build', building: 'generator', x: site.x, y: site.y, builders })
  seconds(sim, 8)
  const entity = sim.occupancy.at(site.x, site.y)!
  // Деньги ушли на другое: стройка встаёт там, где кончились.
  for (const [player, data] of sim.world.query(Player)) if (data.id === 1) sim.world.set(player, Player, { credits: 0, earned: 0 })
  const stuck = sim.world.get(entity, Site)!.progress
  seconds(sim, 1)
  expect(sim.world.get(entity, Site)!.progress).toBeLessThan(stuck + 2)
  expect(freeCredits(sim, 1)).toBeLessThan(0)
  expect(canBuild(sim, 1, 'generator', site.x, site.y + 4)).toBe(true)
  sim.send(1, { type: 'build', building: 'generator', x: site.x, y: site.y + 4, builders: [] })
  sim.advance(TICK)
  expect(sim.world.count(Site)).toBe(2)
})

test('строитель, которого обступили свои, сходит с площадки трубы у здания, и труба строится', () => {
  const { sim, core, builders } = start()
  grantResearch(sim, 1, ['pipes'])
  const at = sim.world.get(core, Position)!
  // Тайл над правым краем главного здания: снизу — здание, справа — своя труба, слева — багги, сверху — второй строитель.
  const x = at.x + 2
  const y = at.y - 1
  placeBuilding(sim.world, 'pipe', x + 1, y, 1)
  spawnUnit(sim, 'buggy', 1, x - 1, y)
  for (const builder of builders) sim.world.destroy(builder)
  const [inside, above] = [spawnUnit(sim, 'builder', 1, x, y), spawnUnit(sim, 'builder', 1, x, y - 1)]
  sim.send(1, { type: 'pipes', tiles: [x, y], builders: [above, inside] })
  seconds(sim, 15)
  const pipe = sim.occupancy.at(x, y)
  expect(pipe).toBeDefined()
  expect(sim.world.get(pipe!, Building)?.type).toBe('pipe')
  expect(sim.world.has(pipe!, Site)).toBe(false)
})
