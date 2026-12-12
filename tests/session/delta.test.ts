import { expect, spyOn, test } from 'bun:test'
import { DEFAULT_CONFIG } from '@kharos/engine/terrain'
import { FACING, MOTION_FIELDS, POSITION, SPAN_MOST, decodeDelta, encodeDelta } from '@kharos/session/codec'
import { decodeServer } from '@kharos/session/protocol'
import { createSim } from '@kharos/sim'
import { placeBuilding } from '@kharos/sim/base'
import { WEAPONS, type WeaponType } from '@kharos/sim/combat'
import { AutoSale, Blast, Health, Owner, Position, Shot, Unit } from '@kharos/sim/components'
import { addCredits, creditsOf, exchangeLack, grantResearch } from '@kharos/sim/economy'
import { exitAlliance, offerAlliance } from '@kharos/sim/players'
import { spawnUnit } from '@kharos/sim/units'
import { createReplica, type Replica } from '@kharos/session/replica'
import { type Entity } from '@kharos/engine/ecs'
import { TICK } from '../fixtures/time'
import { testHost, join } from '../fixtures/match'

test('движение в кадре несёт срок: за сколько тиков оно набежало, не больше SPAN_MOST', () => {
  const bytes = encodeDelta(7, [[5, [256, 512, null], 1], [300, [0, 0, FACING], 9], [2, [1, 1, null], 500]], [], '{"set":[],"unset":[],"remove":[]}')
  const { tick, motion } = decodeDelta(bytes)
  expect(tick).toBe(7)
  expect(motion).toEqual([5, 1, 2, NaN, 1, 300, 0, 0, 1, 9, 2, 1 / POSITION, 1 / POSITION, NaN, SPAN_MOST])
})

test('выстрел идёт в кадре двоичной записью, а клиенту приходит как set — раньше остального о той же сущности', () => {
  const shot = { weapon: 'cannon' as WeaponType, player: 3, source: 70000, target: -1, fromX: -12.345, fromY: 300.5, toX: 0.001, toY: -511.999, prevX: 1, prevY: 2, age: 4, life: 130, blocked: true, air: false }
  const bytes = encodeDelta(900, [], [[41, shot, 896], [42, { ...shot, weapon: 'rifle', target: 5, blocked: false, air: true }, 900]], '{"set":[[41,{"Owner":{"player":3}}]],"unset":[],"remove":[9]}')
  const { set, remove } = decodeDelta(bytes)
  const { prevX: _x, prevY: _y, age: _age, ...sent } = shot
  expect(set).toEqual([
    [41, { Shot: { ...sent, born: 896 } }],
    [42, { Shot: { ...sent, weapon: 'rifle', target: 5, blocked: false, air: true, born: 900 } }],
    [41, { Owner: { player: 3 } }],
  ])
  expect(remove).toEqual([9])
  // Запись — около 30 байт вместо полутора сотен в JSON.
  expect(bytes.length).toBeLessThan(6 + 2 * 34 + 60)
})

test('коды выстрелов v54 сохраняются при расширении каталога, каждый вид читается своим именем', () => {
  const legacy: readonly WeaponType[] = ['rifle', 'machinegun', 'cannon', 'launcher', 'laser', 'artillery', 'bomb', 'flame', 'flak', 'coreGun', 'arc']
  for (const weapon of Object.keys(WEAPONS) as WeaponType[]) {
    const bytes = encodeDelta(21, [], [[1, Shot.create({ weapon }), 20]], '{"set":[],"unset":[],"remove":[]}')
    const previous = legacy.indexOf(weapon)
    if (previous >= 0) expect(bytes[8]).toBe(previous)
    expect(decodeDelta(bytes).set).toMatchObject([[1, { Shot: { weapon } }]])
  }
})

test('неизвестный код оружия не превращается в выстрел без вида', () => {
  const bytes = encodeDelta(21, [], [[1, Shot.create({ weapon: 'arc' }), 20]], '{"set":[],"unset":[],"remove":[]}')
  bytes[8] = 255
  expect(() => decodeDelta(bytes)).toThrow()
})

test('при длинной очереди счета игрока и союзника обновляются сразу, выход из союза скрывает чужой счёт', () => {
  const sim = createSim({ generator: { ...DEFAULT_CONFIG, blank: true }, size: 64 })
  try {
    for (let i = 0; i < 80; i++) sim.world.spawn(Owner({ player: 1 }), Position)
    for (const player of [1, 2, 3]) addCredits(sim, player, 100)
    offerAlliance(sim, 1, 2)
    offerAlliance(sim, 2, 1)
    const host = testHost(sim, undefined, { players: { a: 1 }, names: {} }, { budget: { rounds: 1 } })
    const client = join(host, 'a').sim
    for (const player of [1, 2, 3]) addCredits(sim, player, player)
    host.advance(TICK)
    client.advance(TICK)
    expect(host.sending.deferred).toBeGreaterThan(0)
    expect(creditsOf(client, 1)).toBe(101)
    expect(creditsOf(client, 2)).toBe(102)
    expect(creditsOf(client, 3)).toBe(0)
    exitAlliance(sim, 2)
    host.advance(TICK)
    client.advance(TICK)
    expect(creditsOf(client, 2)).toBe(0)
  } finally { sim.destroy() }
})

test('порог продажи виден своей стороне, переживает повторный вход и скрывается при выходе из союза', () => {
  const sim = createSim({ generator: { ...DEFAULT_CONFIG, blank: true }, size: 128 })
  try {
    const port = placeBuilding(sim.world, 'spaceport', 0, 0, 1)
    placeBuilding(sim.world, 'generator', -3, 0, 1)
    const exchange = placeBuilding(sim.world, 'exchange', 0, 4, 1)
    for (const player of [1, 2, 3]) addCredits(sim, player, 1000)
    offerAlliance(sim, 1, 2)
    offerAlliance(sim, 2, 1)
    const host = testHost(sim, undefined, { players: { a: 1, b: 2, c: 3 }, names: {} })
    const owner = join(host, 'a')
    const ally = join(host, 'b')
    const stranger = join(host, 'c')
    const step = () => {
      host.advance(TICK)
      for (const client of [owner, ally, stranger]) client.sim.advance(TICK)
    }
    const rule = { type: 'autoSale', port, resource: 'metal', keep: 50 } as const
    owner.sim.send(rule)
    step()
    expect(sim.world.has(port, AutoSale)).toBe(false)
    expect(exchangeLack(owner.sim, port)).toBe('exchangeResearch')
    grantResearch(sim, 1, ['exchange'])
    for (const keep of [-1, 1.2, '0', null]) {
      owner.peer.receive(JSON.stringify({ type: 'command', command: { ...rule, keep } }))
    }
    ally.sim.send(rule)
    step()
    expect(sim.world.has(port, AutoSale)).toBe(false)
    owner.sim.send(rule)
    step()
    expect(owner.sim.world.get(port, AutoSale)?.keep).toBe(50)
    expect(ally.sim.world.get(port, AutoSale)?.keep).toBe(50)
    expect(stranger.sim.world.has(port, AutoSale)).toBe(false)
    expect(exchangeLack(owner.sim, port)).toBeNull()
    owner.sim.send({ type: 'work', building: exchange, on: false })
    step()
    expect(exchangeLack(owner.sim, port)).toBe('exchangeOff')
    owner.sim.send({ ...rule, keep: 0 })
    step()
    expect(sim.world.get(port, AutoSale)?.keep).toBe(50)
    exitAlliance(sim, 2)
    step()
    expect(ally.sim.world.has(port, AutoSale)).toBe(false)
    owner.peer.leave()
    const again = join(host, owner.id)
    again.sim.advance(0)
    expect(again.sim.world.get(port, AutoSale)?.keep).toBe(50)
    expect(exchangeLack(again.sim, port)).toBe('exchangeOff')
    again.sim.send({ type: 'stopAutoSale', port })
    host.advance(TICK)
    again.sim.advance(TICK)
    expect(again.sim.world.has(port, AutoSale)).toBe(false)
  } finally { sim.destroy() }
})

test('немедленные сверки считаются отдельно от очереди, даже если новых данных нет', () => {
  const sim = createSim({ generator: { ...DEFAULT_CONFIG, blank: true }, size: 64, fog: false })
  try {
    addCredits(sim, 1, 100)
    for (let i = 0; i < 80; i++) sim.world.spawn(Owner({ player: 1 }), Position)
    const frames: number[][] = []
    const host = testHost(sim, undefined, { players: { a: 1 }, names: {} }, {
      budget: { rounds: 1 },
      onReplicationFrame({ immediate, checked }) { frames.push([immediate, checked]) },
    })
    join(host, 'a')
    expect(frames).toEqual([])
    host.advance(TICK)
    const fresh = sim.world.spawn(Owner({ player: 1 }), Position)
    host.advance(TICK)
    sim.world.set(fresh, Owner, { player: 2 })
    host.advance(TICK)
    sim.world.destroy(fresh)
    host.advance(TICK)
    // Счёт проверяется всегда, появление и смена прав добавляют по сверке. Удаление её не требует.
    expect(frames).toEqual([[1, 24], [2, 24], [2, 24], [1, 24]])
  } finally { sim.destroy() }
})

test('после перевода камеры сразу сверяются только ещё не доставленные эффекты', () => {
  const run = (rounds: number) => {
    const sim = createSim({ generator: { ...DEFAULT_CONFIG, blank: true }, size: 128, fog: false })
    try {
      for (let i = 0; i < 30; i++) sim.world.spawn(Owner({ player: 1 }), Position({ x: -40, y: 1 }))
      const frames: number[][] = []
      const host = testHost(sim, undefined, { players: { a: 1 }, names: {} }, {
        budget: { ms: Infinity, rounds },
        onReplicationFrame({ immediate, requiredBytes }) { frames.push([immediate, requiredBytes]) },
      })
      const client = join(host, 'a')
      const look = (x: number) => {
        client.peer.receive(JSON.stringify({ type: 'view', left: x - 10, top: -10, right: x + 10, bottom: 10 }))
        host.advance(TICK)
        client.sim.advance(TICK)
      }
      const id = sim.world.spawn(Position({ x: 40, y: 1 }), Blast({ life: 10 }))
      look(-40)
      expect(client.sim.world.has(id, Blast)).toBe(rounds > 1)
      look(40)
      expect(client.sim.world.has(id, Blast)).toBe(true)
      return frames
    } finally { sim.destroy() }
  }
  const short = run(1)
  expect(short[0]).toEqual([0, 0])
  expect(short[1][0]).toBe(1)
  expect(short[1][1]).toBeGreaterThan(0)
  expect(run(3)).toEqual([[0, 0], [0, 0]])
})

test('удаления сохраняют порядок появления объектов и пропускают неизвестные клиенту номера', () => {
  const sim = createSim({ generator: { ...DEFAULT_CONFIG, blank: true }, size: 64, fog: false })
  try {
    const add = () => sim.world.spawn(Owner({ player: 1 }), Position)
    const first = add()
    const empty = sim.world.spawn()
    const kept = add()
    const last = add()
    const host = testHost(sim, undefined, { players: { a: 1 }, names: {} })
    const removed: number[][] = []
    host.join(data => {
      const message = decodeServer(data)
      if (message.type === 'delta' && message.tick) removed.push([...message.remove])
    }, 'a')
    // У пустой сущности нет сетевых полей. Даже после удаления клиент не должен узнать её номер.
    for (const id of [last, empty, first]) sim.world.destroy(id)
    const fresh = add()
    host.advance(TICK)
    sim.world.destroy(fresh)
    host.advance(TICK)
    sim.world.destroy(kept)
    host.advance(TICK)
    host.advance(TICK)
    expect(removed).toEqual([[first, last], [fresh], [kept], []])
  } finally { sim.destroy() }
})

test('повторное появление близких и далёких номеров начинает новую историю доставки', () => {
  const sim = createSim({ generator: { ...DEFAULT_CONFIG, blank: true }, size: 64, fog: false })
  try {
    // У двух номеров совпадают младшие 32 бита. Сам номер передаётся в JSON без записи движения.
    const [left, far, middle, right] = [63, 2 ** 32 + 63, 64, 65] as Entity[]
    const add = (id: Entity) => sim.world.insert(id, { Owner: { player: 1 } }, [Owner])
    for (const id of [left, far, middle, right]) add(id)
    const host = testHost(sim, undefined, { players: { a: 1 }, names: {} })
    const frames: { added: number[]; removed: number[] }[] = []
    host.join(data => {
      const message = decodeServer(data)
      if (message.type === 'delta') frames.push({ added: message.set.map(([id]) => id), removed: [...message.remove] })
    }, 'a')
    sim.world.destroy(middle)
    sim.world.destroy(far)
    host.advance(TICK)
    add(middle)
    add(far)
    host.advance(TICK)
    for (const id of [right, far, middle, left]) sim.world.destroy(id)
    host.advance(TICK)
    expect(frames).toEqual([
      { added: [left, far, middle, right], removed: [] },
      { added: [], removed: [far, middle] },
      { added: [middle, far], removed: [] },
      { added: [], removed: [left, right, middle, far] },
    ])
    // На пустой карте один и тот же номер дважды появляется и исчезает без других обращений.
    for (let i = 0; i < 2; i++) {
      add(far)
      host.advance(TICK)
      host.advance(TICK)
      sim.world.destroy(far)
      host.advance(TICK)
      expect(frames.slice(-3)).toEqual([
        { added: [far], removed: [] },
        { added: [], removed: [] },
        { added: [], removed: [far] },
      ])
    }
  } finally { sim.destroy() }
})

test('при равном числе видимых юнитов обе вкладки получают каждое исчезновение и появление', () => {
  const sim = createSim({ generator: { ...DEFAULT_CONFIG, blank: true }, size: 64, fog: false })
  try {
    const [left, middle, right] = [0, 2, 4].map(x => spawnUnit(sim, 'infantry', 1, x, 0))
    const host = testHost(sim, undefined, { players: { first: 1 }, names: {} })
    const clients = [join(host, 'first'), join(host, 'first')]
    for (const client of clients) {
      client.sim.advance(0)
      expect(client.sim.world.has(left, Unit)).toBe(true)
      expect(client.sim.world.has(right, Unit)).toBe(true)
    }
    const a = spawnUnit(sim, 'infantry', 1, 0, 2)
    const b = spawnUnit(sim, 'infantry', 1, 4, 2)
    sim.world.destroy(left)
    sim.world.destroy(right)
    host.advance(TICK)
    for (const client of clients) {
      client.sim.advance(TICK)
      expect(client.sim.world.has(left, Unit)).toBe(false)
      expect(client.sim.world.has(right, Unit)).toBe(false)
      for (const id of [middle, a, b]) expect(client.sim.world.has(id, Unit)).toBe(true)
    }
  } finally { sim.destroy() }
})

test.each([
  { limit: 'один круг', rounds: 1, bytes: Infinity, first: 33, second: 15 },
  { limit: 'тесный канал', rounds: Infinity, bytes: 20, first: 24, second: 24 },
])('распределение сверок между длинной и короткой очередью, $limit', ({ rounds, bytes, first, second }) => {
  const sim = createSim({ generator: { ...DEFAULT_CONFIG, blank: true }, size: 128 })
  try {
    const group = (player: number, x: number, count: number) => Array.from({ length: count }, () =>
      sim.world.spawn(Owner({ player }), Position({ x, y: 1 })))
    const large = group(1, -40, 360)
    const small = group(2, 40, 60)
    const checked = new Map<number, number>()
    const host = testHost(sim, undefined, { players: { a: 1, b: 2 }, names: {} }, {
      budget: { ms: Infinity, rounds, bytes },
      onReplicationFrame(sample) {
        expect(sample.checked).toBeLessThanOrEqual(sample.queued)
        checked.set(sample.player, sample.checked)
      },
    })
    const a = join(host, 'a').sim
    const b = join(host, 'b').sim
    expect(checked.size).toBe(0)
    for (const id of [...large, ...small]) sim.world.get(id, Position)!.x++
    host.advance(TICK)
    a.advance(TICK)
    b.advance(TICK)
    const moved = (client: Replica, group: Entity[], x: number) => group.filter(id => client.world.get(id, Position)?.x === x).length
    expect(checked.get(1)).toBe(first)
    expect(checked.get(2)).toBe(second)
    expect(host.sending.checked).toBe(48)
    expect(moved(a, large, -39)).toBe(first)
    expect(moved(b, small, 41)).toBe(second)
    expect(b.world.has(large[0], Position)).toBe(false)
  } finally { sim.destroy() }
})

test.each([
  { limit: 'срок истёк', deadline: 0, delivered: 24 },
  { limit: 'времени хватает', deadline: Number.MAX_SAFE_INTEGER, delivered: 72 },
])('срок сверки действует один вызов и сохраняет обязательные изменения у обеих вкладок, $limit', ({ deadline, delivered }) => {
  const sim = createSim({ generator: { ...DEFAULT_CONFIG, blank: true }, size: 64, fog: false })
  try {
    const add = () => sim.world.spawn(Owner({ player: 1 }), Position)
    const ids = Array.from({ length: 72 }, add)
    const removed = add()
    const host = testHost(sim, undefined, { players: { a: 1 }, names: {} }, { budget: { ms: Infinity } })
    const clients = [join(host, 'a').sim, join(host, 'a').sim]
    for (const id of ids) sim.world.get(id, Position)!.x++
    sim.world.destroy(removed)
    const added = add()
    const moved = (client: Replica) => ids.filter(id => client.world.get(id, Position)?.x === 1).length

    host.advance(TICK, deadline)
    for (const client of clients) {
      client.advance(TICK)
      expect(client.world.has(removed, Position)).toBe(false)
      expect(client.world.has(added, Position)).toBe(true)
      expect(moved(client)).toBe(delivered)
    }

    host.advance(TICK)
    for (const client of clients) {
      client.advance(TICK)
      expect(moved(client)).toBe(ids.length)
    }
  } finally { sim.destroy() }
})

test.each([
  { mode: 'обычный тик', ready: 30, deadline: 40, delivered: 72 },
  { mode: 'поздняя очередь', ready: 36, deadline: 42, delivered: 72 },
  { mode: 'перед границей', ready: 44, deadline: 45, delivered: 72 },
  { mode: 'на границе', ready: 45, deadline: 45, delivered: 24 },
  { mode: 'после границы', ready: 48, deadline: 45, delivered: 24 },
  { mode: 'локальная партия', ready: 48, deadline: 52, delivered: 72, local: true },
  { mode: 'бюджет стенда', ready: 48, deadline: 52, delivered: 72, ms: 20 },
])('время на отправку кадра, $mode', ({ ready, deadline, delivered, local, ms }) => {
  const sim = createSim({ generator: { ...DEFAULT_CONFIG, blank: true }, size: 64, fog: false })
  const began = 100
  let now = began
  const clock = spyOn(performance, 'now').mockImplementation(() => now)
  try {
    const ids = Array.from({ length: 72 }, () => sim.world.spawn(Owner({ player: 1 }), Position))
    let measured: unknown
    const host = testHost(sim, local ? 1 : undefined, { players: { a: 1 }, names: {} }, {
      budget: { ms },
      replicationPhase(phase, queue) {
        if (phase === 'prepare') now = began + ready
        if (queue) measured = queue
      },
    })
    const client = join(host, 'a').sim
    for (const id of ids) sim.world.get(id, Position)!.x++
    host.advance(TICK)
    client.advance(TICK)
    expect(ids.filter(id => client.world.get(id, Position)?.x === 1)).toHaveLength(delivered)
    expect(measured).toMatchObject({ deadline: began + deadline, beforeQueueMs: ready, firstRoundMs: 0, rounds: delivered / 24 })
  } finally {
    clock.mockRestore()
    sim.destroy()
  }
})

test('замер первого круга заканчивается до дополнительных сверок той же очереди', () => {
  const sim = createSim({ generator: { ...DEFAULT_CONFIG, blank: true }, size: 64, fog: false })
  let now = 0
  let ready = false
  const clock = spyOn(performance, 'now').mockImplementation(() => ready ? now++ : now)
  try {
    for (let i = 0; i < 72; i++) sim.world.spawn(Owner({ player: 1 }), Position)
    let measured: unknown
    const host = testHost(sim, undefined, { players: { a: 1 }, names: {} }, {
      budget: { ms: Infinity, rounds: 3 },
      replicationPhase(phase, queue) {
        if (phase === 'prepare') {
          now = 47
          ready = true
        }
        if (queue) measured = queue
      },
    })
    join(host, 'a')
    host.advance(TICK)
    expect(measured).toMatchObject({ rounds: 3, beforeQueueMs: 47, firstRoundMs: 1 })
    expect(host.sending.checked).toBe(72)
  } finally {
    clock.mockRestore()
    sim.destroy()
  }
})

test('пустые очереди не отдают все свои сверки одной вкладке, при равной нагрузке доли совпадают', () => {
  const sim = createSim({ generator: { ...DEFAULT_CONFIG, blank: true }, size: 128 })
  try {
    const add = (player: number) => {
      for (let i = 0; i < 80; i++) sim.world.spawn(Owner({ player }), Position({ x: player * 10, y: 1 }))
    }
    add(1)
    const counts = new Map<number, number>()
    const host = testHost(sim, undefined, { players: { a: 1, b: 2, c: 3, d: 4 }, names: {} }, {
      budget: { ms: Infinity, rounds: 1 },
      onReplicationFrame(sample) { counts.set(sample.player, sample.checked) },
    })
    for (const id of ['a', 'b', 'c', 'd']) join(host, id)
    host.advance(TICK)
    expect(counts.get(1)).toBe(48)
    for (const player of [2, 3, 4]) add(player)
    host.advance(TICK)
    // Новые объекты отправлены в обязательной части кадра, очередь для них появится на следующем тике.
    for (const player of [2, 3, 4]) expect(counts.get(player)).toBe(0)
    host.advance(TICK)
    expect([...counts.values()]).toEqual([24, 24, 24, 24])
  } finally { sim.destroy() }
})

test.each([
  { limit: 'не хватило времени на второй круг', rounds: 1, bytes: Infinity, afterSecond: 41, expectedLate: 1 },
  { limit: 'исчерпан лимит байтов', rounds: Infinity, bytes: 20, afterSecond: 40, expectedLate: 2 },
])('срок обновления движения вдали от экрана, $limit', ({ rounds, bytes, afterSecond, expectedLate }) => {
  const sim = createSim({ generator: { ...DEFAULT_CONFIG, blank: true }, size: 128 })
  try {
    const point = (x: number) => sim.world.spawn(Owner({ player: 1 }), Position({ x, y: 1 }))
    const near = Array.from({ length: 300 }, () => point(-40))
    const far = point(40)
    const stationary = sim.world.spawn(Owner({ player: 1 }), Position({ x: 45, y: 1 }), Health())
    let late = 0
    const host = testHost(sim, undefined, { players: { a: 1 }, names: {} }, {
      budget: { ms: Infinity, rounds, bytes },
      onReplicationFrame(sample) { late += sample.late },
    })
    const client = join(host, 'a')
    client.peer.receive(JSON.stringify({ type: 'view', left: -60, top: -20, right: -20, bottom: 20 }))
    client.sim.advance(0)
    sim.world.get(far, Position)!.x++
    sim.world.get(stationary, Health)!.value = 0.5
    for (let tick = 1; tick <= 30; tick++) {
      for (const id of near) sim.world.get(id, Position)!.x += 0.1
      host.advance(TICK)
      client.sim.advance(TICK)
      if (tick === 10) expect(client.sim.world.get(far, Position)!.x).toBe(40)
      if (tick === 20) {
        expect(client.sim.world.get(far, Position)!.x).toBe(afterSecond)
        expect(client.sim.world.get(stationary, Health)!.value).toBe(1)
      }
    }
    expect(client.sim.world.get(far, Position)!.x).toBe(41)
    expect(client.sim.world.get(stationary, Health)!.value).toBe(0.5)
    expect(late).toBe(expectedLate)
  } finally { sim.destroy() }
})

test('тесный бюджет: новое приходит сразу, что на экране — чаще остального, а отложенное не застревает и догоняет', () => {
  const sim = createSim({ generator: DEFAULT_CONFIG, size: 256, fog: false, rules: { techTree: false } })
  // Байт на тик — на три десятка записей движения из четырёх сотен; время не ограничено, чтобы тест не зависел от машины.
  const rounds: number[] = []
  const host = testHost(sim, undefined, undefined, {
    budget: { ms: Infinity, bytes: 600 * 20 },
    replicationPhase(name, queue) {
      if (name !== 'queue') return
      expect(queue?.deadline).toBe(Infinity)
      rounds.push(queue!.rounds)
    },
  })
  const updates = new Map<number, number>()
  let replica: Replica | undefined
  const peer = host.join((data) => {
    const message = decodeServer(data)
    if (message.type === 'welcome') replica = createReplica(message, () => {}, () => {})
    else replica!.receive(message)
    if (message.type === 'delta') for (let i = 0; i < message.motion.length; i += MOTION_FIELDS) updates.set(message.motion[i], (updates.get(message.motion[i]) ?? 0) + 1)
  })
  // Экран игрока стоит на первом отряде; второй — далеко за экраном.
  peer.receive(JSON.stringify({ type: 'view', left: -70, top: -20, right: -30, bottom: 20 }))
  const squad = (x: number) => Array.from({ length: 200 }, (_, i) => spawnUnit(sim, 'infantry', 1, x + (i % 20), -10 + Math.floor(i / 20)))
  const shown = squad(-60)
  const away = squad(40)
  const everyone = [...shown, ...away]
  expect(rounds).toHaveLength(0)
  host.advance(TICK)
  replica!.advance(TICK)
  // Появившееся — обязательное: все четыре сотни пришли в том же тике, бюджет им не указ.
  for (const unit of everyone) expect(replica!.world.has(unit, Unit)).toBe(true)

  updates.clear()
  let deferred = 0
  let motions = 0
  for (let tick = 0; tick < 200; tick++) {
    for (const unit of everyone) sim.world.get(unit, Position)!.x += 0.01
    host.advance(TICK)
    replica!.advance(TICK)
    deferred = Math.max(deferred, host.sending.deferred)
    motions += host.sending.motions
    expect(host.sending.checked).toBeGreaterThan(0)
  }
  const count = (units: number[]) => units.reduce((sum, unit) => sum + (updates.get(unit) ?? 0), 0)
  expect(deferred).toBeGreaterThan(0)
  expect(rounds).toHaveLength(201)
  expect(Math.max(...rounds)).toBeGreaterThan(1)
  expect(motions).toBe([...updates.values()].reduce((sum, count) => sum + count, 0))
  expect(count(shown)).toBeGreaterThan(count(away) * 4)
  // За экраном никто не забыт: возраст растёт, и очередь доходит до каждого.
  for (const unit of away) expect(updates.get(unit) ?? 0).toBeGreaterThan(0)

  // Юнит, появившийся посреди перегрузки, приходит в том же тике.
  const late = spawnUnit(sim, 'infantry', 1, 0, 30)
  host.advance(TICK)
  replica!.advance(TICK)
  expect(replica!.world.has(late, Unit)).toBe(true)

  // Юниты встали — отложенное доходит, и копия совпадает с хостом.
  const settled = everyone.map((unit) => ({ ...sim.world.get(unit, Position)! }))
  for (let tick = 0; tick < 200; tick++) {
    everyone.forEach((unit, i) => Object.assign(sim.world.get(unit, Position)!, settled[i]))
    host.advance(TICK)
    replica!.advance(TICK)
  }
  expect(host.sending.deferred).toBe(0)
  everyone.forEach((unit, i) => {
    expect(replica!.world.get(unit, Position)!.x).toBeCloseTo(settled[i].x, 2)
    expect(replica!.world.get(unit, Position)!.y).toBeCloseTo(settled[i].y, 2)
  })
})

test('юнит, которого хост придержал на несколько тиков, едет к новому месту столько же тиков, а не прыгает', () => {
  const host = testHost(createSim({ generator: DEFAULT_CONFIG, size: 256 }))
  const { sim } = join(host)
  sim.advance(0)
  const id = 100_000
  let tick = sim.time.tick
  const frame = (motion: number[] = [], set: [number, Record<string, object>][] = []) => {
    sim.receive({ type: 'delta', tick: ++tick, set, unset: [], remove: [], motion })
    sim.advance(TICK)
    return sim.world.get(id as Entity, Position)!
  }
  const unit = () => sim.world.get(id as Entity, Unit)!
  expect(frame([id, 0, 0, 0, 1], [[id, { Unit: { type: 'tank' }, Owner: { player: 1 } }]])).toEqual({ x: 0, y: 0 })
  // Четыре тика о нём не слышно, потом место в четырёх тайлах и срок — четыре тика.
  expect(frame([id, 4, 0, 2, 4]).x).toBeCloseTo(1)
  expect(unit().prevX).toBeCloseTo(0)
  expect(unit().facing).toBeCloseTo(0.5)
  expect(frame().x).toBeCloseTo(2)
  expect(unit().prevX).toBeCloseTo(1)
  expect(frame().x).toBeCloseTo(3)
  expect(frame()).toEqual({ x: 4, y: 0 })
  expect(unit().facing).toBe(2)
  // Доехал — стоит.
  expect(frame()).toEqual({ x: 4, y: 0 })
  expect(unit().prevX).toBe(4)
  // Новое место посреди пути — едет к нему оттуда, где оказался; срок в один тик — сразу на место.
  expect(frame([id, 8, 0, 2, 2]).x).toBeCloseTo(6)
  expect(frame([id, 0, 0, 2, 1])).toEqual({ x: 0, y: 0 })
  expect(unit().prevX).toBeCloseTo(6)
})

test('при непрерывном движении на экране отложенная правка склада догоняет мир за полторы секунды', () => {
  const sim = createSim({ generator: { ...DEFAULT_CONFIG, blank: true }, size: 256, fog: false })
  try {
    const host = testHost(sim, undefined, { players: { first: 1 }, names: {} }, { budget: { ms: Infinity, bytes: 600 * 20 } })
    const client = join(host, 'first')
    client.peer.receive(JSON.stringify({ type: 'view', left: -70, top: -20, right: -30, bottom: 20 }))
    const units = Array.from({ length: 200 }, (_, i) => spawnUnit(sim, 'infantry', 1, -60 + i % 20, -5 + Math.floor(i / 20)))
    const store = placeBuilding(sim.world, 'metalYard', 50, 0, 1)
    host.advance(TICK)
    client.sim.advance(TICK)
    const value = sim.world.get(store, Health)!.value / 2
    sim.world.get(store, Health)!.value = value
    let waited = 0
    while (waited < 100 && client.sim.world.get(store, Health)!.value !== value) {
      for (const id of units) sim.world.get(id, Position)!.x += 0.01
      host.advance(TICK)
      client.sim.advance(TICK)
      waited++
    }
    expect(waited).toBeGreaterThan(1)
    expect(waited).toBeLessThanOrEqual(30)
  } finally { sim.destroy() }
})

test('притихшее сверяется реже, но изменение доходит за секунду, а тронувшийся с места юнит не плывёт к новому месту', () => {
  const host = testHost(createSim({ generator: DEFAULT_CONFIG, size: 256 }))
  const motions: number[][] = []
  const peer = host.join((data) => {
    const message = decodeServer(data)
    if (message.type === 'delta') motions.push(message.motion)
  })
  const { sim, peer: second } = join(host)
  const ownUnit = (player: number) => {
    for (const [entity, , owner] of host.sim.world.query(Unit, Owner)) if (owner.player === player) return entity
    throw new Error(`у игрока ${player} нет юнитов`)
  }
  const near = host.sim.world.get(ownUnit(second.player), Position)!
  const building = placeBuilding(host.sim.world, 'metalYard', Math.floor(near.x) + 3, Math.floor(near.y) + 3, second.player)
  // Две секунды без дела: здание и стартовый набор притихли.
  for (let i = 0; i < 40; i++) {
    host.advance(TICK)
    sim.advance(TICK)
  }
  const health = host.sim.world.get(building, Health)!
  // Прочность меняется без попадания: здание не «в бою» и сверяется как притихшее.
  health.value = health.max / 2
  let ticks = 0
  while (sim.world.get(building, Health)?.value !== health.value && ticks < 40) {
    host.advance(TICK)
    sim.advance(TICK)
    ticks++
  }
  expect(sim.world.get(building, Health)?.value).toBe(health.value)
  expect(ticks).toBeGreaterThan(1)
  expect(ticks).toBeLessThanOrEqual(20)

  // Юнит первого клиента стоял, теперь сдвинулся на тайл: он тронулся только что, срок движения — один тик.
  const unit = ownUnit(peer.player)
  host.sim.world.get(unit, Position)!.x += 1
  motions.length = 0
  host.advance(TICK)
  const flat = motions.flat()
  const at = flat.findIndex((value, index) => index % MOTION_FIELDS === 0 && value === unit)
  expect(at).toBeGreaterThanOrEqual(0)
  expect(flat[at + 4]).toBe(1)
})
