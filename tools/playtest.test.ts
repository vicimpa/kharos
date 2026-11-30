import { expect, test } from 'bun:test'

function play(requests: object[]) {
  const result = Bun.spawnSync([process.execPath, 'tools/playtest.ts', '1337'], {
    stdin: Buffer.from(requests.map(request => JSON.stringify(request)).join('\n')),
    timeout: 15_000,
  })
  expect(result.stderr.toString()).toBe('')
  expect(result.exitCode).toBe(0)
  return result.stdout.toString().trim().split('\n').map(line => JSON.parse(line))
}

test('игровой интерфейс проводит приказ через хост и читает результат из реплики', () => {
  const [before] = play([{ op: 'observe' }])
  const mcv = before.entities.find((entity: { type: string }) => entity.type === 'mcv')
  expect(mcv.owner).toBe(before.player)
  const [sent, after] = play([
    { op: 'command', command: { type: 'deploy', unit: mcv.id }, ticks: 200 },
    { op: 'observe' },
  ])
  expect(sent.tick).toBe(before.tick + 200)
  expect(after.entities.some((entity: { type: string }) => entity.type === 'command')).toBe(true)
})

test('игровой интерфейс сохраняет туман и не выдаёт карту неизвестных тайлов', () => {
  const [map, refused, after] = play([
    { op: 'map', x: -250, y: -250, width: 2, height: 2 },
    { op: 'wait', ticks: -1 },
    { op: 'observe' },
  ])
  expect(map.rows).toEqual(['??', '??'])
  expect(refused.error).toContain('ticks')
  expect(after.tick).toBe(map.tick)
})
