import { expect, spyOn, test } from 'bun:test'
import { createHash } from 'node:crypto'
import { World } from '@kharos/ecs'
import { Beam, Building, Position, Unit } from '@kharos/sim-ts/components'
import { combatSprites, drawShip } from '@kharos/client/game/combatArt'
import { transportBeams } from '@kharos/client/game/combatPass'
import { TEAMS } from '@kharos/client/game/units/unitArt'
import { packAtlas } from '@kharos/client/render/atlas'

test('кадры взрывов, дыма и отложенный рисунок корабля сохраняют пиксели и порядок', () => {
  const sprites = combatSprites()
  const atlas = packAtlas(sprites)
  expect(sprites).toHaveLength(11)
  const atlasHash = createHash('sha256').update(JSON.stringify(atlas.frames)).update(atlas.data)
  expect(atlasHash.digest('hex')).toBe('0fed7afd6ba0e1670af50a5fa528167d710a75db502082c8f88e489031bc52b1')
  const shipHash = createHash('sha256')
  for (const team of Object.values(TEAMS)) {
    for (let direction = 0; direction < 16; direction++) shipHash.update(drawShip(team, direction * Math.PI / 8).data)
  }
  expect(shipHash.digest('hex')).toBe('96994a659109b3dc7e4a51345b92b4127a3d64bcae6691862b9e4915e2e0c429')
})

test('транспортные лучи используют позицию кадра, края прямоугольных зданий и порядок связей', () => {
  const world = new World()
  const truck = world.spawn(Position({ x: 4, y: 8 }), Unit({ type: 'truck', prevX: 0, prevY: 0 }))
  const yard = world.spawn(Position({ x: 6, y: 3 }), Building({ type: 'metalYard' }))
  const bunker = world.spawn(Position({ x: 20, y: 9 }), Building({ type: 'ammoBunker' }))
  const point = world.spawn(Position({ x: 7.2, y: 4.2 }))
  const missing = world.spawn(Beam({ links: [{ target: truck, pulling: true, resource: 'metalOre' }] }))
  world.add(yard, Beam({ links: [
    { target: truck, pulling: false, resource: 'metal' },
    { target: bunker, pulling: true, resource: 'ammo' },
    { target: missing, pulling: false, resource: 'metal' },
    { target: point, pulling: false, resource: 'parts' },
    { target: truck, pulling: true, resource: 'fuel' },
  ] }))
  const reads = spyOn(world, 'get')
  const beams = transportBeams(world, 0.25)
  expect(beams).toEqual([
    { emitter: yard, target: truck, resource: 'metal', fromX: 6.4, fromY: 3.4, toX: 1, toY: 2 },
    { emitter: yard, target: bunker, resource: 'ammo', fromX: 20.4, fromY: 9.4, toX: 8.6, toY: 4.6 },
    { emitter: yard, target: point, resource: 'parts', fromX: 7.2, fromY: 4.2, toX: 7.2, toY: 4.2 },
    { emitter: yard, target: truck, resource: 'fuel', fromX: 1, fromY: 2, toX: 6.4, toY: 3.4 },
  ])
  for (const entity of [truck, yard, bunker, point, missing]) {
    expect(reads.mock.calls.filter(([id, component]) => id === entity && component === Position)).toHaveLength(1)
  }
  reads.mockRestore()
  expect(transportBeams(world, 0.75)[0]).toMatchObject({ fromX: 6.4, fromY: 4.6, toX: 3, toY: 6 })
})
