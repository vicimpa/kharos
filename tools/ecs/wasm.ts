import { WIDTH } from './system'
import type { Scenario } from './scenario'

export const MAX_PAGES = 32768

interface Kernel {
  newRow(): number
  reals(size: number): number
  links(size: number): number
  amounts(size: number): number
  flags(size: number): number
  data(ref: number): number
  columns(x: number, y: number, gx: number, gy: number, health: number, cargo: number, active: number): number
  grid(x: number, y: number, head: number, next: number): number
  frame(grid: number, arrivals: number): number
  advanceRange(row: number, columns: number, frame: number, from: number, to: number): number
}

export interface WasmShard {
  module: WebAssembly.Module
  memory: WebAssembly.Memory
  row: number
  columns: number
  frame: number
}

function instantiate(module: WebAssembly.Module, memory: WebAssembly.Memory) {
  const abort = (_msg: number, _file: number, line: number, column: number) => {
    throw new Error(`Остановка ядра AssemblyScript, строка ${line}, столбец ${column}`)
  }
  return new WebAssembly.Instance(module, { env: { memory, abort } }).exports as unknown as Kernel
}

export function wasmScan(shard: WasmShard, from: number, to: number) {
  const kernel = instantiate(shard.module, shard.memory)
  return () => kernel.advanceRange(shard.row, shard.columns, shard.frame, from, to)
}

export function createWasm(size: number, scenario: Scenario, bytes: ArrayBuffer) {
  const module = new WebAssembly.Module(bytes)
  const memory = new WebAssembly.Memory({ initial: 1, maximum: MAX_PAGES, shared: true })
  const kernel = instantiate(module, memory)
  const x = kernel.reals(size), y = kernel.reals(size)
  const gx = kernel.reals(size), gy = kernel.reals(size)
  const hp = kernel.reals(size), cargo = kernel.amounts(size), active = kernel.flags(size)
  const columns = kernel.columns(x, y, gx, gy, hp, cargo, active)
  const reals = (ref: number) => new Float64Array(memory.buffer, kernel.data(ref), size)
  function battleGrid() {
    const sx = kernel.reals(size), sy = kernel.reals(size)
    const head = kernel.links(WIDTH * WIDTH), next = kernel.links(size)
    return {
      ref: kernel.grid(sx, sy, head, next),
      view: { x: reals(sx), y: reals(sy), head: new Int32Array(memory.buffer, kernel.data(head), WIDTH * WIDTH),
        next: new Int32Array(memory.buffer, kernel.data(next), size) },
    }
  }
  const grid = scenario === 'battle' ? battleGrid() : null
  const arrivals = scenario === 'logistics' ? kernel.amounts(size) : 0
  const frame = kernel.frame(grid?.ref ?? 0, arrivals)
  const row = kernel.newRow()
  return {
    columns: { x: reals(x), y: reals(y), goalX: reals(gx), goalY: reals(gy), health: reals(hp),
      cargo: new Uint16Array(memory.buffer, kernel.data(cargo), size), active: new Uint8Array(memory.buffer, kernel.data(active), size) },
    frame: { grid: grid?.view ?? null, arrivals: arrivals ? new Uint16Array(memory.buffer, kernel.data(arrivals), size) : null },
    advance: () => kernel.advanceRange(row, columns, frame, 0, size),
    shard: (): WasmShard => ({ module, memory, columns, frame, row: kernel.newRow() }),
  }
}
