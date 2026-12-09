import { expect, spyOn, test } from 'bun:test'
import { DEFAULT_CONFIG } from '@kharos/engine/terrain'
import { createSim } from '@kharos/sim'
import { placeBuilding } from '@kharos/sim/base'
import { Path, Position } from '@kharos/sim/components'
import { findPath, spawnUnit } from '@kharos/sim/units'
import { tickProfile } from './tickProfile'

test('этапы боя измеряются внутри своей системы и остаются в разбивке первого и долгого тиков', () => {
  const profile = tickProfile()
  const sim = createSim({ generator: { ...DEFAULT_CONFIG, blank: true }, size: 64 }, profile.hooks)
  try {
    for (const ms of [3, 54]) {
      sim.advance(sim.time.step)
      profile.sample(ms, sim.time.tick)
    }
    const { combat, firstTick, slowTicks, movement } = profile.summary()
    const phases = ['targets', 'shots', 'gunners', 'destruction']
    expect(Object.keys(combat)).toEqual(phases)
    expect(Object.keys(movement)).toEqual(['grid', 'steer', 'contacts', 'arrivals', 'routes'])
    expect(slowTicks).toHaveLength(1)
    for (const tick of [firstTick!, slowTicks[0]]) {
      expect(Object.keys(tick.combat)).toEqual(phases)
      for (const ms of Object.values(tick.combat)) expect(ms).toBeGreaterThanOrEqual(0)
    }
    const elapsed = Object.values(firstTick!.combat).reduce((sum, ms) => sum + ms, 0)
    expect(elapsed).toBeLessThanOrEqual(firstTick!.systems.find(([name]) => name === 'fight')![1])
    for (const phase of phases) {
      const longest = Math.max(firstTick!.combat[phase], slowTicks[0].combat[phase])
      expect(combat[phase].max).toBe(Number(longest.toFixed(3)))
    }
  } finally { sim.destroy() }
})

test('профиль движения разделяет время, контакты и повторные заказы пути по тикам', () => {
  const profile = tickProfile()
  let ms = 0
  const sim = createSim({ generator: { ...DEFAULT_CONFIG, blank: true }, size: 64 }, {
    ...profile.hooks,
    systems: list => profile.hooks.systems!(list.filter(([name]) => name === 'moveUnits')),
    movementPhase(phase, work, pass) {
      ms += { grid: 1, steer: 2, contacts: 3, arrivals: 4, routes: 5 }[phase]
      profile.hooks.movementPhase!(phase, work, pass)
    },
  })
  const clock = spyOn(performance, 'now').mockImplementation(() => ms)
  try {
    const tick = (hostMs: number) => {
      sim.advance(sim.time.step)
      profile.sample(hostMs, sim.time.tick)
    }
    const mover = spawnUnit(sim, 'tank', 1, 0, 0)
    const other = spawnUnit(sim, 'tank', 1, 1, 0)
    sim.world.add(mover, Path({ points: [10.5, 0.5], goalX: 10, goalY: 0 }))
    tick(18)
    sim.world.destroy(other)
    // Последняя точка укороченного пути достигнута, до цели ещё далеко.
    const { x, y } = sim.world.get(mover, Position)!
    sim.world.get(mover, Path)!.points = [x, y]
    tick(55)
    sim.world.remove(mover, Path)
    tick(31)
    const { firstTick, slowTicks, movement, contactPasses } = profile.summary()
    expect(contactPasses).toMatchObject([
      { tick: 1, passes: [{ bodies: 1, overlaps: 1, ms: 3 }, { bodies: 2, ms: 3 }] },
      { tick: 2, passes: [{ bodies: 1, overlaps: 0, ms: 3 }] },
      { tick: 3, passes: [{ bodies: 0, overlaps: 0, ms: 3 }] },
    ])
    expect(contactPasses![0].passes.reduce((sum, pass) => sum + pass.overlaps, 0)).toBe(firstTick!.movementWork!.overlaps)
    expect(firstTick!.movement).toEqual({ grid: 1, steer: 2, contacts: 6, arrivals: 4, routes: 5 })
    expect(firstTick!.movementWork).toMatchObject({ movers: 1, replans: 0 })
    expect(firstTick!.movementWork!.overlaps).toBeGreaterThan(0)
    expect(slowTicks[0].movement).toEqual({ grid: 1, steer: 2, contacts: 3, arrivals: 4, routes: 5 })
    expect(movement.contacts.totalMs).toBe(12)
    expect(slowTicks[0].systems).toContainEqual(['moveUnits', 15])
    expect(slowTicks[0].movementWork).toEqual({ movers: 1, overlaps: 0, replans: 1 })
    expect(slowTicks[1].movementWork).toEqual({ movers: 0, overlaps: 0, replans: 0 })
    expect(movement.routes.totalMs).toBe(15)
  } finally {
    clock.mockRestore()
    sim.destroy()
  }
})

test('стенд разделяет пик пересечений и долгий ход внутри одного вызова хоста', () => {
  const profile = tickProfile()
  let ms = 0
  const sim = createSim({ generator: { ...DEFAULT_CONFIG, blank: true }, size: 64 }, {
    systems: () => profile.hooks.systems!([['moveUnits', (_, time) => {
      ms += time.tick + 1
      profile.hooks.movementPhase!('grid')
      ms += time.tick === 1 ? 7 : 2
      const overlaps = [8, 1, 0][time.tick]
      profile.hooks.movementPhase!('contacts', { movers: 3, overlaps, replans: 0 }, { bodies: 3, overlaps })
    }]]),
  })
  const clock = spyOn(performance, 'now').mockImplementation(() => ms)
  try {
    sim.advance(2 * sim.time.step)
    profile.sample(54, sim.time.tick, 0, 2)
    profile.sample(1, sim.time.tick, 0, 0)
    sim.advance(sim.time.step)
    profile.sample(8, sim.time.tick)
    const { peakMovementOverlaps, slowMovementTicks, firstTick, contactPasses } = profile.summary()
    expect(contactPasses).toEqual([
      { tick: 1, passes: [{ bodies: 3, overlaps: 8, ms: 2 }] },
      { tick: 2, passes: [{ bodies: 3, overlaps: 1, ms: 7 }] },
      { tick: 3, passes: [{ bodies: 3, overlaps: 0, ms: 2 }] },
    ])
    expect(peakMovementOverlaps).toEqual([
      { tick: 1, moveMs: 3, hostMs: 54, steps: 2, movement: { grid: 1, contacts: 2 }, movementWork: { movers: 3, overlaps: 8, replans: 0 } },
      { tick: 2, moveMs: 9, hostMs: 54, steps: 2, movement: { grid: 2, contacts: 7 }, movementWork: { movers: 3, overlaps: 1, replans: 0 } },
    ])
    expect(slowMovementTicks).toEqual([
      peakMovementOverlaps[1],
      { tick: 3, moveMs: 5, hostMs: 8, movement: { grid: 3, contacts: 2 }, movementWork: { movers: 3, overlaps: 0, replans: 0 } },
      peakMovementOverlaps[0],
    ])
    expect(firstTick!.movement).toEqual({ grid: 3, contacts: 9 })
    expect(firstTick!.movementWork).toEqual({ movers: 6, overlaps: 9, replans: 0 })
  } finally {
    clock.mockRestore()
    sim.destroy()
  }
})

test('перевозки суммируют три очереди подъезда отдельно на каждом тике', () => {
  const profile = tickProfile()
  let ms = 0
  const seen: string[] = []
  const sim = createSim({ generator: { ...DEFAULT_CONFIG, blank: true }, size: 64 }, {
    ...profile.hooks,
    haulPhase(phase) {
      seen.push(phase)
      ms++
      profile.hooks.haulPhase!(phase)
    },
  })
  const clock = spyOn(performance, 'now').mockImplementation(() => ms)
  try {
    for (const hostMs of [9, 54]) {
      seen.length = 0
      sim.advance(sim.time.step)
      profile.sample(hostMs, sim.time.tick)
      expect(seen).toEqual(['mines', 'trips', 'routes', 'paths', 'carry', 'paths', 'drops', 'dispatch', 'paths'])
    }
    const { firstTick, slowTicks, haul } = profile.summary()
    expect(firstTick!.haul).toEqual({ mines: 1, trips: 1, routes: 1, carry: 1, drops: 1, dispatch: 1, paths: 3 })
    expect(firstTick!.systems).toContainEqual(['haul', 9])
    expect(slowTicks[0].haul).toEqual(firstTick!.haul)
    expect(haul.paths).toMatchObject({ totalMs: 6, max: 3 })
  } finally {
    clock.mockRestore()
    sim.destroy()
  }
})

test('профиль труб суммирует работу по игрокам и учитывает тики до подключения и после разрыва', () => {
  const profile = tickProfile()
  let ms = 0
  const sim = createSim({ generator: { ...DEFAULT_CONFIG, blank: true }, size: 64 }, {
    ...profile.hooks,
    pipePhase(phase) {
      ms += { delivery: 1, index: 2, requests: 3, sources: 4, outlets: 5 }[phase]
      profile.hooks.pipePhase!(phase)
    },
  })
  const clock = spyOn(performance, 'now').mockImplementation(() => ms)
  try {
    const tick = (hostMs: number) => {
      sim.advance(sim.time.step)
      profile.sample(hostMs, sim.time.tick)
    }
    tick(6)
    const ends = [1, 2].map(player => {
      placeBuilding(sim.world, 'pipe', 0, player * 4, player)
      return placeBuilding(sim.world, 'pipe', 1, player * 4, player)
    })
    tick(43)
    for (const end of ends) sim.world.destroy(end)
    tick(21)
    const { firstTick, slowTicks, pipes } = profile.summary()
    expect(firstTick!.pipes).toEqual({ delivery: 1, index: 2 })
    expect(slowTicks[0].pipes).toEqual({ delivery: 1, index: 2, requests: 6, sources: 8, outlets: 10 })
    expect(slowTicks[0].systems).toContainEqual(['pipeFlow', 27])
    expect(slowTicks[1].pipes).toEqual({ delivery: 1, index: 2, requests: 0, sources: 0, outlets: 0 })
    expect(pipes.sources).toMatchObject({ p50: 0, totalMs: 8, max: 8 })
  } finally {
    clock.mockRestore()
    sim.destroy()
  }
})

test('стенд сравнивает тики выдачи групповых приказов независимо от длительности тика', () => {
  const profile = tickProfile()
  let ms = 0
  let cost = 0
  const sim = createSim({ generator: { ...DEFAULT_CONFIG, blank: true }, size: 64 }, {
    systems: () => profile.hooks.systems!([['commands', () => { ms += cost }]]),
  })
  const clock = spyOn(performance, 'now').mockImplementation(() => ms)
  try {
    for (const [orders, commandsMs, hostMs] of [[0, 3, 54], [12, 2, 8], [0, 0, 4], [6, 5, 51]]) {
      cost = commandsMs
      sim.advance(sim.time.step)
      profile.sample(hostMs, sim.time.tick, orders)
    }
    const { groupMoves, slowTicks } = profile.summary()
    expect(groupMoves).toEqual([
      { tick: 2, orders: 12, commandsMs: 2, hostMs: 8 },
      { tick: 4, orders: 6, commandsMs: 5, hostMs: 51 },
    ])
    expect(slowTicks.map(sample => sample.tick)).toEqual([1, 4])
  } finally {
    clock.mockRestore()
    sim.destroy()
  }
})

test('стенд относит команды к шагу выдачи приказа при догоняющем вызове хоста', () => {
  const profile = tickProfile()
  let ms = 0
  const sim = createSim({ generator: { ...DEFAULT_CONFIG, blank: true }, size: 64 }, {
    systems: () => profile.hooks.systems!([['commands', (_, time) => { ms += [7, 2, 3, 8][time.tick] }]]),
  })
  const clock = spyOn(performance, 'now').mockImplementation(() => ms)
  try {
    sim.advance(2 * sim.time.step)
    profile.sample(54, 2, 12, 2, 1)
    profile.sample(1, 2, 0, 0)
    sim.advance(2 * sim.time.step)
    profile.sample(56, 4, 6, 2, 4)
    const { groupMoves, slowTicks } = profile.summary()
    expect(groupMoves).toEqual([
      { tick: 1, orders: 12, commandsMs: 7, hostMs: 54, steps: 2 },
      { tick: 4, orders: 6, commandsMs: 8, hostMs: 56, steps: 2 },
    ])
    expect(slowTicks.find(row => row.tick === 2)!.systems).toContainEqual(['commands', 9])
    expect(slowTicks.find(row => row.tick === 4)!.systems).toContainEqual(['commands', 11])
  } finally {
    clock.mockRestore()
    sim.destroy()
  }
})

test('профиль следов измеряет колею каждый тик, очистку только в тики проверки срока', () => {
  const profile = tickProfile()
  let ms = 0
  const sim = createSim({ generator: { ...DEFAULT_CONFIG, blank: true }, size: 64 }, {
    ...profile.hooks,
    tracePhase(phase) {
      ms += phase === 'tracks' ? 2 : 5
      profile.hooks.tracePhase!(phase)
    },
  })
  const clock = spyOn(performance, 'now').mockImplementation(() => ms)
  try {
    for (let tick = 1; tick <= 41; tick++) {
      sim.advance(sim.time.step)
      profile.sample(tick === 20 || tick === 21 ? 54 : 9, sim.time.tick)
    }
    const { traces, firstTick, slowTicks } = profile.summary()
    expect(traces.tracks).toMatchObject({ totalMs: 82, p50: 2 })
    expect(traces.expiry).toMatchObject({ checks: 2, totalMs: 10, p50: 5 })
    expect(firstTick!.traces.expiry).toBeUndefined()
    expect(slowTicks[0].traces).toEqual({ tracks: 2, expiry: 5 })
    expect(slowTicks[0].systems).toContainEqual(['traces', 7])
    expect(slowTicks[1].traces.expiry).toBeUndefined()
  } finally {
    clock.mockRestore()
    sim.destroy()
  }
})

test('пять пиков поиска подъезда выбираются по числу посещений за тик, включая быстрые тики', () => {
  const profile = tickProfile()
  let distance = 0
  const sim = createSim({ generator: { ...DEFAULT_CONFIG, blank: true }, size: 64 }, {
    ...profile.hooks,
    haulPhase(phase) {
      if (phase === 'paths' && distance) findPath(() => true, 0, 0, distance, 0)
      profile.hooks.haulPhase!(phase)
    },
  })
  try {
    // Два равных поиска на границе пятёрки. В отчёте остаётся первый.
    for (distance of [2, 3, 5, 0, 4, 6, 2, 1]) {
      sim.advance(sim.time.step)
      profile.sample(distance ? 8 : 54, sim.time.tick)
    }
    const { peakHaulSearches, slowTicks, searchedTiles, firstTick } = profile.summary()
    // Каждая из трёх очередей проверяет стартовый тайл и весь прямой участок.
    expect(peakHaulSearches.map(({ tick, tiles }) => [tick, tiles])).toEqual([[6, 21], [3, 18], [5, 15], [2, 12], [1, 9]])
    expect(peakHaulSearches[4].pathsMs).toBe(firstTick!.haul.paths)
    expect(searchedTiles.haul).toBe(90)
    expect(slowTicks.map(sample => sample.tick)).toEqual([4])
    for (const peak of peakHaulSearches) {
      expect(peak.pathsMs).toBeGreaterThanOrEqual(0)
      expect(peak.hostMs).toBe(8)
    }
  } finally { sim.destroy() }
})

test('при догоняющем вызове пик поиска и самые долгие перевозки могут быть на разных шагах', () => {
  const profile = tickProfile()
  let ms = 0
  let tick = 0
  const sim = createSim({ generator: { ...DEFAULT_CONFIG, blank: true }, size: 64 }, {
    ...profile.hooks,
    haulPhase(phase) {
      if (phase === 'mines') ms += ++tick === 2 ? 10 : 1
      if (phase === 'paths' && tick !== 2) {
        findPath(() => true, 0, 0, tick, 0)
        ms += tick
      }
      profile.hooks.haulPhase!(phase)
    },
  })
  const clock = spyOn(performance, 'now').mockImplementation(() => ms)
  try {
    expect(sim.advance(2 * sim.time.step)).toBe(2)
    profile.sample(54, sim.time.tick, 0, 2)
    profile.sample(1, sim.time.tick, 0, 0)
    sim.advance(sim.time.step)
    profile.sample(15, sim.time.tick)
    const { peakHaulSearches, slowHaulTicks, firstTick } = profile.summary()
    expect(peakHaulSearches).toEqual([
      { tick: 3, tiles: 12, pathsMs: 9, haulMs: 10, hostMs: 15 },
      { tick: 1, tiles: 6, pathsMs: 3, haulMs: 4, hostMs: 54, steps: 2 },
    ])
    expect(slowHaulTicks).toEqual([
      { tick: 2, tiles: 0, pathsMs: 0, haulMs: 10, hostMs: 54, steps: 2 },
      peakHaulSearches[0], peakHaulSearches[1],
    ])
    expect(firstTick!.systems).toContainEqual(['haul', 14])
  } finally {
    clock.mockRestore()
    sim.destroy()
  }
})

test('профиль сохраняет быстрый первый тик и отделяет выход за срок на первом круге очереди', () => {
  const profile = tickProfile()
  const tick = (number: number, ms: number, rounds: number, deadline: number) => {
    profile.replicationPhase('start')
    profile.replicationPhase('queue', { rounds, deadline, beforeQueueMs: 1, firstRoundMs: 1 })
    profile.sample(ms, number)
  }
  tick(21, 3, 1, Number.MAX_SAFE_INTEGER)
  tick(22, 53, 1, -1)
  tick(23, 56, 2, -1)
  const result = profile.summary()
  expect(result.firstTick).toMatchObject({ tick: 21, hostMs: 3 })
  expect(result.slowTicks.map(sample => sample.tick)).toEqual([23, 22])
  expect(result.queueBudget).toMatchObject({ ticks: 3, overruns: 2, firstRoundOverruns: 1 })
  expect(result.queueBudget!.overrunMs.max).toBeGreaterThan(0)
})

test('нагрузка подготовки складывается по подключениям до сверки и сбрасывается между вызовами', () => {
  const profile = tickProfile()
  const frame = { player: 1, visible: 150, immediate: 4, queued: 110, requiredBytes: 701, checked: 24, waited: 1, late: 0 }
  profile.replicationFrame(frame)
  profile.replicationFrame({ ...frame, visible: 102, immediate: 2, queued: 50, requiredBytes: 220 })
  profile.replicationPhase('queue', { rounds: 3, deadline: Infinity, beforeQueueMs: 40, firstRoundMs: 3 })
  expect(profile.sample(60, 2, 0, 2)).toMatchObject({ visible: 252, immediate: 6, queued: 160, requiredBytes: 921 })
  expect(profile.sample(1, 2, 0, 0)).toMatchObject({ visible: 0, immediate: 0, queued: 0, requiredBytes: 0 })
  profile.replicationFrame(frame)
  profile.replicationPhase('queue', { rounds: 1, deadline: Infinity, beforeQueueMs: 22, firstRoundMs: 2 })
  expect(profile.sample(32, 3)).toMatchObject({ visible: 150, immediate: 4, queued: 110, requiredBytes: 701 })
  expect(profile.summary().preparation).toMatchObject([
    {
      tick: 2, steps: 2, rounds: 3, immediate: 6, visible: 252, queued: 160, requiredBytes: 921,
      prepareMs: 0, hostMs: 60, beforeQueueMs: 40, firstRoundMs: 3,
    },
    {
      tick: 3, steps: 1, rounds: 1, immediate: 4, visible: 150, queued: 110, requiredBytes: 701,
      prepareMs: 0, hostMs: 32, beforeQueueMs: 22, firstRoundMs: 2,
    },
  ])
})

test('замер рассылки складывает работу подключений даже без срока и не переносит её в ранний вызов', () => {
  const profile = tickProfile()
  let ms = 0
  const clock = spyOn(performance, 'now').mockImplementation(() => ms)
  try {
    profile.replicationPhase('start')
    ms += 4
    profile.replicationPhase('queue', { rounds: 2, deadline: Infinity, beforeQueueMs: 8, firstRoundMs: 3 })
    for (let i = 0; i < 2; i++) {
      ms += 2
      profile.replicationPhase('encode')
      ms++
      profile.replicationPhase('send')
    }
    expect(profile.sample(20, 2, 0, 2)).toMatchObject({
      rounds: 2, beforeQueueMs: 8, firstRoundMs: 3, queueMs: 4, encodeMs: 4, sendMs: 2,
    })
    expect(profile.sample(1, 2, 0, 0)).toMatchObject({
      rounds: 0, beforeQueueMs: 0, firstRoundMs: 0, queueMs: 0, encodeMs: 0, sendMs: 0,
    })
  } finally { clock.mockRestore() }
})

test('без ограничения времени нет статистики превышения срока', () => {
  const profile = tickProfile()
  profile.replicationPhase('start')
  profile.replicationPhase('queue', { rounds: 2, deadline: Infinity, beforeQueueMs: 0, firstRoundMs: 0 })
  profile.sample(1, 1)
  expect(profile.summary().queueBudget).toBeUndefined()
})

test('профиль суммирует системы догоняющих шагов и пропускает вызов без тика', () => {
  const profile = tickProfile()
  let ms = 0
  const clock = spyOn(performance, 'now').mockImplementation(() => ms)
  try {
    const [move] = profile.hooks.systems!([['moveUnits', () => {
      ms += 3
      profile.hooks.movementPhase!('steer', { movers: 3, overlaps: 2, replans: 1 })
    }]])
    const sim = createSim({ generator: { ...DEFAULT_CONFIG, blank: true }, size: 64 })
    try {
      profile.replicationPhase('start')
      ms += 7
      profile.replicationPhase('map')
      profile.sample(7, 0, 0, 0)
      expect(profile.summary().replication.map.totalMs).toBe(0)
      move[1](sim.world, sim.time)
      move[1](sim.world, sim.time)
      profile.replicationPhase('start')
      ms += 1
      profile.replicationPhase('map')
      profile.sample(20, 2, 0, 2)
      const report = profile.summary()
      expect(report).toMatchObject({ ticks: 2, total: { totalMs: 20 }, replication: { map: { totalMs: 1 } } })
      expect(report.firstTick).toMatchObject({
        tick: 2, steps: 2, systems: [['moveUnits', 6]], movement: { steer: 6 },
        movementWork: { movers: 6, overlaps: 4, replans: 2 },
      })
    } finally { sim.destroy() }
  } finally { clock.mockRestore() }
})
