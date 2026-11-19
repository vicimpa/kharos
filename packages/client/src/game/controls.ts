import type { Entity } from '@kharos/ecs'
import { type BuildingType, Building, Site, Producer, isCarrySource, type UnitType, Owner, Position, isOwn, Unit, canAttack, canFight, siteAt, BUILDINGS } from '@kharos/sim-ts'
import type { CameraMotion } from './cameraMotion'
import type { Point } from './camera'
import { unitUnder } from './orders'
import { prefs } from './prefs'
import { setTargeting, type Scene } from './scene'
import { canContinueTargeting, chooseTarget, finishTarget, selectedTrucks, storeAt } from './targeting'
import { TouchGesture } from './touch'

const KEY_SPEED = 900 // пикселей экрана в секунду
/** Во сколько раз быстрее камера с зажатым Shift. */
const KEY_BOOST = 3
/** Ширина полосы прокрутки у края игрового поля в пикселях CSS. */
const EDGE = 6
/** Сколько миллисекунд между двумя нажатиями цифры считается повтором: камера едет к группе. */
const DOUBLE_TAP = 400
/** Если мышь с нажатой кнопкой сдвинулась меньше, это щелчок, а не перетаскивание. В пикселях экрана. */
const CLICK_SLOP = 4
const LEFT = 0
const RIGHT = 2

type Modifiers = { shiftKey: boolean; ctrlKey?: boolean; metaKey?: boolean }

/**
 * Управление с холста и клавиатуры.
 * Левая кнопка — выделение: щелчок по юниту или своему зданию, рамка — по юнитам; с Shift — добавить к выбранным,
 * а Shift по уже выбранному юниту — снять его. Двойной щелчок или Ctrl+щелчок по юниту — все свои юниты этого вида на экране.
 * Правая кнопка — приказ выбранным идти в точку, строителям по своей стройке — строить её, вооружённым по врагу —
 * атаковать его; с Shift приказ встаёт в очередь (см. orders.ts); если её тянуть (или среднюю) — двигается камера.
 * Пока выбирается место под здание: левая кнопка закладывает его, и можно сразу следующее; правая и Esc — отмена.
 * Так же с покрытием: левую кнопку тянут от тайла к тайлу.
 * Колесо — масштаб, WASD, стрелки и указатель у края экрана — камера, с Shift — втрое быстрее; камера разгоняется
 * и тормозит, а брошенная мышью катится дальше (см. cameraMotion.ts). T Y U I / G H J K / B N M , — сетка команд
 * нижней панели (её ведёт интерфейс). Ctrl+цифра (и на цифровом блоке) — запомнить выделенных группой, цифра — выбрать
 * группу, с Shift — добавить её к выделенным, повторно — ещё и навести на неё камеру. Esc — бросить начатую
 * протяжку, затем отменить выбор места, затем снять выделение. Уход со страницы (потеря фокуса окном, скрытая
 * вкладка) бросает и зажатые клавиши, и начатое мышью: камера не едет за отпущенной мышью и первый щелчок не пропадает.
 * Alt+G — сетка тайлов.
 */
/**
 * covered — лежит ли в точке холста панель интерфейса, нарисованного на холсте (packages/client/src/gui): нажатия и колесо там
 * достаются ей, а не миру, — как у панелей страницы, которые лежат поверх холста.
 */
export function createControls(canvas: HTMLCanvasElement, scene: Scene, motion: CameraMotion, covered: (x: number, y: number) => boolean = () => false) {
  const { camera } = scene
  const keys = new Set<string>()
  const touch = new TouchGesture()
  /** Какая кнопка сейчас зажата на холсте и где её нажали, в пикселях экрана. */
  let pressed: { id: number; button: number; x: number; y: number; dragged: boolean } | null = null
  /** Угол рамки выделения на карте, в тайлах: камера может уехать, пока рамку тянут, а угол остаётся на месте. */
  let anchor: { x: number; y: number } | null = null
  /** Прошлый выбор группы: повторный за DOUBLE_TAP наводит на неё камеру. */
  let lastGroup: { digit: string; at: number } | null = null
  /** Где указатель в окне, даже над панелями интерфейса: для прокрутки краем экрана. null — вне окна. */
  let screenPointer: { x: number; y: number } | null = null
  const onWindowPointer = (event: PointerEvent) => {
    if (event.pointerType === 'touch' || !scene.selectionBox) {
      screenPointer = null
      return
    }
    const bounds = canvas.getBoundingClientRect()
    screenPointer = { x: event.clientX - bounds.left, y: event.clientY - bounds.top }
  }
  const onWindowLeave = () => (screenPointer = null)

  /** Свои юниты, центр которых попал в прямоугольник в тайлах. */
  const unitsInBox = (left: number, top: number, right: number, bottom: number) => {
    const { world } = scene.sim
    const found: Entity[] = []
    for (const [entity, position, , owner] of world.query(Position, Unit, Owner)) {
      if (owner.player !== scene.player) continue
      if (position.x >= left && position.x <= right && position.y >= top && position.y <= bottom) found.push(entity)
    }
    return found
  }

  /** Свои здания и площадки, середина которых попала в прямоугольник в тайлах; type — только этого вида. */
  const buildingsInBox = (left: number, top: number, right: number, bottom: number, type?: BuildingType) => {
    const { world } = scene.sim
    const found: Entity[] = []
    for (const [entity, position, owner] of world.query(Position, Owner)) {
      if (owner.player !== scene.player) continue
      const kind = world.get(entity, Building)?.type ?? world.get(entity, Site)?.type
      if (!kind || (type && kind !== type)) continue
      const x = position.x + BUILDINGS[kind].width / 2
      const y = position.y + BUILDINGS[kind].height / 2
      if (x >= left && x <= right && y >= top && y <= bottom) found.push(entity)
    }
    return found
  }
  /** Кого выбирает рамка с углами (fromX, fromY) и (toX, toY): юниты в ней главнее, здания — только если юнитов нет. */
  const boxHits = (fromX: number, fromY: number, toX: number, toY: number) => {
    const left = Math.min(fromX, toX)
    const top = Math.min(fromY, toY)
    const right = Math.max(fromX, toX)
    const bottom = Math.max(fromY, toY)
    const units = unitsInBox(left, top, right, bottom)
    return units.length ? units : buildingsInBox(left, top, right, bottom)
  }
  const typeOf = (entity: Entity) => scene.sim.world.get(entity, Building)?.type ?? scene.sim.world.get(entity, Site)?.type

  const unitAt = (x: number, y: number) => unitUnder(scene, x, y)

  /** Свои юниты вида type, которые видны на экране. */
  const visibleOfType = (type: UnitType) => {
    const { from, to } = camera.visible
    return unitsInBox(from.x, from.y, to.x, to.y).filter((entity) => scene.sim.world.get(entity, Unit)?.type === type)
  }
  /** Двойной щелчок требует двух последовательных попаданий по одной сущности. */
  let lastClick: { entity: Entity; at: number } | null = null

  /** Выбраны только свои производящие здания: правый щелчок задаёт им всем точку сбора. */
  const rallying = () => {
    const { world } = scene.sim
    if (!scene.selection.size) return false
    for (const entity of scene.selection) {
      if (!world.has(entity, Building) || !world.has(entity, Producer) || !isOwn(scene.sim, scene.player, entity)) return false
    }
    return true
  }

  /** Выбирает units — юнитов или здания; add — добавить к выбранным. Здания с юнитами вместе не выбираются. */
  const select = (units: Entity[], add: boolean) => {
    if (!add) scene.selection.clear()
    if (!units.length) return
    const { world } = scene.sim
    const buildings = !world.has(units[0], Unit)
    for (const entity of scene.selection) if (world.has(entity, Unit) === buildings) scene.selection.delete(entity)
    for (const entity of units) scene.selection.add(entity)
  }

  const onPointerDown = (event: PointerEvent) => {
    if (paused || pressed) return
    if (event.pointerType === 'touch') {
      if (!touch.active && (!event.isPrimary || covered(event.offsetX, event.offsetY))) return
      scene.touch = true
      canvas.setPointerCapture(event.pointerId)
      handleTouch(event, 'down')
      return
    }
    if (touch.active || covered(event.offsetX, event.offsetY)) return
    scene.touch = false
    camera.pointer = { x: event.offsetX, y: event.offsetY }
    pressed = { id: event.pointerId, button: event.button, x: event.offsetX, y: event.offsetY, dragged: false }
    anchor = event.button === LEFT ? camera.screenToTile(event.offsetX, event.offsetY) : null
    // В редакторе левая кнопка — инструмент редактора, см. Scene.edit.
    if (scene.edit && event.button === LEFT) {
      anchor = null
      scene.edit.press(camera.screenToTile(event.offsetX, event.offsetY), 'down', event.shiftKey)
      canvas.setPointerCapture(event.pointerId)
      return
    }
    // Alt+щелчок — сигнал союзникам в эту точку, а не выделение.
    if (event.altKey && event.button === LEFT) {
      const { x, y } = camera.screenToTile(event.offsetX, event.offsetY)
      scene.sim.send(scene.player, { type: 'ping', x, y })
      pressed = anchor = null
      return
    }
    // Покрытие тянут от тайла, где зажали левую кнопку.
    if (scene.targeting?.type === 'pave' && event.button === LEFT) {
      const { x, y } = camera.screenToTile(event.offsetX, event.offsetY)
      scene.targeting.from = { x: Math.floor(x), y: Math.floor(y) }
    }
    canvas.setPointerCapture(event.pointerId)
  }
  const onPointerMove = (event: PointerEvent) => {
    if (event.pointerType === 'touch') return handleTouch(event, 'move')
    if (touch.active || paused || (pressed && event.pointerId !== pressed.id)) return
    scene.touch = false
    // Над панелью карта указателя не видит: ни подсветки под ним, ни места постройки.
    camera.pointer = !pressed && covered(event.offsetX, event.offsetY) ? null : { x: event.offsetX, y: event.offsetY }
    if (!pressed) return
    if (Math.hypot(event.offsetX - pressed.x, event.offsetY - pressed.y) > CLICK_SLOP) pressed.dragged = true
    if (pressed.button === LEFT) {
      if (scene.edit) scene.edit.press(camera.screenToTile(event.offsetX, event.offsetY), 'drag', event.shiftKey)
      else if (pressed.dragged) stretchBox()
    } else {
      motion.drag(event.movementX, event.movementY)
    }
  }
  /** При наборе патруля и наводке удара протяжка мышью переключает игрока на выделение. */
  const canBoxSelect = () => !scene.targeting || scene.targeting.type === 'patrol' || scene.targeting.type === 'aim'
  /** Тянет рамку от угла на карте до указателя. */
  const stretchBox = () => {
    if (!anchor || !camera.pointer || !canBoxSelect()) return
    const to = camera.screenToTile(camera.pointer.x, camera.pointer.y)
    scene.selectionBox = { fromX: anchor.x, fromY: anchor.y, toX: to.x, toY: to.y, hits: boxHits(anchor.x, anchor.y, to.x, to.y) }
  }
  const onPointerUp = (event: PointerEvent) => {
    if (event.pointerType === 'touch') return handleTouch(event, 'up')
    if (!pressed || event.pointerId !== pressed.id || event.button !== pressed.button) return
    const { button } = pressed
    const dragged = pressed.dragged || Math.hypot(event.offsetX - pressed.x, event.offsetY - pressed.y) > CLICK_SLOP
    camera.pointer = { x: event.offsetX, y: event.offsetY }
    if (button === LEFT && dragged && !scene.edit) stretchBox()
    pressed = null
    if (button !== LEFT) motion.release()
    release(button, dragged, camera.screenToTile(event.offsetX, event.offsetY), event)
    anchor = null
  }
  const selectAt = (point: Point, event: Modifiers, unit: Entity | undefined) => {
    const { sim, player, selection } = scene
    const x = Math.floor(point.x)
    const y = Math.floor(point.y)
    const entity = unit ?? sim.occupancy.at(x, y) ?? siteAt(sim, x, y)
    if (entity === undefined || !isOwn(sim, player, entity)) {
      lastClick = null
      select([], event.shiftKey)
      return
    }
    const now = performance.now()
    const double = lastClick?.entity === entity && now - lastClick.at < DOUBLE_TAP
    lastClick = { entity, at: now }
    if (double || event.ctrlKey || event.metaKey) {
      const { from, to } = camera.visible
      const alike = unit !== undefined ? visibleOfType(sim.world.get(unit, Unit)!.type) : buildingsInBox(from.x, from.y, to.x, to.y, typeOf(entity))
      select(alike, event.shiftKey)
    } else if (event.shiftKey && selection.has(entity)) selection.delete(entity)
    else select([entity], event.shiftKey)
  }

  /** Обычный правый щелчок по полю. Хост заново проверит контекст отправленного приказа. */
  const orderAt = (point: Point, queue: boolean) => {
    const { sim, player, selection } = scene
    if (!selection.size) return
    if (rallying()) {
      for (const building of selection) sim.send(player, { type: 'rally', building, x: Math.floor(point.x), y: Math.floor(point.y) })
      return
    }
    if (!queue && selectedTrucks(scene).length === selection.size) {
      const store = storeAt(scene, point)
      if (store !== undefined && isCarrySource(sim, player, store)) {
        scene.truckMenu = store
        return
      }
    }
    sim.send(player, { type: 'order', units: [...selection], x: point.x, y: point.y, queue })
  }

  const release = (button: number, dragged: boolean, point: Point, event: Modifiers) => {
    if (scene.edit) {
      if (button === LEFT) scene.edit.press(point, 'up', event.shiftKey)
      else if (button === RIGHT && !dragged) scene.edit.secondary(point)
      return
    }
    const target = scene.targeting
    if (button !== LEFT) {
      if (target?.type === 'pave') target.from = null
      if (dragged && target?.type === 'aim') scene.targeting = null
      if (button !== RIGHT || dragged) return
      if (target) chooseTarget(scene, target, point, event.shiftKey, 'secondary')
      else orderAt(point, event.shiftKey)
      return
    }
    const box = scene.selectionBox
    scene.selectionBox = null
    if (dragged && target?.type !== 'pave') {
      if (!canBoxSelect()) return
      scene.targeting = null
      if (box) return select(box.hits, event.shiftKey)
    }
    // В патруле щелчок по другому своему юниту заменяет выделение.
    const selecting = !scene.targeting || scene.targeting.type === 'patrol'
    const unit = selecting ? unitAt(point.x, point.y) : undefined
    if (scene.targeting?.type === 'patrol' && unit !== undefined && !scene.selection.has(unit)) scene.targeting = null
    if (scene.targeting) chooseTarget(scene, scene.targeting, point, event.shiftKey, 'primary')
    else selectAt(point, event, unit)
  }
  const touchPlacement = () => !scene.edit && (scene.targeting?.type === 'place' || scene.targeting?.type === 'deploy')
  const touchModifiers = () => ({ shiftKey: scene.touchQueue || keys.has('ShiftLeft') || keys.has('ShiftRight') })
  const touchTap = (point: Point, held: boolean) => {
    if (scene.touchPing && !scene.edit) {
      scene.sim.send(scene.player, { type: 'ping', x: point.x, y: point.y })
      scene.touchPing = false
      return
    }
    if (touchPlacement()) return
    const picking = scene.targeting && scene.targeting.type !== 'pave' && scene.targeting.type !== 'place' && scene.targeting.type !== 'deploy'
    if (held || picking) return release(LEFT, false, point, touchModifiers())
    const { sim, selection } = scene
    const moving = [...selection].some((entity) => sim.world.has(entity, Unit))
    const own = unitAt(point.x, point.y)
    // На мелком масштабе палец перекрывает сразу несколько бойцов. Выбираем ближайшую видимую цель,
    // сохраняя точное попадание в здание. Хост заново разрешит контекстный приказ по координатам.
    if (moving && sim.occupancy.at(Math.floor(point.x), Math.floor(point.y)) === undefined &&
        [...selection].some((entity) => canFight(sim, entity))) {
      const enemy = unitUnder(scene, point.x, point.y, false)
      const target = enemy !== undefined && canAttack(sim, scene.player, enemy) ? sim.world.get(enemy, Position) : null
      const friendly = own !== undefined ? sim.world.get(own, Position) : null
      if (target && (!friendly || Math.hypot(target.x - point.x, target.y - point.y) < Math.hypot(friendly.x - point.x, friendly.y - point.y))) {
        release(RIGHT, false, { x: target.x, y: target.y }, touchModifiers())
        return
      }
    }
    const order = own === undefined && (moving || rallying())
    release(order ? RIGHT : LEFT, false, point, touchModifiers())
  }
  const handleTouch = (event: PointerEvent, phase: 'down' | 'move' | 'up') => {
    if (paused) return
    const bounds = canvas.getBoundingClientRect()
    const contact = { id: event.pointerId, x: event.clientX - bounds.left, y: event.clientY - bounds.top, time: event.timeStamp }
    const stroke = !!scene.edit || (scene.targeting?.type === 'pave' && !scene.touchPing)
    const box = !scene.touchPing && (!!scene.edit || !scene.targeting || scene.targeting.type === 'pave')
    const tile = (point: Point) => camera.screenToTile(point.x, point.y)
    for (const action of touch.update(phase, contact, stroke, box)) {
      switch (action.kind) {
        case 'tap': touchTap(tile(action.point), action.held ?? false); break
        case 'pan': motion.drag(action.dx, action.dy); break
        case 'pinch': motion.pinch(action.scale, action.from, action.to); break
        case 'release': motion.release(); break
        case 'clear':
          cancelMode()
          scene.selection.clear()
          scene.touchPing = false
          break
        case 'cancel': resetTouchStroke(); motion.cancelDrag(); break
        case 'boxStart': anchor = tile(action.point); break
        case 'boxMove':
          camera.pointer = action.point
          stretchBox()
          break
        case 'strokeStart': {
          camera.pointer = action.point
          const point = tile(action.point)
          if (scene.edit) scene.edit.press(point, 'down', scene.touchQueue)
          else if (scene.targeting?.type === 'pave') scene.targeting.from = { x: Math.floor(point.x), y: Math.floor(point.y) }
          break
        }
        case 'strokeMove':
          camera.pointer = action.point
          scene.edit?.press(tile(action.point), 'drag', scene.touchQueue)
          break
        case 'finish':
          camera.pointer = action.point
          if (anchor) stretchBox()
          release(LEFT, !!anchor, tile(action.point), touchModifiers())
          anchor = null
          break
      }
    }
    if (!touch.active && !touchPlacement()) camera.pointer = null
  }
  // Если первый палец на поле, второй принадлежит тому же жесту даже над DOM-панелью.
  const onTouchOverPanel = (event: PointerEvent) => {
    if (paused || pressed) return
    if (!touch.active && event.isPrimary && event.target !== canvas) scene.touch = event.pointerType === 'touch'
    if (!touch.active || event.pointerType !== 'touch' || event.target === canvas) return
    event.preventDefault()
    event.stopPropagation()
    canvas.setPointerCapture(event.pointerId)
    handleTouch(event, 'down')
  }
  const resetTouchStroke = () => {
    anchor = null
    scene.selectionBox = null
    if (scene.targeting?.type === 'pave') scene.targeting.from = null
    camera.pointer = null
    scene.edit?.cancel()
  }
  const onPointerCancel = (event: PointerEvent) => {
    if (!touch.has(event.pointerId) && pressed?.id !== event.pointerId) return
    cancelDrag()
    camera.pointer = null
  }
  const onPointerLeave = () => {
    camera.pointer = null
  }
  const onWheel = (event: WheelEvent) => {
    event.preventDefault()
    if (paused || covered(event.offsetX, event.offsetY)) return
    // Точка под курсором остаётся на месте.
    motion.zoomBy(Math.exp(-event.deltaY * 0.0015), event.offsetX, event.offsetY)
  }
  // Правая кнопка занята приказами: меню браузера на холсте не нужно.
  const onContextMenu = (event: Event) => event.preventDefault()

  const onKeyDown = (event: KeyboardEvent) => {
    // Не трогаем игру, пока пользователь печатает или крутит ползунок в панели, и пока открыто меню.
    if (event.target instanceof HTMLInputElement || paused) return
    keys.add(event.code)
    if (event.repeat || event.defaultPrevented) return
    if (event.altKey) {
      // Пока Alt зажат, видны границы зон строительства: посмотреть их можно и без строителя и кредитов.
      if (event.code === 'AltLeft' || event.code === 'AltRight') scene.zonesHeld = true
      if (event.code === 'KeyG') scene.grid = !scene.grid
      event.preventDefault()
      return
    }
    // Цифры и над буквами, и на цифровом блоке.
    const digit = /^(?:Digit|Numpad)(\d)$/.exec(event.code)?.[1]
    if (digit !== undefined) {
      event.preventDefault()
      if (event.ctrlKey || event.metaKey) assignGroup(digit)
      else selectGroup(digit, event.shiftKey)
    }
    if ((event.code === 'Enter' || event.code === 'NumpadEnter') && (scene.targeting?.type === 'route' || scene.targeting?.type === 'serve')) finishMode()
    if (event.code === 'KeyX' && !event.defaultPrevented && !event.ctrlKey && !event.metaKey && !event.shiftKey && !event.repeat && scene.selection.size) {
      scene.sim.send(scene.player, { type: 'stop', units: [...scene.selection] })
    }
    // P — патруль, как в StarCraft: дальше щелчок по карте.
    if (event.code === 'KeyP' && !event.ctrlKey && !event.metaKey && !event.altKey) {
      const patrol = { type: 'patrol' } as const
      if (canContinueTargeting(scene, patrol)) setTargeting(scene, patrol)
    }
    if (event.code === 'Escape') {
      // Сначала брошенная протяжка, потом режим, и только следующим нажатием — выделение.
      if (cancelDrag()) return
      if (cancelMode()) return
      if (scene.selection.size) scene.selection.clear()
      // Отменять нечего — Escape открывает меню игры.
      else onMenu()
    }
  }
  /** Сначала закрывает сигнал или окно грузовика поверх карты, затем сам выбор цели. */
  const cancelMode = () => {
    if (scene.touchPing) scene.touchPing = false
    else if (scene.truckMenu !== null) scene.truckMenu = null
    else if (scene.targeting) scene.targeting = null
    else return false
    return true
  }
  /**
   * Бросает начатое мышью: протяжку камеры, рамку выделения, уложенное покрытие и тянутое в редакторе.
   * Зовётся, когда мышь дальше не наша: окно потеряло фокус, вкладка скрылась, протяжку прервал браузер
   * (pointercancel) или нажат Esc. true — бросать было что.
   */
  const cancelDrag = () => {
    const dragged = pressed !== null || touch.active || scene.selectionBox !== null || (scene.targeting?.type === 'pave' && scene.targeting.from !== null)
    if (touch.active) motion.cancelDrag()
    touch.cancel()
    pressed = null
    anchor = null
    scene.selectionBox = null
    if (scene.targeting?.type === 'pave') scene.targeting.from = null
    motion.release()
    scene.edit?.cancel()
    return dragged
  }
  /** Правая кнопка, Enter и «Готово» завершают один приказ. Для маршрута нужны две остановки. */
  const finishMode = () => {
    const draft = scene.targeting
    if (draft?.type !== 'route' && draft?.type !== 'serve') {
      cancelMode()
      return
    }
    finishTarget(scene, draft)
  }
  /** Живые свои юниты и здания группы; погибших и чужих (их номер мог достаться новой сущности) группа забывает. */
  const groupOf = (digit: string) => {
    const group = (scene.groups.get(digit) ?? []).filter((entity) => isOwn(scene.sim, scene.player, entity) && (scene.sim.world.has(entity, Unit) || !!typeOf(entity)))
    if (group.length) scene.groups.set(digit, group)
    else scene.groups.delete(digit)
    return group
  }
  /** Выбирает группу; add — добавить к выделенным. Повторный выбор той же группы подряд наводит на неё камеру. */
  const selectGroup = (digit: string, add: boolean) => {
    const group = groupOf(digit)
    if (!group.length) return
    select(group, add)
    const now = performance.now()
    if (lastGroup?.digit === digit && now - lastGroup.at < DOUBLE_TAP) lookAtSelection()
    lastGroup = { digit, at: now }
  }
  /** Запоминает своих выделенных группой digit вместо прежней; никого своего не выбрано — группа распускается. */
  const assignGroup = (digit: string) => {
    const own = [...scene.selection].filter((entity) => isOwn(scene.sim, scene.player, entity))
    if (own.length) scene.groups.set(digit, own)
    else scene.groups.delete(digit)
  }

  /** Камера летит к середине выделенного. */
  const lookAtSelection = () => {
    let x = 0
    let y = 0
    let count = 0
    for (const entity of scene.selection) {
      const position = scene.sim.world.get(entity, Position)
      if (!position) continue
      x += position.x
      y += position.y
      count++
    }
    if (!count) return
    motion.flyTo(x / count, y / count)
  }
  const onKeyUp = (event: KeyboardEvent) => {
    keys.delete(event.code)
    if (event.code === 'AltLeft' || event.code === 'AltRight') {
      scene.zonesHeld = keys.has('AltLeft') || keys.has('AltRight')
      // Отпущенный Alt иначе уводит фокус в меню браузера.
      event.preventDefault()
    }
  }
  /** Открыть меню игры: его рисует интерфейс, см. Game.onMenu. */
  let onMenu = () => {}
  /** Открыто меню поверх игры: клавиши и край экрана камеру не двигают. Мышь меню и так закрывает. */
  let paused = false
  const onBlur = () => {
    keys.clear()
    scene.zonesHeld = false
    screenPointer = null
    camera.pointer = null
    // Зажатую мышь вместе с окном отпускает не мышь, а браузер: без этого камера ехала бы за указателем,
    // как будто кнопка всё ещё нажата, а первый щелчок по возвращении пропадал бы.
    cancelDrag()
  }
  /** Вкладка скрыта: клавиши и мышь дальше не наши — то же, что потеря фокуса (на телефоне blur приходит не всегда). */
  const onHidden = () => {
    if (document.hidden) onBlur()
  }

  canvas.addEventListener('pointerdown', onPointerDown)
  canvas.addEventListener('pointermove', onPointerMove)
  canvas.addEventListener('pointerup', onPointerUp)
  canvas.addEventListener('pointercancel', onPointerCancel)
  canvas.addEventListener('lostpointercapture', onPointerCancel)
  canvas.addEventListener('pointerleave', onPointerLeave)
  canvas.addEventListener('wheel', onWheel, { passive: false })
  canvas.addEventListener('contextmenu', onContextMenu)
  window.addEventListener('keydown', onKeyDown)
  window.addEventListener('pointerdown', onTouchOverPanel, true)
  window.addEventListener('keyup', onKeyUp)
  window.addEventListener('blur', onBlur)
  document.addEventListener('visibilitychange', onHidden)
  window.addEventListener('pointermove', onWindowPointer)
  document.documentElement.addEventListener('pointerleave', onWindowLeave)

  /** Раз в кадр: двигает камеру, пока зажаты клавиши. seconds — время с прошлого кадра. */
  const update = (seconds: number) => {
    const speed = KEY_SPEED * (keys.has('ShiftLeft') || keys.has('ShiftRight') ? KEY_BOOST : 1)
    // Рамку можно растянуть за край панели. Свободная мышь прокручивает только над полем и по настройке.
    let pointer = scene.selectionBox ? (scene.touch ? camera.pointer : screenPointer) : null
    if (!scene.selectionBox && !scene.touch && !pressed && prefs().edgeScroll) pointer = camera.pointer
    if (paused) pointer = null
    // Края — у видимой части карты, а не окна: верхняя полоса и нижняя панель закрывают свои края.
    const { inset } = camera
    const edgeX = pointer ? Number(pointer.x >= camera.width - inset.right - EDGE) - Number(pointer.x <= inset.left + EDGE) : 0
    const edgeY = pointer ? Number(pointer.y >= camera.height - inset.bottom - EDGE) - Number(pointer.y <= inset.top + EDGE) : 0
    const right = Math.sign(Number(keys.has('KeyD') || keys.has('ArrowRight')) - Number(keys.has('KeyA') || keys.has('ArrowLeft')) + edgeX)
    const down = Math.sign(Number(keys.has('KeyS') || keys.has('ArrowDown')) - Number(keys.has('KeyW') || keys.has('ArrowUp')) + edgeY)
    motion.update(seconds, right * speed, down * speed)
    const pavingDrag = scene.targeting?.type === 'pave' && scene.targeting.from !== null
    if (scene.touch && !anchor && !pavingDrag && !scene.edit) camera.pointer = !paused && !touchPlacement() ? touch.holding(performance.now()) : null
    if (scene.edit) {
      // Редактор сам решает, что показать под указателем; выбора места и приказов игрока в нём нет.
      scene.edit.hover(camera.pointerTile)
      for (const entity of scene.selection) if (!scene.sim.world.alive(entity)) scene.selection.delete(entity)
      return
    }
    if (pressed?.dragged || (touch.active && scene.selectionBox)) stretchBox()

    // Погибшие и исчезнувшие выпадают из выделения.
    for (const entity of scene.selection) if (!scene.sim.world.alive(entity)) scene.selection.delete(entity)
    if (scene.targeting && !canContinueTargeting(scene, scene.targeting)) scene.targeting = null
    if (scene.truckMenu !== null && (!scene.sim.world.alive(scene.truckMenu) || !selectedTrucks(scene).length)) scene.truckMenu = null
  }

  return {
    update,
    reset() {
      onBlur()
      setTargeting(scene, null)
      camera.pointer = null
      lastClick = lastGroup = null
    },
    lookAtSelection,
    selectGroup,
    assignGroup,
    cancelMode,
    confirmPlacement() {
      if (!touchPlacement()) return
      const { x, y } = camera.viewCenter
      release(LEFT, false, camera.screenToTile(x, y), touchModifiers())
    },
    finishMode,
    set onMenu(value: () => void) {
      onMenu = value
    },
    get paused() {
      return paused
    },
    set paused(value: boolean) {
      paused = value
      if (value) onBlur()
    },
    /** Оставляет в выделении только юнитов вида type; remove — наоборот, убирает их. */
    narrow(type: UnitType, remove: boolean) {
      for (const entity of scene.selection) {
        const same = scene.sim.world.get(entity, Unit)?.type === type
        if (same === remove) scene.selection.delete(entity)
      }
    },
    destroy() {
      canvas.removeEventListener('pointerdown', onPointerDown)
      canvas.removeEventListener('pointermove', onPointerMove)
      canvas.removeEventListener('pointerup', onPointerUp)
      canvas.removeEventListener('pointercancel', onPointerCancel)
      canvas.removeEventListener('lostpointercapture', onPointerCancel)
      canvas.removeEventListener('pointerleave', onPointerLeave)
      canvas.removeEventListener('wheel', onWheel)
      canvas.removeEventListener('contextmenu', onContextMenu)
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('pointerdown', onTouchOverPanel, true)
      window.removeEventListener('keyup', onKeyUp)
      window.removeEventListener('blur', onBlur)
      document.removeEventListener('visibilitychange', onHidden)
      window.removeEventListener('pointermove', onWindowPointer)
      document.documentElement.removeEventListener('pointerleave', onWindowLeave)
    },
  }
}
