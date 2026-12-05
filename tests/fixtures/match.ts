import { createHost, type Host, type HostOptions, type HostSave } from '@kharos/session/host'
import { decodeServer } from '@kharos/session/protocol'
import { createReplica, type Replica } from '@kharos/session/replica'
import type { Entity } from '@kharos/engine/ecs'
import type { Sim } from '@kharos/sim'
import { Owner, Unit } from '@kharos/sim/components'
import { seeded } from './time'

/** У каждой партии свои часы ограничений чата и своя последовательность стартовых мест. */
export function testHost(sim: Sim, player?: number, saved?: Omit<HostSave, 'sim'>, options: HostOptions = {}) {
  let time = 0
  const host = createHost(sim, player, saved, { random: seeded(), now: () => time, ...options })
  return Object.assign(host, { elapse(ms: number) { time += ms } })
}

/** Подключение без сокета с настоящими кодеком и репликой. */
export function join(host: ReturnType<typeof testHost>, id?: string, name?: string) {
  let replica: Replica | undefined
  let issued: string | undefined
  const chat: string[] = []
  const peer = host.join(data => {
    const message = decodeServer(data)
    if (!replica) {
      if (message.type !== 'welcome') throw new Error('Ожидалось приветствие хоста')
      issued = message.id
      replica = createReplica(message, reply => peer.receive(reply), () => peer.leave())
    } else replica.receive(message)
    if (message.type === 'chat') for (const line of message.lines) chat.push(Array.isArray(line.text) ? line.text[0] : line.text)
  }, id, name)
  if (!replica) throw new Error('Хост не открыл партию')
  const sim: Replica = replica
  const say = (text: string) => {
    host.elapse(500)
    sim.say(text)
  }
  return { peer, sim, id: issued, player: peer.player, chat, say }
}

export const unitsOf = (sim: Pick<Replica, 'world'>, player: number) => {
  const units: Entity[] = []
  for (const [entity] of sim.world.query(Unit)) if (sim.world.get(entity, Owner)?.player === player) units.push(entity)
  return units
}

export function run(host: Host, clients: { sim: Replica }[], seconds: number) {
  const { step } = host.sim.time
  for (let i = 0; i < Math.round(seconds / step); i++) {
    host.advance(step)
    for (const { sim } of clients) sim.advance(step)
  }
}
