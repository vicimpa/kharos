import { expect, test } from 'bun:test'
import { resolve } from 'node:path'
import type { Economy } from '@kharos/sim/economy'

/** Проверяем те же команды и ответы реплики, которые видит человек в терминале. */
function replay(name: string, seed: number, preset = 'start') {
  const root = resolve(import.meta.dir, '../..')
  const result = Bun.spawnSync([process.execPath, 'tools/playtest.ts', String(seed), preset], {
    cwd: root, stdin: Bun.file(resolve(root, 'docs/playtests', name + '.jsonl')),
  })
  expect(result.stderr.toString()).toBe('')
  expect(result.exitCode).toBe(0)
  return result.stdout.toString().trim().split('\n').map(line => JSON.parse(line))
}

test('одну партию топлива нельзя продать дважды через разные космопорты', () => {
  const replies = replay('competing-sales', 1337, 'sandbox')
  expect(replies.some(reply => reply.error)).toBe(false)
  const beforeClose = replies.slice(0, replies.findIndex(reply => reply.sent === 'closeSale'))
  const [tank, empty, first, second] = beforeClose.filter(reply => reply.components)
  expect(tank.components.Inventory.items.fuel).toBe(30)
  expect(empty.components.Inventory.items.fuel).toBe(0)
  for (const { components } of [first, second]) {
    expect(components.Building.type).toBe('spaceport')
    expect(components.Trade).toBeUndefined()
    expect(components.Inventory.items.fuel ?? 0).toBe(0)
  }
})

test('удалённая лаборатория ждёт питания, после подключения игрок доходит до продажи', () => {
  const replies = replay('tutorial-power', 1337)
  const lab = replies.find(reply => reply.components?.Research)
  expect(lab.components.Research.lack).toBe('power')
  expect(lab.components.Inventory.items.metalOre).toBeGreaterThan(0)
  const [mine, waiting, sold, blackout] = replies.filter(reply => reply.economy)
  expect(mine.tutorial.step).toBe('lab')
  expect(waiting.tutorial.step).toBe('metalOre')
  expect(sold.research.known).toContain('metalOre')
  expect(sold.tutorial).toBeUndefined()
  expect(sold.economy.some((grid: Economy) => grid.peak > grid.produced)).toBe(true)
  expect(blackout.economy.some((grid: Economy) => grid.demand > 0 && !grid.produced)).toBe(true)
})

test('разведчик не проходит через застройку и доезжает до цели после разбора', () => {
  const replies = replay('scout-pocket', 42)
  expect(replies.some(reply => reply.error)).toBe(false)
  const [blocked, arrived] = replies.filter(reply => reply.components)
  expect(blocked.components.Position.x).toBeGreaterThan(-40)
  expect(arrived.components.Position).toEqual({ x: -64.5, y: -4.5 })
})
