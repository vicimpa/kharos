import type { RowWorker } from '@kharos/engine/ecs'
import { TICKS_PER_SECOND } from '@kharos/sim'
import { createLocalServer, type LocalPort } from '@kharos/session/local'

/**
 * Воркер локальной игры. Общий (SharedWorker) — один на все вкладки игры, и они видят один мир; где общих нет,
 * его запускают обычным воркером, и тогда вкладка с ним одна.
 */
const count = Number(import.meta.env.VITE_KHAROS_SIM_WORKERS ?? 0)
const server = createLocalServer({
  rows: count && self.crossOriginIsolated && typeof Worker !== 'undefined' ? {
    count,
    spawn: spawnWorker,
    onError: error => console.warn('Симуляция продолжится в одном потоке', error),
  } : undefined,
})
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

// Запуск вложенного воркера в Chromium требует возврата в цикл событий родителя.
function spawnWorker(): RowWorker {
  const worker = new Worker(new URL('./rows.worker.ts', import.meta.url), { type: 'module' })
  let ready = false
  let failed = false
  worker.onmessage = event => { ready = event.data === 'ready' }
  worker.onerror = event => {
    event.preventDefault()
    failed = true
  }
  return {
    get ready() {
      if (failed) throw new Error('Воркер симуляции остановлен')
      return ready
    },
    postMessage: job => worker.postMessage(job),
    terminate: () => worker.terminate(),
  }
}
