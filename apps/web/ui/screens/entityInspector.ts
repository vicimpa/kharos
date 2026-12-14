import type { Entity } from '@kharos/engine/ecs'
import { hasText, t } from '@kharos/i18n'
import type { GameView } from '@kharos/sim'
import {
  Armed, Building, Builds, Converting, Hauler, Health, Inventory, Orders, Owner, Path, Producer, Site, Tactics,
  Unit,
} from '@kharos/sim/components'
import { GOODS } from '@kharos/sim/economy'
import { type EditOp, playersOf, turretFacings } from '@kharos/sim/editor'
import type { Command } from '@kharos/sim/orders'
import { stanceSlots } from '../commands/pages'
import { chips, menuButton, numberField, slider } from '../form'
import type { Ui } from '../frame'
import { COLORS } from '../widgets'

const DEGREE = Math.PI / 180

/** Название приказа из очереди; у приказа без названия в словаре — его ключ. */
const orderName = (type: Command['type']) => {
  const key = `editor.orders.${type}`
  return hasText(key) ? t(key) : type
}

/** Что делает юнит или здание сейчас и что у него в очереди: строки для панели. */
function tasksOf(sim: GameView, entity: Entity): string[] {
  const { world } = sim
  const tasks: string[] = []
  const nameOf = (target: number) => {
    const unit = world.get(target as Entity, Unit)?.type
    const building = world.get(target as Entity, Building)?.type ?? world.get(target as Entity, Site)?.type
    return unit ? t(`units.${unit}`) : building ? t(`buildings.${building}`) : `#${target}`
  }
  const converting = world.get(entity, Converting)
  if (converting) tasks.push(world.has(entity, Unit) ? t('editor.task.deploying') : t('editor.task.packing'))
  const producer = world.get(entity, Producer)
  if (producer?.queue.length) tasks.push(t('editor.task.produces', { list: producer.queue.map((type) => t(`units.${type}`)).join(', ') }))
  const builds = world.get(entity, Builds)
  if (builds && world.alive(builds.site as Entity)) tasks.push(t(world.has(builds.site as Entity, Site) ? 'editor.task.builds' : 'editor.task.repairs', { name: nameOf(builds.site) }))
  const armed = world.get(entity, Armed)
  if (armed && armed.target >= 0 && world.alive(armed.target as Entity)) tasks.push(t('editor.task.attacks', { name: nameOf(armed.target) }))
  const hauler = world.get(entity, Hauler)
  if (hauler) {
    if (hauler.mine >= 0) tasks.push(t('editor.task.haulsFrom', { mine: hauler.mine }))
    if (hauler.route.length) tasks.push(t('editor.task.route', { stops: hauler.route.map(nameOf).join(' → ') }))
    if (hauler.supply >= 0) tasks.push(t('editor.task.supplies', { name: nameOf(hauler.supply) }))
    if (hauler.pickup >= 0) tasks.push(t('editor.task.pickup'))
    if (hauler.salvage) tasks.push(t('hud.job.salvage'))
    if (hauler.serve.length) tasks.push(t('editor.task.serves', { list: hauler.serve.map(nameOf).join(', ') }))
    if (hauler.from >= 0) tasks.push(t('editor.task.carries', { good: t(`goods.${hauler.resource}`), from: nameOf(hauler.from), to: hauler.to >= 0 ? nameOf(hauler.to) : '?' }))
  }
  const tactics = world.get(entity, Tactics)
  if (tactics?.patrol.length) tasks.push(t('editor.task.patrol', { points: tactics.patrol.length / 2 }))
  const path = world.get(entity, Path)
  if (path) tasks.push(t('editor.task.goes', { x: path.goalX, y: path.goalY }))
  for (const { command } of world.get(entity, Orders)?.list ?? []) tasks.push(t('editor.task.queued', { what: orderName(command.type) }))
  return tasks
}

interface InspectorOptions {
  width: number
  label(player: number): string
  edit(op: EditOp): void
  ordering: boolean
}

/** Показывает свойства выбранных сущностей и возвращает состояние кнопки приказа мышью. */
export function drawEntityInspector(ui: Ui, sim: GameView, entities: Entity[], { width, label, edit, ordering }: InspectorOptions) {
  const { world } = sim
  const first = entities[0]
  const type = world.get(first, Unit)?.type
  const buildingType = world.get(first, Building)?.type
  const name = type ? t(`units.${type}`) : buildingType ? t(`buildings.${buildingType}`) : '—'
  const health = world.get(first, Health)
  const inventory = world.get(first, Inventory)
  const owner = world.get(first, Owner)?.player ?? 0
  const players = [0, ...playersOf(sim)]
  const units = entities.filter((entity) => world.has(entity, Unit))
  const facing = units.length ? world.get(units[0], Unit)?.facing : undefined
  // У одного выбранного — ползунок на каждую турель, у нескольких — общий на все.
  const turrets = entities.length === 1 ? turretFacings(sim, first) : []
  const turretAt = entities.map((entity) => turretFacings(sim, entity)[0]).find((angle) => angle !== undefined)
  const stance = world.get(first, Tactics)?.stance
  const tasks = entities.length === 1 ? tasksOf(sim, first) : []
  const angleSlider = (id: string, title: string, angle: number, apply: (radians: number) => void) => {
    ui.text(title, { color: COLORS.dim })
    const degrees = Math.round(angle / DEGREE)
    const next = slider(ui, id, degrees, { min: -180, max: 180, step: 15, width })
    if (next !== degrees) apply(next * DEGREE)
  }
  ui.box({ direction: 'column', gap: 6 }, () => {
    ui.text(`${name}${entities.length > 1 ? t('editor.andMore', { count: entities.length - 1 }) : ''}`, { color: COLORS.dim })
    ui.text(t('editor.owner'), { color: COLORS.dim })
    const newOwner = chips(ui, 'editor:owner', players.map((id) => [id, label(id)] as const), owner, width, { small: true })
    if (newOwner) edit({ op: 'owner', entities, player: newOwner.picked })
    if (health) {
      const share = Math.round((health.value / health.max) * 100)
      ui.text(t('editor.health', { percent: share }), { color: COLORS.dim })
      const next = slider(ui, 'editor:health', share, { min: 1, max: 100, step: 1, width })
      if (next !== share) edit({ op: 'health', entities, share: next / 100 })
    }
    if (facing !== undefined) angleSlider('editor:hull', t('editor.hull', { degrees: Math.round(facing / DEGREE) }), facing, (angle) => edit({ op: 'facing', entities, angle }))
    turrets.forEach((angle, index) =>
      angleSlider(`editor:turret:${index}`, turrets.length > 1 ? t('editor.turretOf', { index: index + 1, degrees: Math.round(angle / DEGREE) }) : t('editor.turret', { degrees: Math.round(angle / DEGREE) }), angle, (next) => edit({ op: 'turret', entities, angle: next, index })),
    )
    if (entities.length > 1 && turretAt !== undefined) angleSlider('editor:turrets', t('editor.turrets', { degrees: Math.round(turretAt / DEGREE) }), turretAt, (angle) => edit({ op: 'turret', entities, angle }))
    if (units.length) {
      ui.text(t('editor.tasks'), { color: COLORS.dim })
      if (entities.length === 1) {
        if (tasks.length) for (const task of tasks) ui.text(task, { wrap: width })
        else ui.text(t('editor.idle'), { color: COLORS.dim })
      }
      if (stance) {
        const slots = stanceSlots()
        const picked = chips(ui, 'editor:stance', slots.map((slot) => [slot.stance, slot.label] as const), stance, width, { small: true, tips: slots.map((slot) => slot.title) })
        if (picked) for (const entity of entities) edit({ op: 'order', player: world.get(entity, Owner)?.player ?? 0, command: { type: 'stance', units: [entity], stance: picked.picked } })
      }
      ui.box({ direction: 'row', gap: 2 }, () => {
        if (menuButton(ui, 'editor:ordering', t('editor.mouseOrder'), { active: ordering, height: 24, padding: [2, 6], tip: t('editor.mouseOrderTip') })) ordering = !ordering
        if (menuButton(ui, 'editor:clear', t('editor.clearTasks'), { height: 24, padding: [2, 6] })) edit({ op: 'clearTasks', entities })
      })
    }
    if (inventory && entities.length === 1) {
      ui.text(t('editor.stock', { capacity: inventory.capacity }), { color: COLORS.dim })
      for (const good of GOODS) {
        ui.box({ direction: 'row', align: 'center', justify: 'between', width }, () => {
          ui.text(t(`goods.${good}`))
          const amount = numberField(ui, `editor:stock:${good}`, inventory.items[good] ?? 0, { width: 90, min: 0, live: true })
          if (amount !== null) edit({ op: 'stock', entity: first, good, amount })
        })
      }
    }
  })
  return ordering
}
