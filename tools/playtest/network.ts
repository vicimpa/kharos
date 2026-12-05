import { createListener } from '@kharos/server/listener'
import { DEFAULT_LIMITS } from '@kharos/server/limits'
import { createHost, type HostOptions, type HostSave } from '@kharos/session/host'
import { decodeServer, PROTOCOL_VERSION, type ClientMessage } from '@kharos/session/protocol'
import { createReplica, type Replica } from '@kharos/session/replica'
import type { Sim } from '@kharos/sim'
import type { PlayerCommand } from '@kharos/sim/orders'

export async function until(description: string, ready: () => boolean) {
  const end = performance.now() + 5000
  while (!ready()) {
    if (performance.now() >= end) throw new Error(description)
    await Bun.sleep(2)
  }
}

export function network(sim: Sim, saved?: Omit<HostSave, 'sim'>, options: HostOptions = {}) {
  const queued = new Map<number, number>()
  const host = createHost(sim, undefined, saved, {
    budget: { bytes: 256 * 1024 },
    ...options,
    onCommand(player, command) {
      queued.set(player, (queued.get(player) ?? 0) + 1)
      options.onCommand?.(player, command)
    },
  })
  const listener = createListener(host, 0, DEFAULT_LIMITS, '', () => false, '127.0.0.1')()
  const clients = new Set<{ replica: Replica; failure: () => Error | undefined }>()
  let receivedBytes = 0
  return {
    host,
    get receivedBytes() { return receivedBytes },
    async join(name: string, token?: string) {
      const query = new URLSearchParams({ name, version: String(PROTOCOL_VERSION) })
      if (token) query.set('id', token)
      const socket = new WebSocket(`ws://127.0.0.1:${listener.port}/?${query}`)
      socket.binaryType = 'arraybuffer'
      let replica: Replica | undefined
      let player = 0
      let id = ''
      let failure: Error | undefined
      socket.addEventListener('error', () => { failure = new Error(`${name}: WebSocket закрылся с ошибкой`) })
      socket.addEventListener('close', ({ code }) => { failure ??= new Error(`${name}: WebSocket закрыт (${code})`) })
      socket.addEventListener('message', ({ data }) => {
        try {
          receivedBytes += typeof data === 'string' ? Buffer.byteLength(data) : data.byteLength
          const message = decodeServer(data)
          if (message.type === 'refused') throw new Error(JSON.stringify(message.reason))
          if (replica) replica.receive(message)
          else if (message.type === 'welcome') {
            player = message.player
            id = message.id ?? ''
            replica = createReplica(message, text => socket.send(text), () => socket.close())
          } else throw new Error(`${name}: нет приветствия`)
        } catch (reason) {
          failure = reason instanceof Error ? reason : new Error(String(reason))
        }
      })
      try {
        await until(`${name}: нет приветствия`, () => !!replica || !!failure)
        if (failure) throw failure
        const local = replica!
        const client = { replica: local, failure: () => failure }
        clients.add(client)
        return {
          name, player, id, replica: local,
          message(message: ClientMessage) { socket.send(JSON.stringify(message)) },
          async command(command: PlayerCommand) {
            const before = queued.get(player)
            socket.send(JSON.stringify({ type: 'command', command } satisfies ClientMessage))
            await until(`${name}: хост не принял ${command.type}`, () => queued.get(player) !== before || !!failure)
            if (failure) throw failure
          },
          async leave() {
            const closed = new Promise<void>(resolve => socket.addEventListener('close', () => resolve(), { once: true }))
            clients.delete(client)
            local.destroy()
            await closed
          },
        }
      } catch (error) {
        socket.close()
        throw error
      }
    },
    async advance(ticks: number, observeTick?: (ms: number) => void) {
      for (let i = 0; i < ticks; i++) {
        const start = observeTick ? performance.now() : 0
        host.advance(sim.time.step)
        observeTick?.(performance.now() - start)
        if (i % 16 === 15) {
          await Bun.sleep(0)
          for (const { replica } of clients) replica.advance(0)
        }
      }
      const tick = sim.time.tick
      await until(`Реплики не получили тик ${tick}`, () => {
        for (const client of clients) {
          const error = client.failure()
          if (error) throw error
          client.replica.advance(0)
        }
        return [...clients].every(({ replica }) => replica.time.tick === tick)
      })
    },
    async close() {
      for (const { replica } of clients) replica.destroy()
      await listener.stop(true)
      sim.destroy()
    },
  }
}
