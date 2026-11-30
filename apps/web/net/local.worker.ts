import { TICKS_PER_SECOND } from '@kharos/sim/sim'
import { createLocalServer, type LocalPort } from '@kharos/session/local'

/**
 * Воркер локальной игры. Общий (SharedWorker) — один на все вкладки игры, и они видят один мир; где общих нет,
 * его запускают обычным воркером, и тогда вкладка с ним одна.
 */
const server = createLocalServer()
const scope = self as unknown as LocalPort & { close(): void; onconnect?: ((event: { ports: MessagePort[] }) => void) | null }

if ('onconnect' in scope) {
  scope.onconnect = ({ ports: [port] }) => server.connect(port as unknown as LocalPort, () => port.close())
} else {
  // Отдельный воркер обслуживает одну вкладку. После отправки последнего сохранения он может завершиться.
  server.connect(scope, () => scope.close())
}

let last = performance.now()
setInterval(() => {
  const now = performance.now()
  server.advance((now - last) / 1000)
  last = now
}, 1000 / TICKS_PER_SECOND)
