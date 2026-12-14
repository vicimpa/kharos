import { clockOf } from '../../game/hud/format'
import { rich, t } from '@kharos/i18n'
import { type Good, RELIEF_BELOW, RELIEF_INCOME, WARES, resourceOf } from '@kharos/sim/economy'
import type { HudState, Stack, TruckJob } from '../../game/hud/read'
import { unitCanvas } from './portraits'
import type { FerryDraft, dealOf } from '../commands/pages'
import type { Run, Ui } from '../frame'
import { COLORS, bar, gridText, resRun } from '../widgets'

const QUEUED = 24
const percent = (value: number) => `${Math.round(value * 100)}%`

/** Что набирается в панели: сделка космопорта и подарок союзнику (их держит view.ts). */
export interface BarDraft {
  deal: ReturnType<typeof dealOf>
  ferry: FerryDraft | null
  setAmount(amount: number): void
  confirm(): void
}

/** Что уже набрано в подарок союзнику: груз по видам и деньги. */
function listOfDraft(ferry: FerryDraft) {
  const parts = (Object.entries(ferry.goods) as [Good, number][]).map(([resource, amount]) => `${t(`goods.${resource}`)} ×${Math.floor(amount)}`)
  if (ferry.credits > 0) parts.push(`${ferry.credits} ${t('hud.cr')}`)
  return parts.join(', ')
}

/** Чем заняты выбранные грузовики — словами, с названиями зданий, см. TruckJob. */
function jobText(job: TruckJob) {
  const names = job.targets.map(target => 'unit' in target ? t(`units.${target.unit}`) : t(`buildings.${target.building}`))
  const good = job.resource ? t(`goods.${job.resource}`) : ''
  switch (job.kind) {
    case 'carry':
      return names.length > 1 ? t('hud.job.carry', { name: good, from: names[0], to: names[1], left: job.left }) : t('hud.job.unload', { name: good, to: names[0] ?? '', left: job.left })
    case 'route': return t('hud.job.route', { stops: names.join(' → ') })
    case 'serve': return t('hud.job.serve', { list: names.join(', ') })
    case 'supply': return t('hud.job.supply', { name: names[0] ?? '' })
    default: return t(`hud.job.${job.kind}`)
  }
}

function siteProgress(site: NonNullable<HudState['site']>) {
  if (site.demolish) return site.progress < 1 ? t('hud.demolishing', { percent: percent(site.progress) }) : t('hud.waitsToDemolish')
  if (!site.started) return t(site.blocked ? 'hud.blocked' : 'hud.waitsBuilder')
  return t(site.broke ? 'hud.buildingBroke' : 'hud.building', { percent: percent(site.progress) })
}

function detailRows(ui: Ui, width: number) {
  let icon = 0
  const good = (resource: Good, amount?: number, of?: number) => resRun(resource, `info:${icon++}`, amount, of)

  const hint = (runs: Run[] | string, color: string = COLORS.soft) => ui.flow(typeof runs === 'string' ? [runs] : runs, { width, color })
  const progressBar = (value: number, label: string) => bar(ui, value, label, width)
  return { ui, good, hint, progressBar }
}

type Rows = ReturnType<typeof detailRows>

function readiness(state: HudState, { hint }: Rows) {
  if (state.power) hint(gridText(state.power), state.power.demand > state.power.produced || state.power.overload ? COLORS.bad : COLORS.power)
  if (state.coreless) hint(t('hud.coreless'), COLORS.warn)
  if (state.relief) hint(t('hud.relief', { below: RELIEF_BELOW, income: RELIEF_INCOME }))
  if (state.unreachable) hint(t('hud.unreachable'), COLORS.warn)
  if (state.trapped > 0) hint(t('hud.trapped', { count: state.trapped }), COLORS.warn)
  if (state.starved) hint(t('hud.starved'), COLORS.bad)
  if (state.switchable && !state.switchable.on) hint(t('hud.switchedOff'), COLORS.warn)
  if (state.health !== null) hint(t('hud.health', { percent: percent(state.health), repair: state.repair }))
  if (state.shield) hint(state.shield.down > 0 ? t('hud.shieldDown', { seconds: state.shield.down }) : t('hud.shield', { charge: state.shield.charge, capacity: state.shield.capacity }))
  if (state.battery) {
    const { flow, charge, capacity } = state.battery
    hint(t(flow > 0 ? 'hud.batteryGiving' : flow < 0 ? 'hud.batteryCharging' : 'hud.battery', { charge, capacity, flow: Math.abs(flow) }))
  }
}

function armyCondition(state: HudState, { hint, good }: Rows) {
  if (!state.army) return
  const { health, ammo, empty, armed } = state.army
  if (health < 1) hint(t('hud.armyHealth', { percent: percent(health) }))
  if (ammo !== null && ammo < 1) hint(t('hud.armyAmmo', { percent: percent(ammo) }))
  if (empty > 0) hint(t('hud.armyEmpty', { count: empty }), COLORS.warn)
  for (const flight of state.flights) {
    const { phase, seconds, capacity } = flight
    hint([...good(flight.good), ` ${t(`goods.${flight.good}`)} · ${clockOf(seconds)} · ${percent(seconds / capacity)}`,
      phase === 'flying' ? '' : ` · ${t(`hud.flight.${phase}`)}`], phase === 'waiting' || !seconds ? COLORS.warn : COLORS.soft)
  }
  const { landing } = state
  if (landing && (landing.grounded.length || landing.rising)) {
    const phases = ['approach', 'descending', 'landed', 'rising'] as const
    const labels = phases.filter(phase => landing[phase]).map(phase => {
      const label = t(`landing.${phase}`)
      return landing[phase] > 1 ? `${label} ×${landing[phase]}` : label
    })
    hint(labels.join(' · '))
  } else if (armed > 0 && !state.construction) hint(t('hud.armed'))
}

function storage(state: HudState, { good, hint }: Rows) {
  const { stored, request, refinery } = state
  if (stored?.slots) {
    hint([`${t('hud.stock')}: `, ...stored.slots.flatMap(({ resource, amount, of }) => good(resource, amount, of))])
  } else if (stored) {
    hint([
      `${stored.buffer ? t('hud.orderMaterials') : stored.store ? t('hud.storage') : t('hud.stock')}: `,
      ...stored.items.flatMap(({ resource, amount }) => good(resource, amount)),
      stored.items.length === 0 ? t('common.empty') : '',
      !stored.buffer ? t('hud.holds', { capacity: stored.capacity }) : '',
      state.reserve && state.reserve.amount > 0 ? t('hud.reserve', { amount: state.reserve.amount }) : '',
    ])
  }
  if (request) {
    const wanted = WARES.filter(ware => request.wanted[ware]).flatMap(ware => good(ware, request.have[ware] ?? 0, request.wanted[ware]))
    const station = state.freight?.station
    if (wanted.length || (!station?.line && !station?.mines.length)) {
      hint([`${t('hud.request')}: `, ...wanted, wanted.length ? '' : t('hud.requestNone')])
    }
    if (request.incoming.length) hint([`${t('hud.requestIncoming')}: `, ...request.incoming.flatMap(({ resource, amount }) => good(resource, amount))])
  }
  if (refinery) {
    const product = resourceOf(refinery.ore)
    hint(rich<Run[]>('hud.refines', {
      ore: good(refinery.ore), oreName: t(`goods.${refinery.ore}`),
      product: good(product), productName: t(`goods.${product}`), intake: refinery.intake,
    }).flat())
  }
}

function freightStatus(state: HudState, { hint }: Rows) {
  if (!state.freight) return
  const { station, collection, assignment, plane } = state.freight
  const line = station?.line
  const status = line?.status ?? collection?.status ?? assignment?.status
  if (assignment) {
    const resource = assignment.resource ? t(`goods.${assignment.resource}`) : t('freight.allOre')
    hint(`${resource} · ${assignment.source} → ${assignment.address ?? '—'}`)
  }
  if (collection?.count) hint(`${t('freight.gather')} ×${collection.count}${collection.address ? ' → ' + collection.address : ''}`)
  if (station?.mines.length) hint(`${t('buildings.mine')} ×${station.mines.length} → ${t('freight.gather')}`)
  if (line) {
    const resource = line.resource ? t(`goods.${line.resource}`) : t('freight.allOre')
    hint(`${resource} → ${line.address ?? '—'} · ${line.trucks.length ? t('freight.assignLine') + ' ×' + line.trucks.length : t('grid.truckAuto')}`)
    hint(t('freight.levels', { keep: line.keep, target: line.target }))
  }
  if (status) hint(t(`freight.status.${status}`), status === 'lost' || status === 'blocked' || status === 'full' ? COLORS.warn : COLORS.soft)
  if (plane) {
    const flight = plane.flight
    if (flight) {
      hint(`${t(flight.repeat ? 'freight.shuttle' : 'freight.flight')} → ${flight.destination}`)
      hint(t('freight.manifest', { aboard: flight.aboard, waiting: flight.waiting }))
      const phase = flight.phase === 'return' && !flight.waiting ? 'collect' : flight.phase
      hint(t(`freight.phase.${phase}`), phase === 'blocked' ? COLORS.warn : COLORS.soft)
    } else {
      hint(t('freight.plan', { units: plane.units.length, trips: plane.trips, cargo: plane.cargo }))
    }
  }
}

function ammunition({ ammo, supplies, rods, tender }: HudState, { good, hint }: Rows) {
  function stock(label: string, resource: Good, have: number, capacity: number, tip: string, warn: boolean) {
    hint([`${label}: `, ...good(resource, have, capacity), tip], warn ? COLORS.warn : COLORS.soft)
  }
  if (ammo) {
    const empty = ammo.have <= 0
    stock(t('hud.ammo'), 'ammo', ammo.have, ammo.capacity, t(empty ? 'hud.ammoEmpty' : 'hud.ammoTip'), empty)
  }
  if (supplies) for (const { resource, have, capacity } of supplies.bays) {
    const empty = have <= 0
    const tip = empty ? t('hud.suppliesEmpty') : t('hud.suppliesTip', { radius: supplies.radius })
    stock(t(`goods.${resource}`), resource, have, capacity, tip, empty)
  }
  if (tender) {
    const { parked, units, radius } = tender
    hint(t('hud.flight.parked', { parked, total: units.length, radius }), parked ? COLORS.soft : COLORS.warn)
    for (const { resource, have, capacity, automatic } of tender.bays) {
      const empty = have < 1e-8
      const status = !automatic ? t('hud.flight.manual') : empty ? t('hud.flight.delivery') : ''
      stock(t(`goods.${resource}`), resource, Math.floor(have * 10) / 10, capacity, status, empty && automatic > 0)
    }
  }
  if (rods) {
    stock(t('hud.rods'), 'rods', rods.have, rods.capacity, t(rods.burning ? 'hud.rodsTip' : 'hud.rodsEmpty'), rods.have <= 0 && !rods.burning)
  }
}

function assemblyPhase(assembly: NonNullable<HudState['assembly']>) {
  if (!assembly.on) return assembly.progress > 0 ? 'offFinishing' : 'off'
  if (assembly.progress > 0) return 'working'
  return assembly.full ? 'full' : 'waiting'
}

function factory(state: HudState, { good, hint, progressBar }: Rows) {
  const { assembly } = state
  if (assembly) {
    hint(rich<Run[]>('hud.recipe', { inputs: assembly.inputs.flatMap(({ resource, amount }) => good(resource, amount)), output: good(assembly.recipe, assembly.yield), seconds: assembly.seconds }).flat())
    const phase = assemblyPhase(assembly)
    progressBar(assembly.progress, t('hud.assembly', { name: t(`goods.${assembly.recipe}`), have: assembly.have, state: t(`hud.assemblyStates.${phase}`) }))
    if (!assembly.on) hint(t('hud.plantOff'), COLORS.warn)
  }
  if (state.materials) hint([`${t('hud.materials')}: `, ...state.materials.items.flatMap(({ resource, have, need }) => good(resource, have, need)), state.materials.waiting ? t('hud.materialsWaiting') : ''], state.materials.waiting ? COLORS.warn : COLORS.soft)
}

function cargo(state: HudState, { good, hint }: Rows) {
  const cargoLine = ({ items, capacity }: { items: Stack[]; capacity: number }, ...activity: string[]) => {
    const goods = items.length ? items.flatMap(({ resource, amount }) => good(resource, amount)) : [t('common.empty')]
    hint([...rich<Run[]>('hud.cargo', { items: goods, capacity }).flat(), ...activity])
  }
  if (state.cargo) {
    const plane = state.freight?.plane
    const job = state.haul?.job
    const describe = job && !state.haul?.paused && !plane?.flight && (!(plane || state.freight?.assignment) || job.kind !== 'auto')
    if (!plane?.flight || state.cargo.items.length) cargoLine(state.cargo, describe ? ` ${jobText(job)}` : '')
  }
  if (state.carry) {
    const { going, toSite, toStore } = state.carry
    const activity = going > 0 ? 'hud.fetchGoing' : toSite > 0 ? 'hud.fetchToSite' : toStore > 0 ? 'hud.fetchToStore' : 'hud.fetchHolds'
    cargoLine(state.carry, ' ', t(activity))
  }
}

type Trade = NonNullable<HudState['trade']>

function tradeLabel({ resource, wanted, delivered, price, buy, flight }: NonNullable<Trade['order']>) {
  const name = t(`goods.${resource}`)
  if (buy) return t('hud.buying', { name, wanted, paid: wanted * price })
  if (flight !== null) return t('hud.shipping', { name, wanted, total: wanted * price })
  return t('hud.hauling', { name, delivered, wanted })
}

function dealInput(deal: NonNullable<BarDraft['deal']>, draft: BarDraft, { ui, good, hint }: Rows) {
  ui.box({ direction: 'row', align: 'center', gap: 6 }, () => {
    ui.flow([`${t(`grid.${deal.page}`)}: `, ...good(deal.resource, deal.amount)], { width: 200, color: COLORS.soft })
    const field = ui.input('deal', String(deal.amount), { width: 72, digits: true, maxLength: 6 })
    const amount = Math.max(0, Math.min(deal.max, Math.floor(Number(field.value)) || 0))
    if (amount !== deal.amount) draft.setAmount(amount)
    if (field.keys.includes('Enter')) draft.confirm()
  })
  if (deal.page === 'autoSale') return hint(t('grid.autoSaleTip'))
  const total = deal.amount * deal.price
  hint(deal.page === 'buy' ? t('hud.dealBuy', { total, room: deal.room - deal.amount }) : t('hud.dealSell', { total, left: deal.max - deal.amount }))
}

function spaceport({ trade, players }: HudState, draft: BarDraft, rows: Rows) {
  const { hint, progressBar } = rows
  if (draft.deal?.page === 'autoSale') return dealInput(draft.deal, draft, rows)
  if (trade?.autoSale?.rule) {
    const { resource, keep } = trade.autoSale.rule
    const paused = trade.autoSale.lack || trade.off
    hint(t(paused ? 'hud.autoSalePaused' : 'hud.autoSale', { name: t(`goods.${resource}`), amount: keep }), paused ? COLORS.warn : COLORS.soft)
    if (trade.autoSale.lack) hint(t(`grid.${trade.autoSale.lack}`), COLORS.warn)
  }
  if (trade?.order) {
    const { order } = trade
    progressBar(order.flight ?? order.delivered / order.wanted, tradeLabel(order))
  } else if (trade?.transfer) {
    const { to, flight } = trade.transfer
    const name = players.find(one => one.player === to)?.name ?? ''
    progressBar(flight, t('hud.ferrying', { name, percent: percent(flight) }))
  } else if (trade && draft.deal) {
    dealInput(draft.deal, draft, rows)
  } else if (trade && !trade.autoSale?.rule) {
    hint(t(trade.offers.length ? 'hud.sellHint' : 'hud.nothingToSell') + t('hud.buyHint'))
  }
  if (draft.ferry) hint(t('hud.ferryDraft', { name: draft.ferry.name, list: listOfDraft(draft.ferry) || t('common.empty') }))
}

function infrastructure(state: HudState, { good, hint, progressBar }: Rows) {
  if (state.exchange) {
    hint(t('hud.exchangePorts', state.exchange), state.exchange.ports ? COLORS.soft : COLORS.warn)
    hint(t('buildingInfo.exchange'))
  }
  const { deposit } = state
  if (deposit) {
    hint(rich<Run[]>('hud.depositLeft', { icon: good(deposit.kind), name: t(`goods.${deposit.kind}`), left: deposit.left > 0 ? t('hud.left', { amount: deposit.left }) : t('hud.depositDepleted') }).flat())
  }
  if (state.level) {
    const { level } = state
    hint(level.level > 1 ? t('hud.level', { level: level.level, max: level.max, gain: t(`levelGains.${level.gain}`), factor: level.factor }) : t('hud.levelBase', { level: level.level, max: level.max }))
    if (level.raising) progressBar(level.raising.progress, level.raising.progress > 0 ? t('hud.upgrading', { percent: percent(level.raising.progress) }) : t('hud.waitsToUpgrade'))
  }
}

function missileSystems({ silo, interceptor }: HudState, { hint, progressBar }: Rows) {
  if (silo) {
    switch (silo.stage) {
      case 'assembling': progressBar(silo.progress, t('hud.warheadAssembling', { percent: percent(silo.progress) })); break
      case 'launching': hint(t('hud.launching', { seconds: silo.launch }), COLORS.warn); break
      case 'ready': hint(t('hud.warheadReady')); break
      default: hint(t('hud.warheadEmpty'))
    }
  }
  if (!interceptor) return
  const { missiles: count, capacity, assembling, progress, lack, radius, cost, materials } = interceptor
  if (assembling) {
    progressBar(progress, t('hud.interceptorAssembling', { count, capacity, percent: percent(progress) }))
    return
  }
  switch (lack) {
    case 'off': return hint(t('hud.interceptorOff', { count, capacity }))
    case 'credits': return hint(t('hud.interceptorNoCredits', { count, capacity, cost }))
    case 'materials': return hint(t('hud.interceptorNoMaterials', {
      count, capacity, materials: materials.map(({ resource, amount }) => `${amount} ${t(`goods.${resource}`)}`).join(', '),
    }))
    default: return hint(t('hud.interceptorReady', { count, capacity, radius }))
  }
}

function laboratory({ research }: HudState, { hint, progressBar }: Rows) {
  if (!research) return
  const { topic, progress, lack, speed } = research
  if (!topic) return hint(t('hud.researchIdle'))
  progressBar(progress, t('hud.researching', { name: t(`research.${topic}`), percent: percent(progress) }))
  switch (lack) {
    case 'off': return
    case 'power': return hint(t('hud.labNoPower'), COLORS.warn)
    case 'credits': return hint(t('hud.labNoCredits'), COLORS.warn)
    case 'idle': return hint(t('hud.labSpeed', { speed }), COLORS.warn)
    case null: return hint(t('hud.labSpeed', { speed }))
    default: return hint(t('hud.labLacks', { name: t(`goods.${lack}`) }), COLORS.warn)
  }
}

function workOrders(state: HudState, touch: boolean, { ui, hint, progressBar }: Rows) {
  const { site, conversion, production, construction } = state
  if (site) progressBar(site.progress, siteProgress(site))
  if (conversion && conversion.progress !== null) progressBar(conversion.progress, conversion.blocked ? t('hud.blocked') : conversion.kind === 'deploy' ? t('hud.deploying') : t('hud.packing'))
  if (production && production.queue.length > 0) {
    progressBar(production.progress, t(`units.${production.queue[0]}`))
    ui.box({ direction: 'row', gap: 4 }, () => {
      production.queue.forEach((unit, i) => {
        const queued = `queue:${i}`
        ui.box({ id: queued, width: 32, height: 32, skin: 'well', padding: 4 }, () => ui.image(unitCanvas(unit, QUEUED), QUEUED, QUEUED))
        ui.tip(queued, t(`units.${unit}`))
      })
    })
    if (!production.building) hint(t('hud.packedQueue'))
  }
  if (production?.army) hint(t('hud.army', production.army))
  if (production?.building) {
    const key = production.rally ? (touch ? 'hud.rallyTouchSet' : 'hud.rallySet') : (touch ? 'hud.rallyTouchTip' : 'hud.rallyTip')
    hint(t(key))
  }
  if (construction && !construction.placing && !construction.paving) hint(t('hud.builderTip'))
  if (conversion?.kind === 'deploy' && conversion.progress === null && !conversion.choosing) hint(conversion.traveling ? t('hud.deployTravel') : t('hud.mcvTip'))
}

/** Порядок строк задаёт и порядок подсказок значков груза в панели. */
export function selectionStatuses(ui: Ui, state: HudState, width: number, draft: BarDraft, touch: boolean) {
  const rows = detailRows(ui, width)
  readiness(state, rows)
  armyCondition(state, rows)
  storage(state, rows)
  freightStatus(state, rows)
  ammunition(state, rows)
  factory(state, rows)
  cargo(state, rows)
  spaceport(state, draft, rows)
  infrastructure(state, rows)
  missileSystems(state, rows)
  laboratory(state, rows)
  workOrders(state, touch, rows)
}
