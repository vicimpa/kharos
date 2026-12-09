import type { RowTask } from '@kharos/engine/ecs'

/** Координаты крепления в мировых осях. Общая формула для создания, тика и клиентской реплики. */
export function mountedAt(x: number, y: number, facing: number, along: number, across: number) {
  const cos = Math.cos(facing)
  const sin = Math.sin(facing)
  return { x: x + along * cos - across * sin, y: y + along * sin + across * cos }
}

export type MountInput = { x: number; y: number; facing: number; along: number; across: number }
export const mounts: RowTask<MountInput, { x: number; y: number }> = {
  name: 'followCarriers',
  input: { x: 0, y: 0, facing: 0, along: 0, across: 0 },
  output: { x: 0, y: 0 },
  tick: row => mountedAt(row.x, row.y, row.facing, row.along, row.across),
}
