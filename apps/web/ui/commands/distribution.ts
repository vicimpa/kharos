import { t } from '@kharos/i18n'
import { NONE } from '@kharos/sim'
import { SALVAGE_RADIUS } from '@kharos/sim/logistics'
import { warePage } from './freight'
import { type Good, ORES } from '@kharos/sim/economy'
import type { HudState } from '../../game/hud/state'
import { BACK, CANCEL, type Actions, type Page, type Slot, type Slots } from './grid'

type Station = NonNullable<HudState['freight']['station']>

function stationCommands(slots: Slots, station: Station, request: NonNullable<HudState['request']>, page: Page, { freight, open, send }: Actions) {
  const { from, mines, line } = station
  const destination = (resource?: Good) => freight({ kind: 'supplyTo', from, resource })
  if (page === 'root') {
    slots[1] = {
      label: t('freight.gather'), title: t('freight.tips.gather'), active: mines.length > 0,
      run: () => freight({ kind: 'gather', station: from, picked: [...mines] }),
    }
    slots[2] = {
      label: t('freight.supplyTo'), active: !!line,
      title: line ? t('freight.configure') : t('freight.tips.supplyTo'),
      run: () => line ? open('supplyLine') : destination(),
    }
    if (!line) slots[3] = { label: t('grid.filter'), run: () => open('lineOre') }
    return
  }
  const set = (resource: Good | null, keep: number, target: number, trucks: number[]) => {
    if (!line) return destination(resource ?? undefined)
    send({ type: 'linkSupply', from, to: line.to, resource: resource ?? undefined, keep, target, trucks })
  }
  if (page === 'lineOre' || page === 'lineGoods' || page === 'lineMore') {
    const select = (resource: Good | null) => {
      set(resource, line?.keep ?? 0, line?.target ?? request.capacity, line?.trucks ?? [])
      if (line) open('supplyLine')
    }
    const ore = page === 'lineOre'
    const list = ore ? ORES : warePage(slots, request.goods, page, 'lineGoods', 'lineMore', open)
    list.forEach((good, i) => {
      if (!good || !request.goods.includes(good)) return
      slots[i] = { label: t(`goods.${good}`), good, active: line?.resource === good, run: () => select(good) }
    })
    if (ore) slots[8] = { label: t('freight.allOre'), active: line?.resource === null, run: () => select(null) }
    if (!slots[10]) slots[10] = { label: ore ? t('freight.goods') : t('grid.ore'), run: () => open(ore ? 'lineGoods' : 'lineOre') }
    slots[BACK] = { label: t('common.back'), run: () => open(!ore ? 'lineOre' : line ? 'supplyLine' : 'root') }
    return
  }
  if (page !== 'supplyLine') return
  if (line) {
    const { resource, keep, target, trucks } = line
    const lost = !line.address
    slots[0] = { label: t('freight.redirect'), title: t('freight.tips.supplyTo'), run: () => destination() }
    slots[1] = {
      label: resource ? t(`goods.${resource}`) : t('freight.allOre'), good: resource ?? undefined,
      title: t('grid.filter'), disabled: lost, run: () => open('lineOre'),
    }
    slots[2] = {
      label: t('freight.assignLine') + ' ×' + trucks.length, title: t('freight.tips.assignLine'), disabled: lost,
      run: () => freight({ kind: 'assignLine', from, picked: [...trucks] }),
    }
    if (trucks.length) slots[3] = { label: t('grid.truckAuto'), disabled: lost, run: () => set(resource, keep, target, []) }
    for (const [index, delta] of [-10, 10].entries()) {
      const suffix = delta > 0 ? ' +10' : ' −10'
      const nextKeep = Math.max(0, Math.min(request.capacity, keep + delta))
      const nextTarget = Math.max(1, Math.min(request.capacity, target === 1 && delta > 0 ? delta : target + delta))
      slots[4 + index] = {
        label: t('freight.keep') + suffix, title: t('freight.levels', { keep, target }), disabled: lost || keep === nextKeep,
        run: () => set(resource, nextKeep, target, trucks),
      }
      slots[6 + index] = {
        label: t('freight.target') + suffix, title: t('freight.levels', { keep, target }), disabled: lost || target === nextTarget,
        run: () => set(resource, keep, nextTarget, trucks),
      }
    }
    slots[CANCEL] = {
      label: t('freight.disconnect'),
      run: () => {
        send({ type: 'linkSupply', from, to: NONE })
        open('root')
      },
    }
  }
  slots[BACK] = { label: t('common.back'), run: () => open('root') }
}

export function distributionCommands(slots: Slots, state: HudState, page: Page, actions: Actions) {
  if (!state.freight) return
  const { collection, station, assignment, plane } = state.freight
  const { freight, send } = actions
  if (station && state.request) stationCommands(slots, station, state.request, page, actions)
  if (page === 'root' && collection) {
    slots[5] = {
      label: t('freight.deliverOre'), title: t('freight.tips.deliverOre'), active: collection.count > 0,
      run: () => freight({ kind: 'deliverOre', mines: collection.mines }),
    }
    if (collection.count) slots[6] = {
      label: t('grid.truckAuto'), title: t('freight.direct'),
      run: () => send({ type: 'collect', mines: collection.mines, station: NONE }),
    }
  }
  if (page === 'root' && state.haul && !state.construction) {
    if ((assignment || plane) && state.haul.job.kind === 'auto') slots[0] = null
    if (assignment) {
      const { from, to, target, keep, resource, peers } = assignment
      slots[7] = {
        label: t('freight.detach'), disabled: !assignment.address,
        run: () => send({ type: 'linkSupply', from, to, target, keep, resource: resource ?? undefined, trucks: peers }),
      }
    }
  }
  if (page === 'root' && state.tender) {
    const { units, bays } = state.tender
    for (const { resource, automatic } of bays) {
      const index = slots.findIndex(slot => !slot)
      if (index < 0) break
      const enabled = automatic === units.length
      slots[index] = {
        label: t(`goods.${resource}`), good: resource, lamp: enabled,
        title: t(enabled ? 'hud.flight.pause' : 'hud.flight.resume', { count: automatic, total: units.length }),
        run: () => send({ type: 'autoSupply', units, resource, on: !enabled }),
      }
    }
  }
  if (page === 'root' || page === 'flight') {
    flightCommands(slots, state, page, actions)
    if (page === 'root' && state.haul && !plane?.flight && !state.construction) {
      const index = [6, 7, 5, 10].find(i => !slots[i])
      const { units, job } = state.haul
      if (index !== undefined) slots[index] = {
        label: t('freight.salvage'), active: job.kind === 'salvage',
        title: t('freight.tips.salvage', { radius: SALVAGE_RADIUS }),
        run: () => freight({ kind: 'salvage', units }),
      }
    }
    if (state.flights?.length) {
      const slot = [5, 6, 7, 4, 8, 10].find(i => !slots[i])
      if (slot !== undefined) slots[slot] = {
        label: t('hud.flight.recall'),
        title: t('hud.flight.recallTip'),
        disabled: !state.recall.length,
        run: () => send({ type: 'recall', units: state.recall }),
      }
    }
  }
}

function landingSlot(landing: HudState['landing'], { send }: Actions): Slot | null {
  if (!landing) return null
  const landed = landing.flying.length > 0
  const units = landed ? landing.flying : landing.grounded
  return {
    label: t(landed ? 'landing.land' : 'landing.takeoff'),
    disabled: !units.length,
    title: t(landed ? 'landing.landTip' : 'landing.takeoffTip'),
    run: () => send({ type: 'land', units, landed }),
  }
}

function flightCommands(slots: Slots, state: HudState, page: Page, actions: Actions) {
  const { plane, embark } = state.freight
  const { freight, open, send } = actions
  const landing = landingSlot(state.landing, actions)
  const board = embark && { label: t('freight.embark'), title: t('freight.tips.embark'), run: () => freight({ kind: 'embark', units: embark }) }
  if (page === 'root') {
    if (plane || board) {
      // Строитель и MCV вместе оставляют всего одну ячейку. Тогда посадка доступна внутри раздела перевозки.
      const index = [6, 7, 5, 8, 10, 11, 9].find(i => !slots[i])
      if (index === undefined) return
      if (plane?.flight) slots[index] = { label: t('freight.stop'), active: true, run: () => send({ type: 'stopAirlift', plane: plane.plane }) }
      else if (board && (!landing || slots.filter(slot => !slot).length > 1)) slots[index] = board
      else slots[index] = { label: t('freight.flight'), run: () => open('flight') }
    }
    if (landing) {
      const index = [8, 11, 7, 6, 5, 10].find(i => !slots[i])
      if (index !== undefined) slots[index] = landing
    }
    return
  }
  slots[8] = landing
  slots[0] = board
  if (plane && !plane.flight) {
    const { units, cargo } = plane
    slots[0] = {
      label: t('freight.flyTo'), title: units.length ? t('freight.tips.flyTo') : t('freight.select'), disabled: !units.length && !plane.trips,
      run: () => freight({ kind: 'flyTo', plane: plane.plane, units }),
    }
    slots[1] = {
      label: t('freight.shuttle'), title: t('freight.tips.shuttle'),
      run: () => freight({ kind: 'shuttle', plane: plane.plane, units }),
    }
    slots[2] = {
      label: t('freight.airSource') + ' ×' + cargo, disabled: !cargo, title: t('freight.tips.airSource'),
      run: () => freight({ kind: 'airSource', plane: plane.plane }),
    }
  }
  slots[BACK] = { label: t('common.back'), run: () => open('root') }
}
