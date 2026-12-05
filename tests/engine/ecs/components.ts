import { component } from '@kharos/engine/ecs'

export const Position = component('Position', { x: 0, y: 0 })
export const Velocity = component('Velocity', { x: 0, y: 0 })
export const Stock = component('Stock', { ore: 0, capacity: 100 }, { tracked: true })
export const Path = component('Path', () => ({ points: [] as number[] }))
export const Selected = component('Selected')
