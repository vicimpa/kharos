import { parentPort, workerData } from 'node:worker_threads'
import { columnScan } from './columns'
import { Motion, advanceRange } from './system'
import { wasmScan } from './wasm'
import { COUNTS, DONE, EPOCH, type Shard } from './parallel'

const shard: Shard = workerData
if (!parentPort || !shard) throw new Error('Воркер стенда запускается из parallel.ts')
const port = parentPort
const { barrier, columns, frame, from, to, index, control } = shard
function bindRange() {
  if (typeof shard.backend === 'object') return wasmScan(shard.backend, from, to)
  if (shard.backend === 'batch') {
    const row = new Motion()
    return () => advanceRange(row, columns, frame, from, to)
  }
  const scan = columnScan(columns, from, to)
  return () => scan(frame)
}
const advance = bindRange()
if (barrier === 'message') {
  port.on('message', (epoch: number) => {
    if (Atomics.load(control, EPOCH) !== epoch) throw new Error('Воркер получил устаревший тик')
    Atomics.store(control, COUNTS + index, advance())
    port.postMessage('done')
  })
  port.postMessage('ready')
} else {
  let epoch = 0
  port.postMessage('ready')
  for (;;) {
    Atomics.wait(control, EPOCH, epoch)
    const next = Atomics.load(control, EPOCH)
    if (next === -1) break
    // Уведомление могло прийти после того, как этот воркер уже обработал опубликованный тик.
    if (next === epoch) continue
    epoch = next
    Atomics.store(control, COUNTS + index, advance())
    // Все пишут в свои строки. Счётчик публикует завершение перед чтением общего результата.
    if (Atomics.add(control, DONE, 1) + 1 === control.length - COUNTS) Atomics.notify(control, DONE)
  }
}
