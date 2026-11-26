// Панель редактора на холсте — режим бога над миром: кистью правится карта, ставятся и сносятся здания и юниты любого
// игрока, у выбранного — владелец, прочность и склад, у игрока — кредиты. Каждая правка — EditOp: так одна и та же
// панель правит и сохранение, и живой мир на сервере. Пока панель открыта, левая и правая кнопки на холсте — её.
// Перенесено со страницы (packages/client/src/ui/EditorPanel.tsx): та же логика, отрисовка — вызовами ui.

import type { Entity } from '@kharos/ecs'
import type { Point } from '../../game/camera'
import type { Game } from '../../game/game'
import { ordersAt } from '../../game/orders'
import { placementOf } from '../../game/placing'
import type { SceneEdit } from '../../game/scene'
import { hostText, t, textOf, type Key } from '@kharos/i18n'
import { Biome, Dunes as DUNES_OF, MAX_PEAK_RADIUS, Terrain, type Dunes } from '@kharos/shared/terrain'
import { BUILDING_TYPES, Owner, UNIT_TYPES, Unit, creditsOf, type BuildingType, type Sim, type UnitType } from '@kharos/sim-ts'
import { DEPOSIT_KINDS, DEPOSIT_SIZE, DEPOSIT_TYPES, depositAt, reserveLeft, type DepositKind } from '@kharos/sim-ts/deposits'
import {
  canPutDeposit,
  depositUnder,
  depositsInBox,
  describeTile,
  entitiesIn,
  entityAt,
  erase,
  moveGhost,
  playerCamera,
  playersOf,
  type Brush,
  type BrushShape,
} from '@kharos/sim-ts/editor'
import type { EditOp, EditResult } from '@kharos/sim-ts/editOps'
import { drawEntityInspector } from './entityInspector'
import { chips, menuButton, numberField, slider } from '../form'
import type { Ui } from '../ui'
import { COLORS } from '../widgets'

type Tool = 'select' | 'paint' | 'building' | 'unit' | 'deposit'
const TOOLS: Tool[] = ['select', 'paint', 'building', 'unit', 'deposit']
/** Варианты кисти: значение и ключ его названия в словаре. */
const TERRAINS: [Terrain | undefined, Key][] = [
  [undefined, 'common.asIs'],
  [Terrain.Rock, 'editor.terrains.rock'],
  [Terrain.Sand, 'editor.terrains.sand'],
  [Terrain.Swamp, 'editor.terrains.swamp'],
  [Terrain.Mountain, 'editor.terrains.mountain'],
]
const DUNES: [Dunes | undefined, Key][] = [
  [undefined, 'common.asIs'],
  [DUNES_OF.Natural, 'editor.dunes.natural'],
  [DUNES_OF.None, 'editor.dunes.none'],
  [DUNES_OF.Many, 'editor.dunes.many'],
]
const BIOMES: [Biome | undefined, Key][] = [
  [undefined, 'common.asIs'],
  [Biome.Erg, 'editor.biomes.erg'],
  [Biome.SaltFlats, 'editor.biomes.saltFlats'],
  [Biome.RedWastes, 'editor.biomes.redWastes'],
  [Biome.Marsh, 'editor.biomes.marsh'],
]
const SHAPES: [BrushShape, Key][] = [
  ['square', 'editor.shapes.square'],
  ['circle', 'editor.shapes.circle'],
  ['spray', 'editor.shapes.spray'],
]
const TIERS: (number | undefined)[] = [undefined, 0, 1, 2, 3]
const CLIFFS: [boolean | undefined, Key][] = [
  [undefined, 'common.asIs'],
  [true, 'editor.cliff'],
  [false, 'editor.gentle'],
]
/** Ширина панели и её содержимого. */
export const EDITOR_WIDTH = 300
const INNER = EDITOR_WIDTH - 24

/** Варианты на текущем языке. */
const named = <T>(options: [T, Key][]): [T, string][] => options.map(([value, key]) => [value, t(key)])

/** Название значения из вариантов кисти; нет такого — прочерк. */
const nameIn = <T>(options: [T | undefined, Key][], value: T) => {
  const key = options.find(([option]) => option === value)?.[1]
  return key ? t(key) : '—'
}

export interface EditorPanelOptions {
  /** Мир, по которому панель показывает, что есть: у сетевого редактора — копия мира с хоста. */
  sim: Sim
  game: Pick<Game, 'scene' | 'lookAt'>
  /** Применяет правку: локально — сразу и с ответом, в сети — шлёт хосту, и ответ придёт в чат. */
  apply(edit: EditOp): EditResult
  /** Редактор живого мира на сервере: правки доходят через тик, призрака юнита нет, игрок сцены остаётся своим. */
  remote?: boolean
  /** Ники игроков по номеру: на сервере игроков узнают по ним, а не по номерам. */
  names?: () => ReadonlyMap<number, string>
  /** Правка ушла: локальный редактор помечает несохранённое. */
  changed?(): void
}

export interface EditorPanel {
  /** Панель справа: заголовок, подзаголовок и кнопки внизу (выйти, сохранить) — их рисует footer. top — отступ сверху. */
  draw(ui: Ui, title: string, subtitle: string, top: number, footer: () => void): void
  destroy(): void
}

export function createEditorPanel({ sim, game, apply, remote = false, names, changed }: EditorPanelOptions): EditorPanel {
  const label = (id: number) => (names?.().has(id) ? `${id} ${names().get(id)}` : String(id))
  let tool: Tool = 'select'
  let player = playersOf(sim)[0] ?? 1
  let brush: Brush = { terrain: Terrain.Rock, shape: 'square' }
  let size = 3
  let building: BuildingType = 'generator'
  let unit: UnitType = 'tank'
  let status = ''
  let hover: { x: number; y: number } | null = null
  /** Вид и запас месторождения, которое кладёт инструмент «Ресурсы». */
  let kind: DepositKind = 'metal'
  let reserve = DEPOSIT_KINDS.metal.max
  /** Приказ мышью: следующий щелчок по карте — приказ выбранным юнитам. */
  let ordering = false
  /** Призрак юнита под указателем, см. moveGhost. В сетевом редакторе его нет: мир копии правит только хост. */
  let ghost: Entity | undefined
  /** Выбранные месторождения: левые верхние тайлы. */
  let pickedSpots: { x: number; y: number }[] = []
  const { scene } = game

  /** Правка: ответ — в строку состояния; удалась — панель помечает её. */
  const edit = (op: EditOp) => {
    const failed = apply(op)
    if (failed) status = textOf(hostText(failed))
    else {
      status = ''
      changed?.()
    }
    return !failed
  }
  const picked = () => pickedSpots.map((at) => depositAt(sim, at.x, at.y)).filter((spot) => spot !== null)
  const isPicked = (spot: { x: number; y: number }) => pickedSpots.some((at) => at.x === spot.x && at.y === spot.y)
  const spotsOf = (list: readonly { x: number; y: number }[]) => list.map(({ x, y }) => ({ x, y }))
  const clearPicks = () => {
    scene.selection.clear()
    pickedSpots = []
  }
  const eraseSelection = () => {
    const entities = [...scene.selection]
    const spots = picked()
    if (!entities.length && !spots.length) return
    if (entities.length) edit({ op: 'erase', entities })
    if (spots.length) edit({ op: 'removeDeposit', spots: spotsOf(spots) })
    clearPicks()
  }
  /** Где ляжет месторождение под указателем на тайле (x, y): серединой под ним, как здание. */
  const depositSpot = (x: number, y: number) => ({ x: x - Math.floor(DEPOSIT_SIZE / 2), y: y - Math.floor(DEPOSIT_SIZE / 2) })
  /** Убирает призрак юнита: он не часть мира. */
  const dropGhost = () => {
    if (ghost !== undefined) erase(sim, ghost)
    ghost = undefined
  }
  /** Инструмент и игрок — в сцену: от них зависит, что показано под указателем. */
  const sync = () => {
    // Ничьё — не игрок: смотреть его глазами незачем. В сети сцена смотрит глазами своего игрока.
    if (!remote) scene.player = player || playersOf(sim)[0] || 1
    scene.targeting = tool === 'building' ? { type: 'place', building } : null
    scene.selectionBox = null
    if (tool !== 'unit') dropGhost()
  }

  /** Приказ мышью выбранным юнитам: каждому — от имени его владельца, как правой кнопкой в игре. */
  const giveOrders = (point: { x: number; y: number }, queue: boolean) => {
    const byOwner = new Map<number, Entity[]>()
    for (const entity of scene.selection) {
      if (!sim.world.has(entity, Unit)) continue
      const owner = sim.world.get(entity, Owner)?.player ?? 0
      byOwner.set(owner, [...(byOwner.get(owner) ?? []), entity])
    }
    const viewer = scene.player
    const orders: EditOp[] = []
    for (const [owner, units] of byOwner) {
      // Свой и чужой — с точки зрения владельца: по его врагу — атака, по его стройке — помощь.
      scene.player = owner
      for (const command of ordersAt(scene, units, point, queue)) orders.push({ op: 'order', player: owner, command })
    }
    scene.player = viewer
    if (!orders.length) status = t('host.order')
    for (const order of orders) edit(order)
  }

  /** Обработчик кнопок мыши на холсте: что делает инструмент. */
  const createEdit = (): SceneEdit => {
    /** Что тянут мышью: выбранное разом, рамку выделения или рамку камеры игрока. */
    type Drag = { kind: 'group' | 'box' | 'camera' | 'zoom'; from: Point }
    let dragging: Drag | null = null
    /** Рамка камеры выбранного игрока: что видно на экране размером с этот, в тайлах. */
    const cameraBox = () => {
      const view = player ? playerCamera(sim, player) : undefined
      if (!view) return null
      const halfWidth = scene.camera.width / view.zoom / 2
      const halfHeight = scene.camera.height / view.zoom / 2
      return { view, left: view.x - halfWidth, top: view.y - halfHeight, right: view.x + halfWidth, bottom: view.y + halfHeight }
    }
    /** Попала ли точка в рамку камеры: в угол — менять масштаб, в край — двигать. */
    const cameraHit = (point: Point) => {
      const box = cameraBox()
      if (!box) return null
      const reach = 10 / scene.camera.zoom
      const nearX = Math.min(Math.abs(point.x - box.left), Math.abs(point.x - box.right)) < reach
      const nearY = Math.min(Math.abs(point.y - box.top), Math.abs(point.y - box.bottom)) < reach
      const withinX = point.x > box.left - reach && point.x < box.right + reach
      const withinY = point.y > box.top - reach && point.y < box.bottom + reach
      if (nearX && nearY) return 'zoom'
      if ((nearX && withinY) || (nearY && withinX)) return 'camera'
      return null
    }
    const targetAt = (point: Point) => entityAt(sim, point.x, point.y) ?? depositUnder(sim, point.x, point.y)
    const isSelected = (target: Entity | Point) => typeof target === 'number' ? scene.selection.has(target) : isPicked(target)

    function startSelection(point: Point, shift: boolean) {
      const handle = cameraHit(point)
      if (handle) {
        dragging = { kind: handle, from: point }
        return
      }
      const target = targetAt(point)
      if (target === null) {
        if (!shift) clearPicks()
        dragging = { kind: 'box', from: point }
        return
      }

      const chosen = isSelected(target)
      if (shift && chosen) {
        if (typeof target === 'number') scene.selection.delete(target)
        else pickedSpots = pickedSpots.filter(at => at.x !== target.x || at.y !== target.y)
        return
      }
      if (!shift && !chosen) clearPicks()
      if (typeof target === 'number') scene.selection.add(target)
      else if (!chosen) pickedSpots.push({ x: target.x, y: target.y })
      dragging = { kind: 'group', from: { x: Math.floor(point.x), y: Math.floor(point.y) } }
    }

    function dragCamera(drag: Drag, point: Point) {
      const view = player ? playerCamera(sim, player) : undefined
      if (!view) return
      if (drag.kind === 'camera') {
        edit({ op: 'camera', player, camera: { ...view, x: view.x + point.x - drag.from.x, y: view.y + point.y - drag.from.y } })
        drag.from = point
      } else {
        const half = Math.max(Math.abs(point.x - view.x) / scene.camera.width, Math.abs(point.y - view.y) / scene.camera.height)
        edit({ op: 'camera', player, camera: { ...view, zoom: scene.camera.clampZoom(1 / (2 * Math.max(half, 1e-3))) } })
      }
    }

    function selectBox(from: Point, point: Point, release: boolean) {
      const left = Math.min(from.x, point.x)
      const top = Math.min(from.y, point.y)
      const right = Math.max(from.x, point.x)
      const bottom = Math.max(from.y, point.y)
      const hits = entitiesIn(sim, left, top, right, bottom)
      if (!release) {
        scene.selectionBox = { fromX: from.x, fromY: from.y, toX: point.x, toY: point.y, hits }
        return
      }
      scene.selectionBox = null
      for (const entity of hits) scene.selection.add(entity)
      for (const spot of depositsInBox(sim, left, top, right, bottom)) {
        if (!isPicked(spot)) pickedSpots.push({ x: spot.x, y: spot.y })
      }
    }

    function moveGroup(drag: Drag, point: Point) {
      const x = Math.floor(point.x), y = Math.floor(point.y)
      const dx = x - drag.from.x, dy = y - drag.from.y
      if (dx === 0 && dy === 0) return
      if (edit({ op: 'move', entities: [...scene.selection], dx, dy, deposits: [...pickedSpots] })) {
        pickedSpots = pickedSpots.map(at => ({ x: at.x + dx, y: at.y + dy }))
        drag.from = { x, y }
      }
    }

    function place(tool: 'building' | 'unit' | 'deposit', point: Point) {
      const x = Math.floor(point.x), y = Math.floor(point.y)
      if (tool === 'building') {
        const placement = placementOf(scene)
        if (placement) edit({ op: 'building', type: placement.type, x: placement.x, y: placement.y, player })
      } else if (tool === 'unit') {
        dropGhost()
        edit({ op: 'unit', type: unit, x, y, player })
      } else {
        const at = depositSpot(x, y)
        edit({ op: 'deposit', x: at.x, y: at.y, kind, reserve })
      }
    }

    let lastPaintTile = ''
    return {
      press(point, phase, shift) {
        if (ordering && phase === 'down') {
          giveOrders(point, shift)
          if (!shift) ordering = false
          return
        }
        if (tool === 'paint') {
          const x = Math.floor(point.x), y = Math.floor(point.y)
          const tile = `${x},${y}`
          if (phase === 'up' || (phase === 'drag' && tile === lastPaintTile)) return
          lastPaintTile = tile
          edit({ op: 'paint', x, y, size, brush })
          return
        }
        if (phase === 'down' && tool !== 'select') return place(tool, point)

        if (dragging?.kind === 'camera' || dragging?.kind === 'zoom') dragCamera(dragging, point)
        else if (tool !== 'select') return
        else if (phase === 'down') startSelection(point, shift)
        else if (dragging?.kind === 'box') selectBox(dragging.from, point, phase === 'up')
        else if (dragging?.kind === 'group') moveGroup(dragging, point)
        if (phase === 'up') dragging = null
      },
      cancel() {
        dragging = null
        lastPaintTile = ''
        scene.selectionBox = null
      },
      secondary(point) {
        const target = targetAt(point)
        if (target === null) return
        if (isSelected(target)) return eraseSelection()
        if (typeof target === 'number') edit({ op: 'erase', entities: [target] })
        else edit({ op: 'removeDeposit', spots: [{ x: target.x, y: target.y }] })
      },
      hover(tile) {
        hover = tile
        // Месторождение, которое встанет по щелчку, — призраком под указателем.
        const at = tile && depositSpot(tile.x, tile.y)
        scene.depositGhost = tool === 'deposit' && at ? { ...at, kind, blocked: !canPutDeposit(sim, at.x, at.y) } : null
        // Юнит, который встанет по щелчку, — тоже призраком.
        if (tool === 'unit' && tile && !remote) ghost = moveGhost(sim, ghost, unit, player, tile.x, tile.y)
        else dropGhost()
        // Пометки: выбранные месторождения, кисть карты и камера выбранного игрока — рамка экрана с крестом.
        const marks = picked().map((spot) => ({ fromX: spot.x, fromY: spot.y, toX: spot.x + DEPOSIT_SIZE, toY: spot.y + DEPOSIT_SIZE }))
        const box = cameraBox()
        if (box) {
          const arm = 12 / scene.camera.zoom
          marks.push({ fromX: box.left, fromY: box.top, toX: box.right, toY: box.bottom })
          marks.push({ fromX: box.view.x - arm, fromY: box.view.y, toX: box.view.x + arm, toY: box.view.y })
          marks.push({ fromX: box.view.x, fromY: box.view.y - arm, toX: box.view.x, toY: box.view.y + arm })
        }
        if (tool === 'paint' && tile) {
          const from = Math.floor(size / 2)
          marks.push({ fromX: tile.x - from, fromY: tile.y - from, toX: tile.x - from + size, toY: tile.y - from + size })
        }
        scene.marks = marks
      },
    }
  }

  scene.edit = createEdit()
  sync()

  // Delete и Backspace сносят выбранное, Escape снимает приказ мышью.
  const onKey = (event: KeyboardEvent) => {
    if (event.code === 'Delete' || event.code === 'Backspace') eraseSelection()
    if (event.code === 'Escape') ordering = false
  }
  window.addEventListener('keydown', onKey)

  /** Строка выбора с подписью сверху: варианты в ряд, с переносом. */
  const choice = <T>(ui: Ui, id: string, title: string, options: [T, string][], value: T): { picked: T } | null => {
    ui.text(title, { color: COLORS.dim })
    return chips(ui, id, options, value, INNER, { small: true })
  }

  return {
    draw(ui, title, subtitle, top, footer) {
      const players = playersOf(sim)
      const selected = [...scene.selection].filter((entity) => sim.world.alive(entity) && entity !== ghost)
      const tile = hover ? describeTile(sim, hover.x, hover.y) : null
      const spots = picked()
      // Высота — от отступа сверху до низа экрана; длинное содержимое прокручивается.
      ui.box({ id: 'editor', anchor: { right: 8, top, bottom: 8 }, width: Math.min(EDITOR_WIDTH, ui.width - 32), skin: 'panel', padding: 12, direction: 'column', gap: 10, align: 'stretch' }, () => {
        ui.box({ direction: 'row', justify: 'between', gap: 8 }, () => {
          ui.text(title, { font: 'title', color: COLORS.bright })
          ui.box({ grow: 1, direction: 'row', justify: 'end' }, () => ui.text(subtitle, { color: COLORS.dim, ellipsis: true }))
        })
        ui.box({ id: 'editor:body', grow: 1, scroll: true, direction: 'column', gap: 10, align: 'stretch' }, () => {
          // Игрок: номер (и ник), новый игрок, его камера и кредиты.
          ui.box({ direction: 'column', gap: 6 }, () => {
            ui.text(t('editor.player'), { color: COLORS.dim })
            const options: [number, string][] = [[0, '0'], ...players.map((id): [number, string] => [id, label(id)]), [-1, '+']]
            const picked = chips(ui, 'editor:player', options, player, INNER, { small: true, tips: [t('editor.nobodyTip'), ...players.map(() => undefined), t('editor.newPlayer')] })
            if (picked?.picked === -1) {
              const next = Math.max(0, ...players) + 1
              if (edit({ op: 'addPlayer' })) player = next
              sync()
            } else if (picked) {
              player = picked.picked
              sync()
            }
            if (player > 0) {
              const camera = playerCamera(sim, player)
              ui.box({ direction: 'row', gap: 2 }, () => {
                if (menuButton(ui, 'editor:camera', camera ? t('editor.cameraHere') : t('editor.setCamera'), { height: 24, padding: [2, 6], tip: t('editor.cameraTip') })) {
                  edit({ op: 'camera', player, camera: { ...scene.camera.focus, zoom: scene.camera.zoom } })
                }
                if (camera) {
                  if (menuButton(ui, 'editor:toCamera', t('editor.toCamera'), { height: 24, padding: [2, 6] })) game.lookAt(camera.x, camera.y)
                  if (menuButton(ui, 'editor:dropCamera', t('editor.dropCamera'), { height: 24, padding: [2, 6] })) edit({ op: 'camera', player })
                }
              })
              ui.box({ direction: 'row', align: 'center', justify: 'between', width: INNER }, () => {
                ui.text(t('common.credits'))
                const credits = numberField(ui, 'editor:credits', creditsOf(sim, player), { width: 90, min: 0, live: true })
                if (credits !== null) edit({ op: 'credits', player, amount: credits })
              })
            }
          })

          // Инструменты и их настройки.
          ui.box({ direction: 'column', gap: 6 }, () => {
            const next = chips(ui, 'editor:tool', TOOLS.map((id) => [id, t(`editor.tools.${id}`)] as const), tool, INNER, { small: true })
            if (next) {
              tool = next.picked
              sync()
            }
            if (tool === 'paint') {
              const terrain = choice(ui, 'editor:terrain', t('editor.ground'), named(TERRAINS), brush.terrain)
              if (terrain) brush = { ...brush, terrain: terrain.picked }
              const biome = choice(ui, 'editor:biome', t('editor.biome'), named(BIOMES), brush.biome)
              if (biome) brush = { ...brush, biome: biome.picked }
              const tier = choice(ui, 'editor:tier', t('editor.tier'), TIERS.map((value): [number | undefined, string] => [value, value === undefined ? t('common.asIs') : String(value)]), brush.tier)
              if (tier) brush = { ...brush, tier: tier.picked }
              const cliff = choice(ui, 'editor:cliff', t('editor.edge'), named(CLIFFS), brush.cliff)
              if (cliff) brush = { ...brush, cliff: cliff.picked }
              const dunes = choice(ui, 'editor:dunes', t('editor.dunesOnSand'), named(DUNES), brush.dunes)
              if (dunes) brush = { ...brush, dunes: dunes.picked }
              const shape = choice(ui, 'editor:shape', t('editor.shape'), named(SHAPES), brush.shape ?? 'square')
              if (shape) brush = { ...brush, shape: shape.picked }
              ui.text(t('editor.brush', { size }), { color: COLORS.dim })
              size = slider(ui, 'editor:size', size, { min: 1, max: 15, step: 2, width: INNER })
              ui.text(`${t('editor.paintNote', { tiles: Math.round(MAX_PEAK_RADIUS * 2) })}${remote ? t('editor.paintNoteRemote') : t('editor.paintNoteLocal')}`, { color: COLORS.dim, wrap: INNER })
            }
            if (tool === 'building' || tool === 'unit') {
              // Список — в два столбца, прокручивается сам.
              const list: [string, string][] = tool === 'building' ? BUILDING_TYPES.map((type) => [type, t(`buildings.${type}`)]) : UNIT_TYPES.map((type) => [type, t(`units.${type}`)])
              const current = tool === 'building' ? building : unit
              const half = (INNER - 2) / 2
              ui.box({ id: 'editor:list', direction: 'column', gap: 2, maxHeight: Math.round(ui.height * 0.4), scroll: true }, () => {
                for (let i = 0; i < list.length; i += 2) {
                  ui.box({ direction: 'row', gap: 2 }, () => {
                    for (const [value, name] of list.slice(i, i + 2)) {
                      if (menuButton(ui, `editor:item:${value}`, name, { active: value === current, width: half, height: 26, padding: [2, 6] })) {
                        if (tool === 'building') building = value as BuildingType
                        else unit = value as UnitType
                        sync()
                      }
                    }
                  })
                }
              })
            }
            if (tool === 'deposit') {
              const picked = choice(ui, 'editor:kind', t('editor.newDeposit'), DEPOSIT_TYPES.map((type): [DepositKind, string] => [type, t(`goods.${type}`)]), kind)
              if (picked) {
                kind = picked.picked
                reserve = DEPOSIT_KINDS[kind].max
              }
              ui.box({ direction: 'row', align: 'center', justify: 'between', width: INNER }, () => {
                ui.text(t('editor.reserve'))
                const next = numberField(ui, 'editor:reserve', reserve, { width: 90, min: 0, live: true })
                if (next !== null) reserve = next
              })
              ui.text(t('editor.depositNote'), { color: COLORS.dim, wrap: INNER })
            }
            if (tool === 'select') ui.text(t('editor.selectNote'), { color: COLORS.dim, wrap: INNER })
          })

          if (tool === 'select' && spots.length) {
            ui.box({ direction: 'column', gap: 6 }, () => {
              ui.text(spots.length === 1 ? `${t(`goods.${spots[0].kind}`)} · ${spots[0].x}, ${spots[0].y}` : t('editor.deposits', { count: spots.length }), { color: COLORS.dim })
              const same = spots.every((spot) => spot.kind === spots[0].kind) ? spots[0].kind : undefined
              const picked = choice(ui, 'editor:spotKind', t('editor.kind'), DEPOSIT_TYPES.map((type): [DepositKind | undefined, string] => [type, t(`goods.${type}`)]), same)
              if (picked?.picked) edit({ op: 'setDeposit', spots: spotsOf(spots), kind: picked.picked })
              ui.box({ direction: 'row', align: 'center', justify: 'between', width: INNER }, () => {
                ui.text(spots.length > 1 ? t('editor.leftEach') : t('editor.left'))
                const left = numberField(ui, 'editor:left', reserveLeft(sim, spots[0].x, spots[0].y), { width: 90, min: 0, live: true })
                if (left !== null) edit({ op: 'setDeposit', spots: spotsOf(spots), left })
              })
            })
          }
          if (tool === 'select' && selected.length) ordering = drawEntityInspector(ui, sim, selected, { width: INNER, label, edit, ordering })
          if ((selected.length || spots.length) && tool === 'select' && menuButton(ui, 'editor:erase', t('editor.eraseSelected'), { danger: true })) eraseSelection()
        })

        // Подвал: что под указателем, ответ правки и кнопки.
        const where = tile && hover
          ? `${hover.x}, ${hover.y} · ${nameIn(TERRAINS, tile.terrain)} · ${nameIn(BIOMES, tile.biome)}${tile.tier === undefined ? '' : ` · ${t('editor.tierOf', { tier: tile.tier })}`}${tile.cliff ? ` · ${t('editor.cliff')}` : ''}${tile.foot ? ` · ${t('editor.foot')}` : ''}`
          : ''
        ui.box({ minHeight: 16 }, () => ui.text(`${where}${status ? `${where ? ' · ' : ''}${status}` : ''}`, { color: COLORS.dim, wrap: INNER }))
        ui.box({ direction: 'row', justify: 'end', gap: 4 }, footer)
      })
    },
    destroy() {
      window.removeEventListener('keydown', onKey)
      dropGhost()
      scene.edit = undefined
      scene.marks = []
      scene.depositGhost = null
      scene.targeting = null
      scene.selectionBox = null
      scene.selection.clear()
    },
  }
}
