import type { Sim, SimHooks } from '@kharos/sim'
import type { HostOptions } from '@kharos/session/host'
import { searchedTiles, type ContactPass, type MovementWork } from '@kharos/sim/units'

type Phases = Map<string, number[]>
const PEAKS = 5

export interface HostWork {
  hostMs: number
  simMs: number
  rounds: number
  visible: number
  immediate: number
  queued: number
  requiredBytes: number
  prepareMs: number
  beforeQueueMs: number
  firstRoundMs: number
  queueMs: number
  encodeMs: number
  sendMs: number
}

type TimedPass = ContactPass & { ms: number }

interface MovementDetail {
  movement: Record<string, number>
  movementWork?: MovementWork
}

interface MovementTick extends MovementDetail {
  tick: number
  moveMs: number
}

interface HaulTick {
  tick: number
  tiles: number
  pathsMs: number
  haulMs: number
}

type Peak<T> = T & {
  hostMs: number
  steps?: number
}

function recordPeak<T>(peaks: T[], row: T, value: (row: T) => number) {
  const score = value(row)
  if (score <= 0 || (peaks.length === PEAKS && score <= value(peaks[PEAKS - 1]))) return
  peaks.push(row)
  peaks.sort((a, b) => value(b) - value(a))
  if (peaks.length > PEAKS) peaks.pop()
}

interface TickDetail extends MovementDetail {
  tick: number
  steps?: number
  hostMs: number
  simMs: number
  systems: [string, number][]
  combat: Record<string, number>
  pipes: Record<string, number>
  haul: Record<string, number>
  traces: { tracks: number; expiry?: number }
}

/** Системы тика и стоимость хоста поверх симуляции. Подключается только в замере. */
export function tickProfile() {
  const systems = new Map<string, number[]>()
  const movement = new Map<string, number[]>()
  let moveStep: MovementDetail = { movement: {} }
  let passes: TimedPass[] = []
  const contactPasses: { tick: number; passes: TimedPass[] }[] = []
  const movementTicks: MovementTick[] = []
  const peakMovementOverlaps: Peak<MovementTick>[] = []
  const slowMovementTicks: Peak<MovementTick>[] = []
  const combat = new Map<string, number[]>()
  const pipes = new Map<string, number[]>()
  const haul = new Map<string, number[]>()
  const tracks: number[] = []
  const expiry: number[] = []
  let expiryMs: number | undefined
  const replication = new Map<string, number[]>()
  const queueOverrun: number[] = []
  let firstRoundOverruns = 0
  let queueSample: Parameters<NonNullable<HostOptions['replicationPhase']>>[1]
  const preparation: (HostWork & { tick: number; steps: number })[] = []
  let hasFrame = false
  let visible = 0
  let immediate = 0
  let queued = 0
  let requiredBytes = 0
  const searches = new Map<string, number>()
  const haulTicks: HaulTick[] = []
  const peakHaulSearches: Peak<HaulTick>[] = []
  const slowHaulTicks: Peak<HaulTick>[] = []
  const commandTicks: { tick: number; commandsMs: number }[] = []
  const groupMoves: { tick: number; orders: number; commandsMs: number; hostMs: number; steps?: number }[] = []
  let phaseStart = 0
  const simulation: number[] = []
  const overhead: number[] = []
  const total: number[] = []
  const slow: TickDetail[] = []
  let firstTick: TickDetail | undefined
  let simMs = 0
  let step = 0
  let ticks = 0

  // В одном тике этапы подготовки и отправки повторяются для каждого подключения.
  const replicationFrame: NonNullable<HostOptions['onReplicationFrame']> = frame => {
    hasFrame = true
    visible += frame.visible
    immediate += frame.immediate
    queued += frame.queued
    requiredBytes += frame.requiredBytes
  }

  let mark = 0
  const replicationPhase: HostOptions['replicationPhase'] = (name, queue) => {
    const now = performance.now()
    if (queue) queueSample = queue
    if (queue && Number.isFinite(queue.deadline)) {
      queueOverrun.push(Math.max(0, now - queue.deadline))
      if (queue.rounds === 1 && now > queue.deadline) firstRoundOverruns++
    }
    if (name !== 'start') {
      let samples = replication.get(name)
      if (!samples) replication.set(name, samples = [])
      samples[step] = (samples[step] ?? 0) + (now - mark)
    }
    mark = now
  }

  function measure(phases: Phases) {
    return (phase: string) => {
      const now = performance.now()
      let samples = phases.get(phase)
      if (!samples) phases.set(phase, samples = Array(step).fill(0))
      // Суммируем работу всех владельцев труб и повторные поиски подъезда за один тик.
      const elapsed = now - phaseStart
      samples[step] = (samples[step] ?? 0) + elapsed
      phaseStart = now
      return elapsed
    }
  }
  const measureMovement = measure(movement)
  const hooks: SimHooks = {
    movementPhase(phase, work, pass) {
      const elapsed = measureMovement(phase)
      moveStep.movement[phase] = (moveStep.movement[phase] ?? 0) + elapsed
      if (pass) passes.push({ ...pass, ms: elapsed })
      if (work) moveStep.movementWork = work
    },
    combatPhase: measure(combat),
    pipePhase: measure(pipes),
    haulPhase: measure(haul),
    tracePhase(phase) {
      const now = performance.now()
      if (phase === 'tracks') tracks[step] = (tracks[step] ?? 0) + (now - phaseStart)
      else {
        expiryMs = now - phaseStart
        expiry.push(expiryMs)
      }
      phaseStart = now
    },
    systems: list => list.map(([name, update]) => {
      const samples: number[] = []
      systems.set(name, samples)
      return [name, (world, time) => {
        const before = searchedTiles()
        const previousPaths = name === 'haul' ? haul.get('paths')?.[step] ?? 0 : 0
        const start = performance.now()
        if (name === 'moveUnits' || name === 'fight' || name === 'pipeFlow' || name === 'haul' || name === 'traces') phaseStart = start
        update(world, time)
        const elapsed = performance.now() - start
        samples[step] = (samples[step] ?? 0) + elapsed
        if (name === 'commands') commandTicks.push({ tick: time.tick + 1, commandsMs: elapsed })
        if (name === 'moveUnits') {
          const tick = time.tick + 1
          movementTicks.push({ ...moveStep, tick, moveMs: elapsed })
          if (passes.length) {
            contactPasses.push({ tick, passes })
            passes = []
          }
          moveStep = { movement: {} }
        }
        // После разрыва последней сети остаются только разгрузка и проверка состава сетей.
        if (name === 'pipeFlow') for (const phase of pipes.values()) phase[step] ??= 0
        const tiles = searchedTiles() - before
        if (name === 'haul') {
          // Этапы копятся за вызов хоста. Для сравнения поисков нужна работа одного шага.
          const pathsMs = (haul.get('paths')?.[step] ?? 0) - previousPaths
          haulTicks.push({ tick: time.tick + 1, tiles, pathsMs, haulMs: elapsed })
        }
        if (tiles) searches.set(name, (searches.get(name) ?? 0) + tiles)
      }]
    }),
  }
  function attach(sim: Sim) {
    const advance = sim.advance.bind(sim)
    sim.advance = seconds => {
      const start = performance.now()
      const ticks = advance(seconds)
      simMs = performance.now() - start
      return ticks
    }
  }
  const current = (phases: Phases) => Object.fromEntries([...phases].map(([name, samples]) => [name, samples[step]]))
  function sample(ms: number, tick: number, moveOrders = 0, advanced = 1, orderTick = tick) {
    const work: HostWork = {
      hostMs: ms, simMs, visible, immediate, queued, requiredBytes,
      rounds: queueSample?.rounds ?? 0,
      beforeQueueMs: queueSample?.beforeQueueMs ?? 0,
      firstRoundMs: queueSample?.firstRoundMs ?? 0,
      prepareMs: replication.get('prepare')?.[step] ?? 0,
      queueMs: replication.get('queue')?.[step] ?? 0,
      encodeMs: replication.get('encode')?.[step] ?? 0,
      sendMs: replication.get('send')?.[step] ?? 0,
    }
    queueSample = undefined
    // После нескольких шагов симуляции у всех подключений всё равно один общий проход рассылки.
    if (advanced && hasFrame) preparation.push({ tick, steps: advanced, ...work })
    const call = { advanced, ...work }
    hasFrame = false
    visible = immediate = queued = requiredBytes = 0
    if (!advanced) {
      // Хост проверяет изменения карты и без шага симуляции. Этот вызов учитывает только таймер.
      replication.get('map')?.splice(step)
      return call
    }
    ticks += advanced
    total.push(ms)
    simulation.push(simMs)
    overhead.push(ms - simMs)
    const steps = advanced > 1 ? advanced : undefined
    // При догоняющем вызове берём время команд только того шага, на котором вышла волна.
    if (moveOrders) {
      const issued = commandTicks.find(row => row.tick === orderTick)
      if (issued) groupMoves.push({ ...issued, orders: moveOrders, hostMs: ms, steps })
    }
    commandTicks.length = 0
    // Сравниваем одинаковую работу, даже если после ускорения тик уже не входит в slowTicks.
    let movementWork: MovementWork | undefined
    for (const move of movementTicks) {
      const row = { ...move, hostMs: ms, steps }
      recordPeak(peakMovementOverlaps, row, r => r.movementWork?.overlaps ?? 0)
      recordPeak(slowMovementTicks, row, r => r.moveMs)
      const work = move.movementWork
      if (work) movementWork = movementWork ? {
        movers: movementWork.movers + work.movers,
        overlaps: movementWork.overlaps + work.overlaps,
        replans: movementWork.replans + work.replans,
      } : work
    }
    movementTicks.length = 0
    for (const haulTick of haulTicks) {
      const row = { ...haulTick, hostMs: ms, steps }
      recordPeak(peakHaulSearches, row, r => r.tiles)
      recordPeak(slowHaulTicks, row, r => r.haulMs)
    }
    haulTicks.length = 0
    if (!step || ms > 10) {
      const phases = [...systems].map(([name, samples]): [string, number] => [name, samples[step]])
      phases.sort((a, b) => b[1] - a[1])
      const traces = { tracks: tracks[step], expiry: expiryMs }
      const detail = {
        tick, steps, hostMs: ms, simMs, movement: current(movement), movementWork,
        combat: current(combat), pipes: current(pipes), haul: current(haul), traces,
      }
      if (!step) firstTick = { ...detail, systems: phases }
      if (ms > 10) slow.push({ ...detail, systems: phases.slice(0, 5) })
    }
    expiryMs = undefined
    step++
    return call
  }
  const breakdown = (phases: Phases) => Object.fromEntries([...phases].map(([name, samples]) => [name, describe(samples)]))
  const summary = () => ({
    ticks,
    firstTick,
    total: describe(total),
    simulation: describe(simulation),
    otherHostWork: describe(overhead),
    replication: breakdown(replication),
    preparation: preparation.length ? preparation : undefined,
    queueBudget: queueOverrun.length ? {
      ticks: queueOverrun.length,
      overruns: queueOverrun.filter(ms => ms > 0).length,
      firstRoundOverruns,
      overrunMs: describe(queueOverrun),
    } : undefined,
    movement: breakdown(movement),
    contactPasses: contactPasses.length ? contactPasses : undefined,
    combat: breakdown(combat),
    pipes: breakdown(pipes),
    haul: breakdown(haul),
    traces: { tracks: describe(tracks), expiry: { checks: expiry.length, ...describe(expiry) } },
    peakMovementOverlaps,
    slowMovementTicks,
    peakHaulSearches,
    slowHaulTicks,
    groupMoves,
    searchedTiles: Object.fromEntries(searches),
    systems: [...systems].map(([name, samples]) => ({ name, ...describe(samples) })).sort((a, b) => b.totalMs - a.totalMs),
    slowTicks: slow.sort((a, b) => b.hostMs - a.hostMs).slice(0, 20),
  })
  return { hooks, attach, sample, summary, replicationPhase, replicationFrame }
}

export function distribution(samples: number[]) {
  const data = [...samples].sort((a, b) => a - b)
  const at = (q: number) => +(data[Math.floor((data.length - 1) * q)] ?? 0).toFixed(3)
  return { total: data.reduce((sum, value) => sum + value, 0), p50: at(0.5), p95: at(0.95), p99: at(0.99), max: at(1) }
}

export function describe(samples: number[]) {
  const { total, ...percentiles } = distribution(samples)
  return { totalMs: Math.round(total), ...percentiles }
}
