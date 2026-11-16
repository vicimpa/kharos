import type { Entity } from '@kharos/ecs'
import { type BuildingType, Building, Site, Producer, Hauler, Inventory, isCarrySource, isCarryTarget, type UnitType, Owner, Position, isOwn, UNITS, Unit, canFight, isStop, siteAt, BUILDINGS, BRIDGE_COST, CLIFF_COST, FOUNDATION_COST, PEAK_COST, ROAD_COST, Silo, canSendDeploy, creditsOf, type DigKind } from '@kharos/sim-ts'
import type { CameraMotion } from './cameraMotion'
import type { Point } from './camera'
import { DENIED } from './interfaceSounds'
import { paveStrokeOf, placementOf } from './placing'
import type { PaveTool, Scene } from './scene'
import { TouchGesture } from './touch'

const KEY_SPEED = 900 // пикселей экрана в секунду
/** Во сколько раз быстрее камера с зажатым Shift. */
const KEY_BOOST = 3
/** Насколько близко к краю экрана указатель двигает камеру, пока тянут рамку выделения, в пикселях. */
const EDGE = 6
/** Сколько миллисекунд между двумя нажатиями цифры считается повтором: камера едет к группе. */
const DOUBLE_TAP = 400
/** Если мышь с нажатой кнопкой сдвинулась меньше, это щелчок, а не перетаскивание. В пикселях экрана. */
const CLICK_SLOP = 4
/** Насколько мимо юнита можно щёлкнуть, чтобы всё равно выбрать его. В пикселях экрана. */
const PICK_MARGIN = 6
const LEFT = 0
/** Почём тайл покрытия бывает: дорога по болоту — мост — дороже. Режим держится, пока хватает на самый дешёвый. */
/** Цены того, что оплачивают сразу: покрытие и землеройные работы. Трубы, колодцы и стены — стройки, их платят по ходу. */
const PAVE_COSTS: Partial<Record<PaveTool, readonly number[]>> = { foundation: [FOUNDATION_COST], road: [ROAD_COST, BRIDGE_COST], peak: [PEAK_COST], cliff: [CLIFF_COST] }
const RIGHT = 2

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
  let pressed: { button: number; x: number; y: number; dragged: boolean } | null = null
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
  /** Прошлый щелчок по зданию: для двойного щелчка. */
  let lastBuildingClick: { building: Entity; at: number } | null = null

  /** Юнит под точкой в тайлах: ближайший из тех, в чей круг она попала. own — искать среди своих или среди чужих. */
  const unitAt = (x: number, y: number, own = true) => {
    const { world } = scene.sim
    const margin = PICK_MARGIN / camera.zoom
    let best: Entity | undefined
    let bestDistance = Infinity
    for (const [entity, position, unit, owner] of world.query(Position, Unit, Owner)) {
      if ((owner.player === scene.player) !== own) continue
      const distance = Math.hypot(position.x - x, position.y - y)
      if (distance > UNITS[unit.type].radius + margin || distance >= bestDistance) continue
      best = entity
      bestDistance = distance
    }
    return best
  }

  /** Свои юниты вида type, которые видны на экране. */
  const visibleOfType = (type: UnitType) => {
    const { from, to } = camera.visible
    return unitsInBox(from.x, from.y, to.x, to.y).filter((entity) => scene.sim.world.get(entity, Unit)?.type === type)
  }
  /** Прошлый щелчок по юниту: для двойного щелчка. */
  let lastClick: { unit: Entity; at: number } | null = null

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
    const { world } = scene.sim
    const buildings = units.length > 0 && !world.has(units[0], Unit)
    for (const entity of scene.selection) if (world.has(entity, Unit) === buildings) scene.selection.delete(entity)
    for (const entity of units) scene.selection.add(entity)
  }

  const onPointerDown = (event: PointerEvent) => {
    scene.touch = event.pointerType === 'touch'
    if (scene.touch) {
      if (paused || pressed || (!touch.active && (!event.isPrimary || covered(event.offsetX, event.offsetY)))) return
      canvas.setPointerCapture(event.pointerId)
      handleTouch(event, 'down')
      return
    }
    if (touch.active) return
    if (pressed || covered(event.offsetX, event.offsetY)) return
    pressed = { button: event.button, x: event.offsetX, y: event.offsetY, dragged: false }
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
    if (scene.paving && event.button === LEFT) {
      const { x, y } = camera.screenToTile(event.offsetX, event.offsetY)
      scene.paveFrom = { x: Math.floor(x), y: Math.floor(y) }
    }
    canvas.setPointerCapture(event.pointerId)
  }
  const onPointerMove = (event: PointerEvent) => {
    if (event.pointerType === 'touch') return handleTouch(event, 'move')
    if (touch.active) return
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
  /** Тянет рамку от угла на карте до указателя. */
  const stretchBox = () => {
    if (!anchor || !camera.pointer || scene.placing || scene.paving || scene.deploying !== null) return
    const to = camera.screenToTile(camera.pointer.x, camera.pointer.y)
    scene.selectionBox = { fromX: anchor.x, fromY: anchor.y, toX: to.x, toY: to.y, hits: boxHits(anchor.x, anchor.y, to.x, to.y) }
  }
  const onPointerUp = (event: PointerEvent) => {
    if (event.pointerType === 'touch') return handleTouch(event, 'up')
    if (!pressed || event.button !== pressed.button) return
    const { button, dragged } = pressed
    pressed = null
    if (button !== LEFT) motion.release()
    release(button, dragged, camera.screenToTile(event.offsetX, event.offsetY), event)
    anchor = null
  }
  const release = (button: number, dragged: boolean, point: Point, event: { shiftKey: boolean; ctrlKey?: boolean; metaKey?: boolean }) => {
    // В редакторе правая кнопка — его же: протяжка двигает камеру, щелчок — см. SceneEdit.secondary.
    if (scene.edit) {
      if (button === LEFT) scene.edit.press(point, 'up', event.shiftKey)
      else if (button === RIGHT && !dragged) scene.edit.secondary(point)
      return
    }
    // Наводка ядерного удара: щелчок — пуск в эту точку, правая кнопка — отмена. Рамка — обычное выделение.
    if (scene.aiming !== null) {
      if (button === LEFT && !dragged) {
        scene.sim.send(scene.player, { type: 'launch', silo: scene.aiming, x: Math.floor(point.x), y: Math.floor(point.y) })
        scene.aiming = null
        return
      }
      if (button === RIGHT && !dragged) {
        scene.aiming = null
        return
      }
      if (dragged) scene.aiming = null
    }
    // Рамка в наборе патруля — обычное выделение: набор кончается.
    // Так же и щелчок по своему невыбранному юниту — выбрать его.
    if (scene.patrolling && button === LEFT) {
      const unit = dragged ? undefined : unitAt(point.x, point.y)
      if (dragged || (unit !== undefined && !scene.selection.has(unit))) scene.patrolling = false
    }

    if (scene.patrolling) {
      // Щелчок — патруль до точки, и выбор кончается; Shift+щелчок — ещё точка к патрулю, выбор продолжается.
      if (button === LEFT && !dragged) {
        const units = [...scene.selection]
        scene.sim.send(scene.player, { type: 'patrol', units, points: [Math.floor(point.x), Math.floor(point.y)], append: event.shiftKey })
        if (!event.shiftKey) scene.patrolling = false
      }
      if (button === RIGHT && !dragged) scene.patrolling = false
    } else if (scene.carrying) {
      // Ручной приказ грузовикам: щелчок любой кнопкой — по складу, откуда взять (откроется окно приказа), или по
      // получателю. Правый щелчок мимо — отмена, левый — отказ.
      if (!dragged && (button === LEFT || button === RIGHT)) {
        const target = storeAt(point.x, point.y)
        const pick = scene.carrying
        if (pick === 'source' ? target !== undefined && isCarrySource(scene.sim, scene.player, target) : target !== undefined && target !== pick.from && isCarryTarget(scene.sim, scene.player, target, pick.resource)) {
          if (pick === 'source') scene.truckMenu = target!
          else scene.sim.send(scene.player, { type: 'carry', units: trucksSelected(), from: pick.from, to: target!, resource: pick.resource, amount: pick.amount })
          scene.carrying = null
        } else if (button === RIGHT) scene.carrying = null
        else window.dispatchEvent(new Event(DENIED))
      }
    } else if (scene.routing) {
      // Левый щелчок по своему зданию со складом — ещё остановка; правый — маршрут готов.
      if (button === LEFT && !dragged) {
        const building = scene.sim.occupancy.at(Math.floor(point.x), Math.floor(point.y))
        const last = scene.routing[scene.routing.length - 1]
        if (building !== undefined && building !== last && isStop(scene.sim, scene.player, building)) scene.routing.push(building)
      }
      if (button === RIGHT && !dragged) finishRoute()
    } else if (scene.serving) {
      // Левый щелчок по своему зданию со складом — отметить его или снять отметку; правый — готово.
      if (button === LEFT && !dragged) {
        const building = scene.sim.occupancy.at(Math.floor(point.x), Math.floor(point.y))
        if (building !== undefined && isStop(scene.sim, scene.player, building)) {
          const at = scene.serving.indexOf(building)
          if (at >= 0) scene.serving.splice(at, 1)
          else scene.serving.push(building)
        }
      }
      if (button === RIGHT && !dragged) finishServe()
    } else if (scene.paving) {
      if (button === RIGHT && !dragged) scene.paving = null
      const stroke = button === LEFT ? paveStrokeOf(scene) : null
      scene.paveFrom = null
      if (stroke) {
        const tiles = stroke.tiles.filter((_, i) => stroke.allowed[i >> 1])
        if (tiles.length && stroke.frame) scene.sim.send(scene.player, { type: 'dig', kind: stroke.tool as DigKind, tiles: stroke.frame, builders: [...scene.selection], queue: event.shiftKey })
        else if (tiles.length) {
          const builders = [...scene.selection]
          const { tool } = stroke
          // С Shift укладка встаёт строителям в очередь, как стройка из меню.
          const queue = event.shiftKey
          if (tool === 'well') {
            if (tiles.length === stroke.tiles.length) scene.sim.send(scene.player, { type: 'wells', tiles, builders, queue })
          } else if (tool !== 'peak' && tool !== 'cliff') scene.sim.send(scene.player, tool === 'remove' ? { type: 'unpave', tiles, builders, queue } : tool === 'pipe' ? { type: 'pipes', tiles, builders, queue } : tool === 'wall' || tool === 'gate' ? { type: 'walls', tiles, builders, queue, ...(tool === 'gate' && { gate: true }) } : { type: 'pave', kind: tool, tiles, builders, queue })
        }
      }
    } else if (scene.deploying !== null) {
      // Место для MCV: щелчок — он едет туда и разворачивается, выбор кончается; правая кнопка — отмена.
      if (button === RIGHT && !dragged) scene.deploying = null
      const placement = button === LEFT && !dragged ? placementOf(scene) : null
      if (placement?.allowed) {
        scene.sim.send(scene.player, { type: 'deploy', unit: scene.deploying!, x: placement.x, y: placement.y })
        scene.deploying = null
      } else if (placement) window.dispatchEvent(new Event(DENIED))
    } else if (scene.placing) {
      if (button === RIGHT && !dragged) scene.placing = null
      const placement = button === LEFT && !dragged ? placementOf(scene) : null
      if (placement?.allowed) {
        const { type, x, y } = placement
        scene.sim.send(scene.player, { type: 'build', building: type, x, y, builders: [...scene.selection], queue: event.shiftKey })
      } else if (placement) window.dispatchEvent(new Event(DENIED))
    } else if (button === LEFT) {
      const box = scene.selectionBox
      scene.selectionBox = null
      if (dragged && box) {
        select(boxHits(box.fromX, box.fromY, box.toX, box.toY), event.shiftKey)
      } else {
        const unit = unitAt(point.x, point.y)
        const now = performance.now()
        const double = unit !== undefined && lastClick?.unit === unit && now - lastClick.at < DOUBLE_TAP
        lastClick = unit !== undefined ? { unit, at: now } : null
        if (unit !== undefined && (double || event.ctrlKey || event.metaKey)) {
          // Двойной щелчок или Ctrl — все свои юниты этого вида на экране.
          select(visibleOfType(scene.sim.world.get(unit, Unit)!.type), event.shiftKey)
        } else if (unit !== undefined && event.shiftKey && scene.selection.has(unit)) {
          // Shift по уже выбранному — снять с него выделение.
          scene.selection.delete(unit)
        } else if (unit !== undefined) select([unit], event.shiftKey)
        else {
          // Не юнит — тогда, может быть, своё здание или площадка: с Shift — добавить или снять, двойной щелчок
          // или Ctrl — все свои здания этого вида на экране.
          const tileX = Math.floor(point.x)
          const tileY = Math.floor(point.y)
          const building = scene.sim.occupancy.at(tileX, tileY) ?? siteAt(scene.sim, tileX, tileY)
          const own = building !== undefined && isOwn(scene.sim, scene.player, building)
          const twice = own && lastBuildingClick?.building === building && now - lastBuildingClick.at < DOUBLE_TAP
          lastBuildingClick = own ? { building, at: now } : null
          if (own && (twice || event.ctrlKey || event.metaKey)) {
            const { from, to } = camera.visible
            select(buildingsInBox(from.x, from.y, to.x, to.y, typeOf(building)), event.shiftKey)
          } else if (own && event.shiftKey && scene.selection.has(building)) scene.selection.delete(building)
          else if (own) select([building], event.shiftKey)
          else if (!event.shiftKey) select([], false)
        }
      }
    } else if (button === RIGHT && !dragged && rallying()) {
      // Выбраны свои производящие здания: правый щелчок ставит им точку сбора.
      for (const building of scene.selection) scene.sim.send(scene.player, { type: 'rally', building, x: Math.floor(point.x), y: Math.floor(point.y) })
    } else if (button === RIGHT && !dragged && !event.shiftKey && trucksSelected().length === scene.selection.size && scene.selection.size && isCarrySource(scene.sim, scene.player, storeAt(point.x, point.y) ?? (-1 as Entity))) {
      // Выбраны одни грузовики, щелчок по своему зданию со складом — окно приказа: что взять, выгрузить, возить, обеспечить.
      scene.truckMenu = storeAt(point.x, point.y)!
    } else if (button === RIGHT && !dragged && scene.selection.size) {
      // С Shift приказ встаёт в очередь: юниты возьмутся за него, когда закончат нынешнее.
      scene.sim.send(scene.player, { type: 'order', units: [...scene.selection], x: point.x, y: point.y, queue: event.shiftKey })
    }
  }
  const touchPlacement = () => !scene.edit && (scene.placing !== null || scene.deploying !== null)
  const touchModifiers = () => ({ shiftKey: scene.touchQueue || keys.has('ShiftLeft') || keys.has('ShiftRight') })
  const touchTap = (point: Point, held: boolean) => {
    if (scene.touchPing && !scene.edit) {
      scene.sim.send(scene.player, { type: 'ping', x: point.x, y: point.y })
      scene.touchPing = false
      return
    }
    if (touchPlacement()) return
    const picking = scene.aiming !== null || scene.patrolling || scene.carrying || scene.routing || scene.serving
    const unit = unitAt(point.x, point.y)
    const moving = scene.selection.size > 0 && [...scene.selection].some((entity) => scene.sim.world.has(entity, Unit))
    const order = !held && !picking && unit === undefined && (moving || rallying())
    release(order ? RIGHT : LEFT, false, point, touchModifiers())
  }
  const handleTouch = (event: PointerEvent, phase: 'down' | 'move' | 'up') => {
    if (paused) return
    const bounds = canvas.getBoundingClientRect()
    const contact = { id: event.pointerId, x: event.clientX - bounds.left, y: event.clientY - bounds.top, time: event.timeStamp }
    const stroke = !!scene.edit || (!!scene.paving && !scene.touchPing)
    const box = !touchPlacement() && !scene.touchPing && scene.aiming === null && !scene.carrying && !scene.routing && !scene.serving && !scene.patrolling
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
          else scene.paveFrom = { x: Math.floor(point.x), y: Math.floor(point.y) }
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
    if (paused || !touch.active || event.pointerType !== 'touch' || event.target === canvas) return
    event.preventDefault()
    event.stopPropagation()
    canvas.setPointerCapture(event.pointerId)
    handleTouch(event, 'down')
  }
  const resetTouchStroke = () => {
    anchor = null
    scene.selectionBox = null
    scene.paveFrom = null
    camera.pointer = null
    scene.edit?.cancel()
  }
  const onPointerCancel = () => {
    if (touch.active) resetTouchStroke()
    cancelDrag()
  }
  const onLostCapture = (event: PointerEvent) => {
    if ((event.pointerType === 'touch' && touch.has(event.pointerId)) || (event.pointerType !== 'touch' && pressed)) onPointerCancel()
  }
  const onPointerLeave = () => {
    camera.pointer = null
  }
  const onWheel = (event: WheelEvent) => {
    event.preventDefault()
    if (covered(event.offsetX, event.offsetY)) return
    // Точка под курсором остаётся на месте.
    motion.zoomBy(Math.exp(-event.deltaY * 0.0015), event.offsetX, event.offsetY)
  }
  // Правая кнопка занята приказами: меню браузера на холсте не нужно.
  const onContextMenu = (event: Event) => event.preventDefault()

  const onKeyDown = (event: KeyboardEvent) => {
    // Не трогаем игру, пока пользователь печатает или крутит ползунок в панели, и пока открыто меню.
    if (event.target instanceof HTMLInputElement || paused) return
    keys.add(event.code)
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
    if ((event.code === 'Enter' || event.code === 'NumpadEnter') && scene.routing) finishRoute()
    if ((event.code === 'Enter' || event.code === 'NumpadEnter') && scene.serving) finishServe()
    if (event.code === 'KeyX' && !event.defaultPrevented && !event.ctrlKey && !event.metaKey && !event.shiftKey && !event.repeat && scene.selection.size) {
      scene.sim.send(scene.player, { type: 'stop', units: [...scene.selection] })
    }
    // P — патруль, как в StarCraft: дальше щелчок по карте.
    if (event.code === 'KeyP' && !event.ctrlKey && !event.metaKey && !event.altKey) {
      let fighters = false
      for (const entity of scene.selection) fighters ||= canFight(scene.sim, entity)
      if (fighters) {
        scene.patrolling = true
        scene.placing = scene.paving = scene.routing = scene.serving = scene.deploying = null
      }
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
  /** Свои выбранные грузовики. */
  const trucksSelected = () => [...scene.selection].filter((entity) => scene.sim.world.has(entity, Hauler) && isOwn(scene.sim, scene.player, entity))
  /** Склад под точкой: своё здание или стройка, а то и свой юнит со складом, кроме грузовиков; undefined — ничего. */
  const storeAt = (x: number, y: number): Entity | undefined => {
    const unit = unitAt(x, y)
    if (unit !== undefined && scene.sim.world.has(unit, Inventory) && !scene.sim.world.has(unit, Hauler)) return unit
    return scene.sim.occupancy.at(Math.floor(x), Math.floor(y)) ?? siteAt(scene.sim, Math.floor(x), Math.floor(y))
  }
  /** Выходит из режима наведения, ничего не отдавая; false — режима не было. Порядок тот же, что у полосы режима, см. hud.ts. */
  const cancelMode = () => {
    if (scene.truckMenu !== null) scene.truckMenu = null
    else if (scene.carrying) scene.carrying = null
    else if (scene.aiming !== null) scene.aiming = null
    else if (scene.deploying !== null) scene.deploying = null
    else if (scene.patrolling) scene.patrolling = false
    else if (scene.routing) scene.routing = null
    else if (scene.serving) scene.serving = null
    else if (scene.paving) {
      scene.paving = null
      scene.paveFrom = null
    } else if (scene.placing) scene.placing = null
    else return false
    return true
  }
  /**
   * Бросает начатое мышью: протяжку камеры, рамку выделения, уложенное покрытие и тянутое в редакторе.
   * Зовётся, когда мышь дальше не наша: окно потеряло фокус, вкладка скрылась, протяжку прервал браузер
   * (pointercancel) или нажат Esc. true — бросать было что.
   */
  const cancelDrag = () => {
    const dragged = pressed !== null || touch.active || scene.selectionBox !== null || scene.paveFrom !== null
    if (touch.active) motion.cancelDrag()
    touch.cancel()
    pressed = null
    anchor = null
    scene.selectionBox = null
    scene.paveFrom = null
    motion.release()
    scene.edit?.cancel()
    return dragged
  }
  /** Отдаёт набранный маршрут выбранным грузовикам; меньше двух остановок — набор просто кончается. */
  const finishRoute = () => {
    const stops = scene.routing ?? []
    scene.routing = null
    if (stops.length > 1) scene.sim.send(scene.player, { type: 'route', units: [...scene.selection], stops })
  }
  /** Назначает выбранным грузовикам отмеченные здания; ничего не отмечено — набор просто кончается. */
  const finishServe = () => {
    const buildings = scene.serving ?? []
    scene.serving = null
    if (buildings.length) scene.sim.send(scene.player, { type: 'serve', units: [...scene.selection], buildings })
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
  canvas.addEventListener('lostpointercapture', onLostCapture)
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
    // Указатель у края экрана двигает камеру только пока тянут рамку выделения: она растёт за край.
    const pointer = paused || !scene.selectionBox ? null : scene.touch ? camera.pointer : screenPointer
    // Края — у видимой части карты, а не окна: верхняя полоса и нижняя панель закрывают свои края.
    const { inset } = camera
    const edgeX = pointer ? Number(pointer.x >= camera.width - inset.right - EDGE) - Number(pointer.x <= inset.left + EDGE) : 0
    const edgeY = pointer ? Number(pointer.y >= camera.height - inset.bottom - EDGE) - Number(pointer.y <= inset.top + EDGE) : 0
    const right = Math.sign(Number(keys.has('KeyD') || keys.has('ArrowRight')) - Number(keys.has('KeyA') || keys.has('ArrowLeft')) + edgeX)
    const down = Math.sign(Number(keys.has('KeyS') || keys.has('ArrowDown')) - Number(keys.has('KeyW') || keys.has('ArrowUp')) + edgeY)
    motion.update(seconds, right * speed, down * speed)
    if (scene.touch && !anchor && !scene.paveFrom && !scene.edit) camera.pointer = !paused && !touchPlacement() ? touch.holding(performance.now()) : null
    if (scene.edit) {
      // Редактор сам решает, что показать под указателем; выбора места и приказов игрока в нём нет.
      scene.edit.hover(camera.pointerTile)
      for (const entity of scene.selection) if (!scene.sim.world.alive(entity)) scene.selection.delete(entity)
      return
    }
    if (pressed?.dragged || (touch.active && scene.selectionBox)) stretchBox()

    // Погибшие и исчезнувшие выпадают из выделения.
    for (const entity of scene.selection) if (!scene.sim.world.alive(entity)) scene.selection.delete(entity)
    // Место под здание выбирают строителями: без них выбор отменяется.
    if (scene.placing) {
      let builders = false
      for (const entity of scene.selection) builders ||= scene.sim.world.get(entity, Unit)?.type === 'builder'
      if (!builders) scene.placing = null
    }
    // Место выбирают выбранному своему MCV: его сняли с выбора или он уже разворачивается — выбор отменяется.
    if (scene.deploying !== null && (!scene.selection.has(scene.deploying) || !canSendDeploy(scene.sim, scene.player, scene.deploying))) scene.deploying = null
    // Не хватает кредитов даже на тайл покрытия — укладка выключается: её оплачивают сразу. Здания и всё, что строят
    // как здание, закладывают и без кредитов — стройка подождёт их.
    const prices = scene.paving ? PAVE_COSTS[scene.paving] : undefined
    if (prices && creditsOf(scene.sim, scene.player) < Math.min(...prices)) scene.paving = null
    // Наводят готовую боеголовку выбранной своей шахты: шахту сняли с выбора, она пуста или пуск уже идёт — наводка кончается.
    if (scene.aiming !== null && (!scene.selection.has(scene.aiming) || !scene.sim.world.get(scene.aiming, Silo)?.ready)) scene.aiming = null
    // Патруль набирают бойцам: без них набор отменяется.
    if (scene.patrolling) {
      let fighters = false
      for (const entity of scene.selection) fighters ||= canFight(scene.sim, entity)
      if (!fighters) scene.patrolling = false
    }
    // Маршрут набирают грузовикам: без них набор отменяется.
    if (scene.routing) {
      let trucks = false
      for (const entity of scene.selection) trucks ||= scene.sim.world.has(entity, Hauler)
      if (!trucks) scene.routing = null
    }
    if (scene.serving) {
      let trucks = false
      for (const entity of scene.selection) trucks ||= scene.sim.world.has(entity, Hauler)
      if (!trucks) scene.serving = null
    }
    // Приказ — выбранным грузовикам: без них окно закрывается и выбор кончается, как и без самого склада.
    if ((scene.carrying || scene.truckMenu !== null) && !trucksSelected().length) scene.carrying = scene.truckMenu = null
    if (scene.truckMenu !== null && !scene.sim.world.alive(scene.truckMenu)) scene.truckMenu = null
    if (scene.carrying && scene.carrying !== 'source' && !scene.sim.world.alive(scene.carrying.from as Entity)) scene.carrying = null
    // Покрытие кладут и снимают строители.
    if (scene.paving) {
      let builders = false
      for (const entity of scene.selection) builders ||= scene.sim.world.get(entity, Unit)?.type === 'builder'
      if (!builders) scene.paving = null
    }
  }

  return {
    update,
    lookAtSelection,
    selectGroup,
    assignGroup,
    cancelMode,
    confirmPlacement() {
      if (!touchPlacement()) return
      const { x, y } = camera.viewCenter
      release(LEFT, false, camera.screenToTile(x, y), touchModifiers())
    },
    /** «Готово» полосы режима: набранный маршрут и список обслуживания отдаются грузовикам, остальные режимы просто кончаются. */
    finishMode() {
      if (scene.routing) finishRoute()
      else if (scene.serving) finishServe()
      else cancelMode()
    },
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
      canvas.removeEventListener('lostpointercapture', onLostCapture)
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
