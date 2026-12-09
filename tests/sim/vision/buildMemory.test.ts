import { expect, test } from 'bun:test'
import { DEFAULT_CONFIG } from '@kharos/engine/terrain'
import { createSim } from '@kharos/sim'
import { Building, Health, Owner, Position, Site, Unit } from '@kharos/sim/components'
import { observeBuildings } from '@kharos/sim/vision'

test('наблюдение сохраняет только открытые поля здания и отличает смену владельца от сноса', () => {
  const sim = createSim({ generator: { ...DEFAULT_CONFIG, blank: true }, size: 64 })
  try {
    const { world } = sim
    world.spawn(Owner({ player: 1 }), Unit({ type: 'infantry' }), Position)
    // Здание пересекает сразу четыре ячейки. Его нельзя учесть несколько раз вместо других наблюдений.
    const base = world.spawn(Position({ x: -1, y: -1 }), Building({ type: 'generator' }), Owner({ player: 2 }), Health, Site)
    const lost = world.spawn(Position({ x: 3 }), Building({ type: 'pipe' }), Owner({ player: 2 }))
    const taken = world.spawn(Position({ x: -3 }), Building({ type: 'pipe' }), Owner({ player: 2 }))
    const observe = () => {
      observeBuildings(sim, 1)
      return sim.buildMemory.known.get(1)!
    }
    const first = observe().get(base)!
    expect(observe().size).toBe(3)
    world.set(base, Health, { hit: 4, regen: 0.1 })
    expect(observe().get(base)).toBe(first)
    world.set(base, Health, { value: 0.7 })
    expect(observe().get(base)?.Health).toEqual({ value: 0.7, max: 1 })
    world.set(base, Health, { max: 0.8 })
    expect(observe().get(base)?.Health).toEqual({ value: 0.7, max: 0.8 })
    for (const change of [{ progress: 0.4 }, { demolish: true }, { undo: true }]) {
      world.set(base, Site, change)
      expect(observe().get(base)?.Site).toMatchObject(change)
    }
    for (const change of [{ level: 2 }, { phase: 3 }]) {
      world.set(base, Building, change)
      expect(observe().get(base)?.Building).toMatchObject(change)
    }
    world.set(base, Owner, { player: 3 })
    const next = observe().get(base)!
    expect(next.Owner).toEqual({ player: 3 })
    expect(first.Health).toEqual({ value: 1, max: 1 })
    world.remove(base, Site)
    world.set(taken, Owner, { player: 1 })
    world.destroy(lost)
    const remaining = observe()
    expect([...remaining.keys()]).toEqual([base])
    expect(remaining.get(base)?.Site).toBeUndefined()
    expect(next.Site?.progress).toBe(0.4)
  } finally { sim.destroy() }
})
