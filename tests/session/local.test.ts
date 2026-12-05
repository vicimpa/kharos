import { type SimSave, createSim } from '@kharos/sim'
import { Position, Unit } from '@kharos/sim/components'
import { addCredits, creditsOf } from '@kharos/sim/economy'
import { DEFAULT_BATTLE_CONFIG } from '@kharos/sim/settings'
import { DEFAULT_CONFIG } from '@kharos/engine/terrain'
import { expect, test } from 'bun:test'
import { createLocalServer, type LocalControl, type LocalNotice, type LocalPort, type LocalServer } from '@kharos/session/local'
import { decodeServer } from '@kharos/session/protocol'
import { createReplica, type Replica } from '@kharos/session/replica'
import type { Entity } from '@kharos/engine/ecs'
import { TICK } from '../fixtures/time'

const options = { generator: DEFAULT_CONFIG, size: 256 }
const battle = DEFAULT_BATTLE_CONFIG

/** Вкладка, подключённая к локальному серверу: сообщения ходят так же, как через postMessage. */
function tab(server: LocalServer, save: SimSave | null = null, mode: 'play' | 'battle' = 'play') {
  const saves: SimSave[] = []
  let lastNotice: LocalNotice | undefined
  let received = 0
  let closed = false
  let sim: Replica | undefined
  const port: LocalPort = {
    onmessage: null,
    postMessage(data) {
      received++
      if (typeof data !== 'string' && !(data instanceof Uint8Array)) {
        if (closed) throw new Error('Снимок отправлен в закрытый порт')
        lastNotice = data as LocalNotice
        saves.push(lastNotice.save)
        return
      }
      const message = decodeServer(data)
      if (sim) sim.receive(message)
      else if (message.type === 'welcome') sim = createReplica(message, (text) => port.onmessage!({ data: text }), () => {})
    },
  }
  server.connect(port, () => { closed = true })
  const control = (message: LocalControl) => port.onmessage!({ data: message })
  control({ type: 'start', options, mode, battle, save })
  sim!.advance(0)
  return { sim: sim!, saves, control, get lastNotice() { return lastNotice }, get received() { return received }, get closed() { return closed } }
}

/** Массив строки обхода один на весь обход — собираем сущности сразу, а не переиспользованные строки. */
const units = (sim: Replica) => {
  const out: Entity[] = []
  for (const [entity] of sim.world.query(Unit)) out.push(entity)
  return out
}

test('две вкладки локальной игры видят один мир и играют за одного игрока', () => {
  const server = createLocalServer()
  const first = tab(server)
  const second = tab(server)
  expect(second.sim.world.size).toBe(first.sim.world.size)
  const [unit] = units(first.sim)
  const from = { ...first.sim.world.get(unit, Position)! }

  // Приказ из второй вкладки двигает юнита, которого видит первая.
  second.sim.send({ type: 'move', units: [unit], x: Math.floor(from.x) + 3, y: Math.floor(from.y) })
  for (let i = 0; i < 40; i++) server.advance(TICK)
  first.sim.advance(TICK)
  second.sim.advance(TICK)
  expect(first.sim.world.get(unit, Position)!.x).toBeGreaterThan(from.x + 1)
  expect(second.sim.world.get(unit, Position)).toEqual(first.sim.world.get(unit, Position)!)
})

test('локальная игра присылает сохранение, и с него она продолжается', () => {
  const server = createLocalServer()
  const { saves } = tab(server)
  for (let i = 0; i < 6 / TICK; i++) server.advance(TICK)
  expect(saves.length).toBeGreaterThan(0)
  const save = saves.at(-1)!

  const resumed = tab(createLocalServer(), save)
  expect(resumed.sim.time.tick).toBe(save.tick)
  expect(units(resumed.sim).length).toBe(units(tab(createLocalServer()).sim).length)
})

test('новый мир получают все вкладки: копии сбрасываются, а не смешивают старое с новым', () => {
  const server = createLocalServer()
  const first = tab(server)
  const second = tab(server)
  for (let i = 0; i < 20; i++) server.advance(TICK)
  first.sim.advance(TICK)

  first.control({ type: 'restart', options, battle })
  first.sim.advance(0)
  second.sim.advance(0)
  expect(first.sim.generation).toBe(1)
  expect(second.sim.generation).toBe(1)
  expect(second.sim.time.tick).toBe(0)
  expect(second.sim.world.size).toBe(server.host!.sim.world.size)
})

test('показательный бой идёт сам и не сохраняется', () => {
  const server = createLocalServer()
  const { sim, saves } = tab(server, null, 'battle')
  // За ходом следим по дороге, а не в конце: иная армия игрока гибнет раньше десяти секунд, и в тумане вкладка
  // к концу срока уже ничего не видит — но юниты к тому времени давно сдвинулись с места.
  const start = new Map(units(sim).map((entity) => [entity, { ...sim.world.get(entity, Position)! }] as const))
  let moved = false
  for (let i = 0; i < 10 / TICK && !moved; i++) {
    server.advance(TICK)
    sim.advance(TICK)
    for (const entity of units(sim)) {
      const from = start.get(entity)
      const now = sim.world.get(entity, Position)
      if (from && now && (now.x !== from.x || now.y !== from.y)) moved = true
    }
  }
  expect(moved).toBe(true)
  expect(saves.length).toBe(0)
})

test('уходящая вкладка получает последнее сохранение, а без вкладок мир стоит', () => {
  const server = createLocalServer()
  const { saves, control } = tab(server)
  for (let i = 0; i < 2 / TICK; i++) server.advance(TICK)
  expect(saves.length).toBe(0)
  control({ type: 'leave' })
  expect(saves.length).toBe(1)
  expect(saves[0].tick).toBe(server.host!.sim.time.tick)

  const tick = server.host!.sim.time.tick
  for (let i = 0; i < 2 / TICK; i++) server.advance(TICK)
  expect(server.host!.sim.time.tick).toBe(tick)
  // Вернувшаяся вкладка застаёт мир там, где его оставили, и он идёт дальше.
  const back = tab(server)
  expect(back.sim.time.tick).toBe(tick)
  for (let i = 0; i < 10; i++) server.advance(TICK)
  expect(server.host!.sim.time.tick).toBeGreaterThan(tick)
})

test('вошедший в слот без игроков получает мир из своего сохранения, а не оставшийся в воркере; reload подменяет мир играющим', () => {
  const server = createLocalServer()
  const first = tab(server)
  for (let i = 0; i < 10; i++) server.advance(TICK)
  first.control({ type: 'leave' })
  const edited = first.saves[0]
  // Сохранение поправили в редакторе: второй игрок с кредитами.
  const sim = createSim(edited)
  addCredits(sim, 7, 500)
  const save = sim.save()
  const back = tab(server, save)
  expect(creditsOf(server.host!.sim, 7)).toBe(500)
  expect(back.sim.time.tick).toBe(save.tick)

  addCredits(sim, 7, 100)
  back.control({ type: 'reload', save: sim.save() })
  expect(creditsOf(server.host!.sim, 7)).toBe(600)
})

test('сохранение и уход в тот же тик включают только что принятый приказ', () => {
  for (const type of ['save', 'leave'] as const) {
    const server = createLocalServer()
    const { sim, saves, control } = tab(server)
    const [unit] = units(sim)
    sim.send({ type: 'scuttle', units: [unit] })
    control({ type })
    server.advance(TICK)
    expect(saves).toHaveLength(1)
    expect(saves[0].world.entities.some(([id]) => id === unit)).toBe(false)
  }
})

test.each(['leave', 'suspend'] as const)('при %s из двух вкладок снимок ждёт приказа и ближайшего тика общей партии', type => {
  const server = createLocalServer()
  const first = tab(server)
  const other = tab(server)
  const [unit] = units(first.sim)
  first.sim.send({ type: 'scuttle', units: [unit] })
  first.control({ type: 'save' })
  first.control({ type })
  const tick = server.host!.sim.time.tick
  expect(tick).toBe(0)
  if (type === 'suspend') first.control({ type: 'resume', sequence: 1, requested: true })
  server.advance(TICK)
  const saved = first.saves.at(-1)!
  expect(saved.world.entities.some(([id]) => id === unit)).toBe(false)
  expect(saved.tick).toBe(tick + 1)
  expect(first.lastNotice?.requested).toBe(true)
  expect(first.closed).toBe(type === 'leave')
  if (type === 'suspend') expect(other.saves.at(-1)!.tick).toBe(saved.tick)
})

test('если обе вкладки ушли до тика, обеим приходит один завершающий снимок до закрытия их портов', () => {
  const server = createLocalServer()
  const first = tab(server)
  const last = tab(server)
  const [unit] = units(first.sim)
  first.sim.send({ type: 'scuttle', units: [unit] })
  first.control({ type: 'leave' })
  last.control({ type: 'leave' })
  expect(first.saves).toHaveLength(1)
  expect(last.saves).toHaveLength(1)
  expect(first.lastNotice?.revision).toEqual(last.lastNotice!.revision)
  expect(first.saves[0].tick).toBe(1)
  expect(first.saves[0].world.entities.some(([id]) => id === unit)).toBe(false)
  expect(first.closed && last.closed).toBe(true)
})

test('BFCache останавливает одиночную игру после последнего приказа и продолжает её с того же тика', () => {
  const server = createLocalServer()
  const first = tab(server)
  const [unit] = units(first.sim)
  first.sim.send({ type: 'scuttle', units: [unit] })
  first.control({ type: 'suspend' })
  first.control({ type: 'suspend' })
  expect(server.host!.peers).toBe(0)
  expect(first.saves).toHaveLength(1)
  const save = first.saves[0]
  expect(save.world.entities.some(([id]) => id === unit)).toBe(false)
  for (let n = 0; n < 100; n++) server.advance(TICK)
  expect(server.host!.sim.time.tick).toBe(save.tick)
  first.control({ type: 'resume', sequence: 1 })
  first.control({ type: 'resume', sequence: 1 })
  expect(server.host!.peers).toBe(1)
  first.sim.advance(0)
  expect(first.sim.time.tick).toBe(save.tick)
  expect(units(first.sim)).not.toContain(unit)
})

test('вкладка в BFCache освобождает peer, активная пишет сохранение, возврат получает изменения за время отсутствия', () => {
  const server = createLocalServer()
  const first = tab(server)
  const other = tab(server)
  const received = first.received
  first.control({ type: 'save' })
  first.control({ type: 'suspend' })
  expect(server.host!.peers).toBe(1)
  server.advance(TICK)
  expect(other.saves).toHaveLength(1)
  const [unit] = units(other.sim)
  other.sim.send({ type: 'scuttle', units: [unit] })
  for (let n = 0; n < 120; n++) server.advance(TICK)
  expect(other.saves).toHaveLength(2)
  expect(first.received).toBe(received)
  first.control({ type: 'resume', sequence: 1 })
  first.sim.advance(0)
  expect(units(first.sim)).not.toContain(unit)
  expect(server.host!.peers).toBe(2)
  first.control({ type: 'suspend' })
  other.control({ type: 'leave' })
  expect(server.host!.peers).toBe(0)
})

test('новая вкладка со старым файлом продолжает приостановленный мир, а явная правка редактора применяется', () => {
  const server = createLocalServer()
  const first = tab(server)
  const old = server.host!.sim.save()
  const [unit] = units(first.sim)
  first.sim.send({ type: 'scuttle', units: [unit] })
  first.control({ type: 'suspend' })
  const next = tab(server, old)
  expect(units(next.sim)).not.toContain(unit)
  next.control({ type: 'suspend' })
  first.control({ type: 'reload', save: old })
  first.control({ type: 'resume', sequence: 1 })
  first.sim.advance(0)
  expect(units(first.sim)).toContain(unit)
})

test.each([0, 1])('закрытие приостановленной вкладки %i учитывает остальные вкладки слота', closing => {
  const server = createLocalServer()
  const first = tab(server)
  const saved = server.host!.sim.save()
  const second = tab(server)
  const [unit] = units(first.sim)
  first.sim.send({ type: 'scuttle', units: [unit] })
  first.control({ type: 'suspend' })
  second.control({ type: 'suspend' })
  expect(server.host!.sim.world.has(unit, Unit)).toBe(false)
  const suspended = [first, second]
  suspended[closing].control({ type: 'leave' })
  const visiting = tab(server, saved)
  expect(units(visiting.sim)).not.toContain(unit)
  visiting.control({ type: 'suspend' })
  visiting.control({ type: 'leave' })
  suspended[1 - closing].control({ type: 'leave' })
  const next = tab(server, saved)
  expect(units(next.sim)).toContain(unit)
})
