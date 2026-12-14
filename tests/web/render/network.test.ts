import { expect, test } from 'bun:test'
import { placeBuilding } from '@kharos/sim/base'
import { Inventory, Owner, Position, Site } from '@kharos/sim/components'
import { networkMarks, selectedNetworks } from '@kharos/web/render/overlays/network'
import { blankWorld } from '../../fixtures/world'

test('подсветка ведёт по трубе до стены склада, захватывает соседний склад и гаснет при обрыве', () => {
  const sim = blankWorld()
  try {
    const { world } = sim
    const base = placeBuilding(world, 'command', -3, 0, 1)
    const pipe = placeBuilding(world, 'pipe', 0, 2, 1)
    const link = placeBuilding(world, 'pipe', 1, 2, 1)
    const store = placeBuilding(world, 'metalYard', 2, 1, 1)
    const neighbour = placeBuilding(world, 'metalYard', 5, 1, 1)
    const isolated = placeBuilding(world, 'generator', 2, -1, 1)
    const foreign = placeBuilding(world, 'metalYard', 9, 1, 2)
    const site = world.spawn(Position({ x: 0, y: 3 }), Site({ type: 'lab' }), Owner({ player: 1 }), Inventory())
    const scene = { sim, player: 1, selection: new Set([base, pipe, foreign]) }
    const marks = () => {
      const networks = [...selectedNetworks(scene)]
      expect(networks).toHaveLength(1)
      return networkMarks(world, networks[0])
    }
    const before = marks()
    expect(marks()).toBe(before)
    expect(new Set(before.buildings)).toEqual(new Set([base, store, neighbour, site]))
    expect(before.buildings).not.toContain(isolated)
    expect(before.pipes).toContainEqual({ x: 1.5, y: 2.5, endX: 2, endY: 2.5 })
    expect(before.pipes).toContainEqual({ x: 0.5, y: 2.5, endX: 0.5, endY: 3 })
    world.destroy(link)
    expect(marks().buildings).not.toContain(store)
    expect(marks().buildings).not.toContain(neighbour)
    placeBuilding(world, 'pipe', 1, 2, 1)
    expect(marks().buildings).toContain(store)
  } finally { sim.destroy() }
})

test('подземная связь видна по колодцам, сплошная линия над землёй заканчивается у входа', () => {
  const sim = blankWorld()
  try {
    const { world } = sim
    const a = placeBuilding(world, 'well', 0, 0, 1)
    const b = placeBuilding(world, 'well', 5, 0, 1)
    const port = placeBuilding(world, 'spaceport', 6, 0, 1)
    const [zone] = selectedNetworks({ sim, player: 1, selection: new Set([port]) })
    const { buildings, pipes } = networkMarks(world, zone)
    expect(new Set(buildings)).toEqual(new Set([port, a, b]))
    expect(pipes).toEqual([{ x: 5.5, y: 0.5, endX: 6, endY: 0.5 }])
  } finally { sim.destroy() }
})
