import { isOwn } from '@kharos/sim'
import { canAttack, canFight } from '@kharos/sim/combat'
import { Building, Position, Producer, Unit } from '@kharos/sim/components'
import { isCarrySource } from '@kharos/sim/logistics'
import type { Point } from '../camera/view'
import { unitUnder } from './orders'
import { sendCommand, type Scene } from '../scene'
import type { createSelectionControls, Modifiers } from './selection'
import { addFreightTargets, pickingGroup } from './freight'
import { chooseTarget, selectedTrucks, storeAt } from './targeting'

/** Действия над точкой карты общие для мыши, жестов и кнопок HUD. Координаты заданы в тайлах. */
export function createMapActions(scene: Scene, selection: ReturnType<typeof createSelectionControls>) {
  const unitAt = (x: number, y: number) => unitUnder(scene, x, y)
  /** Выбраны только свои производящие здания: правый щелчок задаёт им всем точку сбора. */
  const rallying = () => {
    const { world } = scene.sim
    if (!scene.selection.size) return false
    for (const entity of scene.selection) {
      if (!world.has(entity, Building) || !world.has(entity, Producer) || !isOwn(scene.sim, scene.player, entity)) return false
    }
    return true
  }

  /** Обычный правый щелчок по полю. Хост заново проверит контекст отправленного приказа. */
  const orderAt = (point: Point, queue: boolean) => {
    const { sim, player, selection } = scene
    if (!selection.size) return
    if (rallying()) {
      for (const building of selection) sendCommand(scene, { type: 'rally', building, x: Math.floor(point.x), y: Math.floor(point.y) })
      return
    }
    if (!queue && selectedTrucks(scene).length === selection.size) {
      const store = storeAt(scene, point)
      if (store !== undefined && isCarrySource(sim, player, store)) {
        scene.truckMenu = store
        return
      }
    }
    sendCommand(scene, { type: 'order', units: [...selection], x: point.x, y: point.y, queue })
  }

  /** При наборе патруля и наводке удара протяжка мышью переключает игрока на выделение. */
  const canBoxSelect = () => pickingGroup(scene.targeting) || !scene.targeting || scene.targeting.type === 'patrol' || scene.targeting.type === 'aim'
  const touchPlacement = () => !scene.edit && (scene.targeting?.type === 'place' || scene.targeting?.type === 'deploy')

  const primary = (point: Point, modifiers: Modifiers, dragged = false) => {
    if (scene.edit) return scene.edit.press(point, 'up', modifiers.shiftKey)
    const box = scene.selectionBox
    scene.selectionBox = null
    if (dragged && scene.targeting?.type !== 'pave') {
      if (!canBoxSelect()) return
      if (scene.targeting?.type === 'freight' && 'picked' in scene.targeting.pick) {
        if (box) addFreightTargets(scene, scene.targeting.pick, box.hits)
        return
      }
      scene.targeting = null
      if (box) return selection.select(box.hits, modifiers.shiftKey)
    }
    // В патруле щелчок по другому своему юниту заменяет выделение.
    const selecting = !scene.targeting || scene.targeting.type === 'patrol'
    const unit = selecting ? unitAt(point.x, point.y) : undefined
    if (scene.targeting?.type === 'patrol' && unit !== undefined && !scene.selection.has(unit)) scene.targeting = null
    if (scene.targeting) chooseTarget(scene, scene.targeting, point, modifiers.shiftKey, 'primary')
    else selection.selectAt(point, modifiers, unit)
  }

  const secondary = (point: Point, queue: boolean) => {
    if (scene.edit) return scene.edit.secondary(point)
    const target = scene.targeting
    if (target?.type === 'pave') target.from = null
    if (target) chooseTarget(scene, target, point, queue, 'secondary')
    else orderAt(point, queue)
  }

  const touchTap = (point: Point, held: boolean, modifiers: Modifiers) => {
    if (scene.touchPing && !scene.edit) {
      sendCommand(scene, { type: 'ping', x: point.x, y: point.y })
      scene.touchPing = false
      return
    }
    if (touchPlacement()) return
    const picking = scene.targeting && scene.targeting.type !== 'pave' && scene.targeting.type !== 'place' && scene.targeting.type !== 'deploy'
    if (held || picking) return primary(point, modifiers)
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
        secondary(target, modifiers.shiftKey)
        return
      }
    }
    const order = own === undefined && (moving || rallying())
    if (order) secondary(point, modifiers.shiftKey)
    else primary(point, modifiers)
  }

  return { primary, secondary, touchTap, canBoxSelect, touchPlacement }
}
