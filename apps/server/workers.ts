import type { WorkerPoolOptions } from '@kharos/engine/ecs'

export function serverWorkers(count: number): WorkerPoolOptions {
  return {
    count,
    spawn: () => new Worker(new URL('./rows.worker.ts', import.meta.url)),
    onError: error => console.warn('Симуляция продолжится в одном потоке', error),
  }
}

export function configuredWorkers() {
  const count = Number(process.env.KHAROS_SIM_WORKERS ?? 0)
  return count === 0 ? undefined : serverWorkers(count)
}
