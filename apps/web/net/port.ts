import { TICKS_PER_SECOND } from '@kharos/sim/sim'
import { createLocalServer, type LocalPort } from '@kharos/session/local'

/**
 * Порт к хосту локальной игры слота name: общий воркер, если браузер их умеет, — тогда все вкладки с одним name
 * играют в один мир; нет — обычный; нет и его (нативная оболочка) — хост в том же потоке.
 */
export function openLocalTransport(name: string, failed: (detail?: string) => void): { port: LocalPort; close(): void } {
  const report = (event: Event) => {
    event.preventDefault()
    failed(event instanceof ErrorEvent ? event.message : undefined)
  }
  if (typeof SharedWorker !== 'undefined') {
    const worker = new SharedWorker(new URL('./local.worker.ts', import.meta.url), { type: 'module', name })
    worker.addEventListener('error', report)
    worker.port.addEventListener('messageerror', report)
    return { port: worker.port as unknown as LocalPort, close: () => worker.port.close() }
  }
  if (typeof Worker !== 'undefined') {
    const worker = new Worker(new URL('./local.worker.ts', import.meta.url), { type: 'module', name })
    worker.addEventListener('error', report)
    worker.addEventListener('messageerror', report)
    return { port: worker as unknown as LocalPort, close: () => worker.terminate() }
  }
  return inProcess(failed)
}

/** Общий воркер слота name для разовой посылки, если браузер умеет общие воркеры; иначе undefined. Порт закрывает тот, кто взял. */
export function sharedLocalPort(name: string): MessagePort | undefined {
  if (typeof SharedWorker === 'undefined') return undefined
  return new SharedWorker(new URL('./local.worker.ts', import.meta.url), { type: 'module', name }).port
}

/**
 * Хост локальной игры в том же потоке — когда воркеров нет (нативная оболочка): тот же хост, что в воркере, а вкладка
 * говорит с ним парой портов, как через postMessage: посылка доходит следующей задачей и копией, а не тем же массивом.
 */
function inProcess(failed: (detail?: string) => void) {
  let closed = false
  const report = (reason: unknown) => failed(reason instanceof Error ? reason.message : String(reason))
  const deliver = (port: LocalPort, data: unknown) => {
    if (closed) return
    const copy = structuredClone(data)
    setTimeout(() => {
      if (closed) return
      try {
        port.onmessage?.({ data: copy })
      } catch (reason) {
        report(reason)
      }
    }, 0)
  }
  const tab: LocalPort = { onmessage: null, postMessage: (data) => deliver(host, data) }
  const host: LocalPort = { onmessage: null, postMessage: (data) => deliver(tab, data) }
  const server = createLocalServer()
  // В одном потоке хост измеряет прошедшее время по часам вкладки.
  let last = performance.now()
  const timer = setInterval(() => {
    const now = performance.now()
    try {
      server.advance((now - last) / 1000)
      last = now
    } catch (reason) {
      clearInterval(timer)
      report(reason)
    }
  }, 1000 / TICKS_PER_SECOND)
  server.connect(host, () => clearInterval(timer))
  return { port: tab, close() { closed = true; clearInterval(timer) } }
}
