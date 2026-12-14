import { expect, test } from 'bun:test'
import type { Entity } from '@kharos/engine/ecs'
import { createSim } from '@kharos/sim'
import { placeBuilding } from '@kharos/sim/base'
import { Airlift, Boarding, Collection, Inventory, SupplyLine } from '@kharos/sim/components'
import { addCredits, grantResearch } from '@kharos/sim/economy'
import { UNIT_TYPES, flies, spawnUnit } from '@kharos/sim/units'
import { CameraMotion } from '@kharos/web/game/camera/motion'
import { readHud } from '@kharos/web/game/hud/read'
import { createMapActions } from '@kharos/web/game/input/mapActions'
import { createSelectionControls } from '@kharos/web/game/input/selection'
import { finishTarget } from '@kharos/web/game/input/targeting'
import { createScene, sendCommand, setTargeting } from '@kharos/web/game/scene'
import { DEFAULT_SETTINGS } from '@kharos/web/settings'
import type { Actions, Page } from '@kharos/web/ui/commands/grid'
import { commandsOf } from '@kharos/web/ui/commands/pages'

function field(techTree = false) {
  const sim = createSim({ size: 128, fog: false, generator: { ...DEFAULT_SETTINGS.generator, blank: true }, rules: { techTree } })
  addCredits(sim, 1, 2000)
  placeBuilding(sim.world, 'command', -12, -8, 1)
  const scene = createScene(sim, 1, DEFAULT_SETTINGS)
  const selection = createSelectionControls(scene, new CameraMotion(scene.camera))
  const map = createMapActions(scene, selection)
  let page: Page = 'root'
  const none = () => {}
  const actions: Actions = {
    send: command => sendCommand(scene, command),
    freight: pick => { page = 'root'; setTargeting(scene, { type: 'freight', pick }) },
    open: next => { page = next },
    route: none, serve: none, carry: none, place: none, pave: none, patrol: none, aim: none,
    deploy: none, tech: none, draft: none, pick: none,
  }
  const select = (...entities: Entity[]) => { page = 'root'; selection.select(entities, false) }
  const tick = () => sim.advance(sim.time.step)
  const point = (x: number, y: number) => map.primary({ x, y }, { shiftKey: false })
  const slots = () => commandsOf(readHud(scene), page, actions)
  const press = (label: string) => {
    const button = slots().find(item => item?.label === label)
    expect(button).toBeTruthy()
    expect(button?.disabled).toBeFalsy()
    button!.run()
  }
  const box = (fromX: number, fromY: number, toX: number, toY: number) => {
    scene.selectionBox = { fromX, fromY, toX, toY, hits: selection.boxHits(fromX, fromY, toX, toY) }
    map.primary({ x: toX, y: toY }, { shiftKey: false }, true)
  }
  const done = () => { finishTarget(scene, scene.targeting!); tick() }
  return { sim, scene, select, press, box, done, point, tick, slots, actions }
}

test('Сбор скрыт до плавки и своей станции. Фильтр раскрывает только известные грузы', () => {
  const { sim, select, slots, press } = field(true)
  try {
    const mine = placeBuilding(sim.world, 'mine', 0, 0, 1)
    placeBuilding(sim.world, 'requestStation', 8, 0, 2)
    select(mine)
    const hasCollection = () => slots().some(slot => slot?.label === 'Свозить')
    expect(hasCollection()).toBe(false)
    grantResearch(sim, 1, ['metalOre'])
    expect(hasCollection()).toBe(false)
    const station = placeBuilding(sim.world, 'requestStation', 4, 0, 1)
    expect(hasCollection()).toBe(true)
    select(station)
    press('Что возить')
    expect(slots().flatMap(slot => slot?.good ?? [])).toEqual(['metalOre'])
    press('Товары')
    expect(slots().flatMap(slot => slot?.good ?? [])).toEqual(['metal'])
    sim.world.get(station, Inventory)!.items.parts = 1
    expect(slots().flatMap(slot => slot?.good ?? [])).toEqual(['metal', 'parts'])
  } finally { sim.destroy() }
})

test('Станция собирает шахты рамкой, меняет адрес и возвращает прямую доставку', () => {
  const { sim, scene, select, press, box, done, point, tick } = field()
  try {
    const { world } = sim
    const station = placeBuilding(world, 'requestStation', 8, 0, 1)
    const other = placeBuilding(world, 'requestStation', 12, 0, 1)
    placeBuilding(world, 'requestStation', 16, 0, 2)
    const mines = [0, 4].map(x => placeBuilding(world, 'mine', x, 0, 1))
    spawnUnit(sim, 'truck', 1, 3, 3)
    select(station)
    press('Сбор')
    box(-1, -1, 7, 4)
    expect([...scene.selection]).toEqual([station])
    expect(readHud(scene).mode).toMatchObject({ kind: 'freight', action: 'gather', count: 2 })
    done()
    expect(readHud(scene).freight.station?.mines).toEqual(mines)
    press('Сбор')
    point(0, 0)
    done()
    expect(world.has(mines[0], Collection)).toBe(false)
    select(...mines)
    press('Свозить')
    point(16, 0)
    expect(scene.targeting?.type).toBe('freight')
    point(12, 0)
    tick()
    expect(mines.map(mine => world.get(mine, Collection)?.station)).toEqual([other, other])
    const auto = readHud(scene).freight.collection
    expect(auto?.count).toBe(2)
    expect(auto?.address).toBe('(12, 0)')
    press('Сам')
    tick()
    expect(readHud(scene).freight.collection?.count).toBe(0)
  } finally { sim.destroy() }
})

test('Линия со станции меняет пороги, фильтр и машины без сброса остальных настроек', () => {
  const { sim, scene, select, press, box, done, point, tick } = field()
  try {
    const { world } = sim
    const source = placeBuilding(world, 'requestStation', 0, 0, 1)
    const to = placeBuilding(world, 'requestStation', 8, 0, 1)
    const truck = spawnUnit(sim, 'heavyTruck', 1, 2, 4)
    select(source)
    press('Поставка')
    point(8, 0)
    tick()
    expect(readHud(scene).freight.station?.line).toMatchObject({ to, keep: 0, target: 100, trucks: [] })
    press('Поставка')
    press('Оставить +10')
    tick()
    press('Довезти до −10')
    tick()
    press('Вся руда')
    press('Металлическая руда')
    tick()
    press('Машины ×0')
    box(1, 3, 4, 5)
    done()
    expect(world.get(source, SupplyLine)).toMatchObject({ to, keep: 10, target: 90, resource: 'metalOre', trucks: [truck] })
    select(truck)
    expect(readHud(scene).freight.assignment).toMatchObject({ source: '(0, 0)', address: '(8, 0)', resource: 'metalOre' })
    press('Снять с линии')
    tick()
    expect(world.get(source, SupplyLine)).toMatchObject({ to, keep: 10, target: 90, resource: 'metalOre', trucks: [] })
    select(source)
    press('Поставка')
    press('Снять поставку')
    tick()
    expect(world.has(source, SupplyLine)).toBe(false)
  } finally { sim.destroy() }
})

test('Самолёт со строителем принимает груз из окна склада с учётом резерва', () => {
  const { sim, scene, select, press, point, tick, actions, slots } = field()
  try {
    const { world } = sim
    const yard = placeBuilding(world, 'metalYard', 0, 0, 1)
    const inventory = world.get(yard, Inventory)!
    inventory.items.metal = 100
    inventory.reserve = 70
    const plane = spawnUnit(sim, 'airTransport', 1, 6, 6)
    const builder = spawnUnit(sim, 'builder', 1, 7, 6)
    select(plane, builder)
    expect(slots().some(slot => slot?.label === 'Приземлиться')).toBe(true)
    expect(readHud(scene).freight.plane).toMatchObject({ cargo: 50, seats: 6, units: [builder], trips: 1 })
    press('Перевозка')
    press('Взять груз ×50')
    point(0, 0)
    expect(readHud(scene).truckMenu?.take).toContainEqual({ resource: 'metal', amount: 100, air: 30 })
    actions.freight({ kind: 'flyTo', plane, units: [builder], cargo: { from: yard, resource: 'metal', amount: 30 } })
    point(20, 20)
    tick()
    expect(world.get(plane, Airlift)).toMatchObject({ from: yard, resource: 'metal', amount: 30, x: 20, y: 20 })
  } finally { sim.destroy() }
})

test('Переправа доступна пассажиру только при наличии своего регулярного рейса', () => {
  const { sim, scene, select, press, point, tick, slots } = field()
  try {
    const { world } = sim
    const plane = spawnUnit(sim, 'airTransport', 1, 6, 6)
    const builder = spawnUnit(sim, 'builder', 1, 12, 6)
    select(builder)
    expect(slots().some(slot => slot?.label === 'К переправе')).toBe(false)
    select(plane)
    press('Перевозка')
    press('Переправа')
    point(20, 20)
    tick()
    select(builder)
    press('К переправе')
    point(6, 6)
    tick()
    expect(world.get(builder, Boarding)?.plane).toBe(plane)
    select(plane)
    expect(readHud(scene).freight.plane?.flight).toMatchObject({ repeat: true, waiting: 1 })
    expect(slots().flatMap(slot => slot?.label ?? [])).toEqual(['Пополнить', 'Завершить рейс'])
    const escort = spawnUnit(sim, 'drone', 1, 2, 6)
    select(plane, escort)
    press('Приземлиться')
    tick()
    expect(readHud(scene).landing?.grounded).toEqual([escort])
    expect(world.has(plane, Airlift)).toBe(true)
    press('Завершить рейс')
    tick()
    expect(world.has(builder, Boarding)).toBe(false)
  } finally { sim.destroy() }
})

test('Одна клавиша посадки и взлёта у всей авиации, включая грузовые борта', () => {
  const { sim, scene, select, press, slots, tick } = field()
  try {
    const planes = UNIT_TYPES.filter(flies).map((type, i) => spawnUnit(sim, type, 1, 2 + i * 4, 4))
    const truck = spawnUnit(sim, 'truck', 1, 4, 8)
    const enemy = spawnUnit(sim, 'airTruck', 2, 42, 42)
    for (const entity of [truck, enemy]) {
      select(entity)
      expect(readHud(scene).landing).toBeNull()
      expect(slots().some(slot => slot?.label === 'Приземлиться')).toBe(false)
    }
    for (const plane of planes) {
      select(plane)
      expect(slots()[8]?.label).toBe('Приземлиться')
      press('Приземлиться')
      tick()
      expect(slots()[8]?.label).toBe('Взлететь')
    }
    for (let i = 0; i < 2 / sim.time.step; i++) tick()
    select(...planes, truck)
    expect(readHud(scene).landing?.landed).toBe(planes.length)
    expect(slots()[8]?.label).toBe('Взлететь')
    press('Взлететь')
    tick()
    expect(readHud(scene).landing?.rising).toBe(planes.length)
    expect(slots()[8]?.disabled).toBe(true)
    for (let i = 0; i < 2 / sim.time.step; i++) tick()
    expect(slots()[8]?.label).toBe('Приземлиться')
    press('Приземлиться')
    tick()
    expect(readHud(scene).landing?.descending).toBe(planes.length)
  } finally { sim.destroy() }
})

test('Посадка в смешанной группе распространяется только на летящие борта', () => {
  const { sim, scene, select, slots, press, tick, actions } = field()
  try {
    const parked = spawnUnit(sim, 'airTruck', 1, 2, 6)
    const fighter = spawnUnit(sim, 'gunship', 1, 6, 6)
    const carrier = spawnUnit(sim, 'airTransport', 1, 10, 6)
    const truck = spawnUnit(sim, 'truck', 1, 14, 6)
    select(parked)
    expect(slots()[0]?.active).toBe(true)
    press('Приземлиться')
    tick()
    expect(slots()[0]?.active).toBe(false)
    select(parked, fighter, carrier, truck)
    const sent: unknown[] = []
    actions.send = command => { sent.push(command) }
    press('Приземлиться')
    expect(sent).toEqual([{ type: 'land', units: [fighter, carrier], landed: true }])
    expect(readHud(scene).landing?.grounded).toEqual([parked])
  } finally { sim.destroy() }
})

test('При полной сетке строителя и MCV посадка доступна в разделе перевозки', () => {
  const { sim, scene, select, press, slots, tick } = field()
  try {
    const builder = spawnUnit(sim, 'builder', 1, 2, 6)
    const mcv = spawnUnit(sim, 'mcv', 1, 6, 6)
    const plane = spawnUnit(sim, 'airTransport', 1, 10, 6)
    select(builder, mcv, plane)
    expect(slots()[8]?.building).toBe('command')
    press('Перевозка')
    press('Приземлиться')
    tick()
    expect(readHud(scene).landing?.grounded).toEqual([plane])
  } finally { sim.destroy() }
})
