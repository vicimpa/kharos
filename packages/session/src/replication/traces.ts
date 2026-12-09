import { tileKey } from '@kharos/engine/terrain'
import type { Sim } from '@kharos/sim'
import { TRACE_CELL, type Trace, traceCell } from '@kharos/sim/terrain'
import type { Recipient } from './map'

// Индекс у границы обзора общий для всех вкладок. Симуляция дописывает следы в конец
// списка ячейки. При истечении следа список заменяется вместе с его индексом.
const byTile = new WeakMap<readonly Trace[], { length: number; tiles: Map<number, Trace[]> }>()

function onTile(list: readonly Trace[], x: number, y: number) {
  if (!list.length) return
  let index = byTile.get(list)
  if (!index) byTile.set(list, index = { length: 0, tiles: new Map() })
  while (index.length < list.length) {
    const trace = list[index.length++]
    const key = tileKey(Math.floor(trace.x), Math.floor(trace.y))
    const group = index.tiles.get(key)
    if (group) group.push(trace)
    else index.tiles.set(key, [trace])
  }
  return index.tiles.get(tileKey(x, y))
}

/** История одной вкладки. При новом снимке мира вся история начинается заново. */
export function createTraceHistory() {
  const known = new WeakSet<Trace>()
  const pending = new Map<number, { source: readonly Trace[]; items: Trace[] }>()
  let previous: ReadonlySet<number> | undefined
  let through = 0

  return (sim: Sim, peer: Recipient, revision: number | undefined, sweep: boolean, most: number, near: (x: number, y: number) => boolean) => {
    const { player } = peer
    const editor = peer.mode === 'editor'
    const sees = editor ? () => true : sim.vision.seer(player)
    const changed = !editor && sim.options.fog !== false && revision !== sim.vision.field(player).changed
    const fresh = sim.traces.fresh()
    const first = fresh[0]?.id ?? Infinity
    const last = fresh.at(-1)?.id ?? -1
    const found: Trace[] = []
    let deferred: Trace[] | undefined
    const check = (trace: Trace) => {
      // Колею последнего тика в своём обзоре клиент кладёт сам.
      if (trace.kind === 'track' && trace.id >= first && trace.id <= last) {
        if (sees(trace.x, trace.y)) known.add(trace)
        return
      }
      if (known.has(trace)) {
        if (changed && !sees(trace.x, trace.y)) known.delete(trace)
        return
      }
      if (!sees(trace.x, trace.y)) return
      if (found.length >= (near(trace.x, trace.y) ? most : most / 2)) {
        ;(deferred ??= []).push(trace)
        return
      }
      found.push(trace)
      known.add(trace)
    }

    // Между обходами не двигаем отметку. Следующий подберёт пропущенные тики и всё, что не вошло в бюджет.
    if (!sweep && !changed) {
      for (const trace of fresh) check(trace)
      return found
    }

    // При изменении обзора старые следы интересны только там, где открылись или скрылись тайлы.
    // Если пропущена ревизия, заново просматриваем все видимые ячейки.
    const cells = editor ? undefined : sim.vision.seenCells(player, TRACE_CELL)
    const revealed = new Map<number, Trace[]>()
    const revisit = (x: number, y: number) => {
      const cell = traceCell(x, y)
      if (!cells?.has(cell)) return
      const group = onTile(sim.traces.inCell(cell), x, y)
      if (!group) return
      const visible = sees(x, y)
      for (const trace of group) {
        if (trace.id > through) break
        if (!visible) known.delete(trace)
        else {
          let items = revealed.get(cell)
          if (!items) revealed.set(cell, items = [])
          items.push(trace)
        }
      }
    }
    const full = changed && (revision === undefined || !sim.vision.changedTiles(player, revision, revisit))
    const inspect = (cell: number, list: readonly Trace[]) => {
      deferred = undefined
      const waiting = pending.get(cell)
      if (!list.length) {
        if (waiting) pending.delete(cell)
        return
      }
      let start = 0
      // В заменённом списке старые отложенные следы могли истечь. Берём только живые.
      if (!full && (!waiting || waiting.source === list)) {
        const opened = revealed.get(cell)
        if (opened) {
          if (waiting) for (const trace of waiting.items) opened.push(trace)
          opened.sort((a, b) => a.id - b.id)
        }
        const earlier = opened ?? waiting?.items
        if (earlier) for (const trace of earlier) check(trace)
        start = list.length
        while (start && list[start - 1].id > through) start--
      }
      for (let i = start; i < list.length; i++) check(list[i])
      if (deferred) pending.set(cell, { source: list, items: deferred })
      else if (waiting) pending.delete(cell)
    }
    if (cells) {
      for (const cell of cells) inspect(cell, sim.traces.inCell(cell))
      if (changed && previous) for (const cell of previous) {
        if (cells.has(cell)) continue
        pending.delete(cell)
        for (const trace of sim.traces.inCell(cell)) known.delete(trace)
      }
      previous = cells
    } else inspect(0, sim.traces.all())
    through = sim.traces.all().at(-1)?.id ?? 0
    return found
  }
}
