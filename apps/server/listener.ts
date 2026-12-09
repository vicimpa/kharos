import { createHash, timingSafeEqual } from 'node:crypto'
import type { ServerWebSocket } from 'bun'
import { NoStartingSite, type Host, type Peer } from '@kharos/session/host'
import { clientAddress, createGate, type ConnectLimits } from './limits'
import { hostText } from '@kharos/i18n/messages'
import { textOf } from '@kharos/i18n/catalog'
import { PROTOCOL_VERSION, type ServerMessage } from '@kharos/session/protocol'
import type { Certificate } from './tls'

interface SocketData {
  id?: string
  name?: string
  password: string
  version: number
  address: string
  peer?: Peer
}

type Refusal = Extract<ServerMessage, { type: 'refused' }>

function refuse(socket: ServerWebSocket<SocketData>, cause: string, message: Refusal) {
  socket.send(JSON.stringify(message))
  socket.close(1008, cause)
}

const digest = (text: string) => createHash('sha256').update(text).digest()

export function createListener(
  host: Host, port: number, limits: ConnectLimits, password: string, isStopping: () => boolean,
  hostname?: string, log: (line: string) => void = console.log,
) {
  const gate = createGate(limits)
  const expectedPassword = password ? digest(password) : undefined

  return (certificate?: Certificate) => Bun.serve<SocketData>({
    port, hostname,
    tls: certificate,
    fetch(request, server) {
      if (isStopping()) return new Response('Kharos: сервер останавливается\n', { status: 503 })
      const address = clientAddress(server.requestIP(request)?.address, request.headers.get('x-forwarded-for'))
      if (!gate.admit(address)) return new Response('Kharos: слишком много подключений с вашего адреса\n', { status: 429 })

      const query = new URL(request.url).searchParams
      const data: SocketData = {
        id: query.get('id') ?? undefined,
        name: query.get('name') ?? undefined,
        password: query.get('password') ?? '',
        version: Number(query.get('version')) || 0,
        address,
      }
      if (server.upgrade(request, { data })) return
      return new Response('Kharos: сюда подключаются по WebSocket\n', { status: 426 })
    },
    websocket: {
      perMessageDeflate: true,
      maxPayloadLength: 256 * 1024,
      open(socket) {
        const { address, version, id, name, password } = socket.data
        gate.opened(address)
        if (version !== PROTOCOL_VERSION) {
          const reason = hostText(version < PROTOCOL_VERSION ? 'versionOld' : 'versionNew', { server: PROTOCOL_VERSION, client: version })
          refuse(socket, 'version', { type: 'refused', reason })
          log(`× клиент версии ${version}`)
          return
        }
        if (expectedPassword && !timingSafeEqual(digest(password), expectedPassword)) {
          const reason = hostText(password ? 'wrongPassword' : 'passwordNeeded')
          refuse(socket, 'password', { type: 'refused', reason, password: true })
          log(`× ${textOf(reason).toLowerCase()}`)
          return
        }
        if (!host.knows(id) && !gate.newcomer(address)) {
          refuse(socket, 'newcomers', { type: 'refused', reason: hostText('tooManyNewcomers') })
          log(`× слишком много новых игроков с ${address}`)
          return
        }
        try {
          socket.data.peer = host.join(text => socket.send(text), id, name, () => socket.close(1000, 'kick'))
        } catch (error) {
          if (!(error instanceof NoStartingSite)) throw error
          refuse(socket, 'no starting site', { type: 'refused', reason: hostText('noStartingSite') })
          return
        }
        log(`+ игрок ${socket.data.peer.player} ${name ?? ''}`)
      },
      message(socket, text) {
        if (!isStopping() && typeof text === 'string') socket.data.peer?.receive(text)
      },
      close(socket) {
        const { address, peer } = socket.data
        gate.closed(address)
        if (!peer) return
        peer.leave()
        log(`- игрок ${peer.player}`)
      },
    },
  })
}
