import { type Amounts, GOODS, type Good, RESOURCES, type Resource, entriesOf } from '@kharos/sim/economy'

/** Сколько груза: для списков в интерфейсе. */
export interface Stack {
  resource: Good
  amount: number
}

/** Груз списком в порядке GOODS, без нулей; доли округляются вниз. Руда показывается рядом с готовым. */
export const stacksOf = (amounts: Amounts): Stack[] =>
  GOODS.filter((resource) => (amounts[resource] ?? 0) >= 1).map((resource) => ({ resource, amount: Math.floor(amounts[resource]!) }))

/** Готовые ресурсы списком: для продажи и материалов, куда руда не идёт. */
export const resourceStacksOf = (amounts: Amounts): { resource: Resource; amount: number }[] =>
  RESOURCES.filter((resource) => (amounts[resource] ?? 0) >= 1).map((resource) => ({ resource, amount: Math.floor(amounts[resource]!) }))

/** То же для цен в материалах: без округления. */
export const exactOf = (amounts: Amounts): Stack[] => entriesOf(amounts).map(([resource, amount]) => ({ resource, amount }))

export const round = (value: number) => Math.round(value * 100) / 100

/** Срок для интерфейса: минуты и секунды, от часа — часы и минуты. */
export const clockOf = (seconds: number) => {
  const pad = (value: number) => String(value).padStart(2, '0')
  const whole = Math.round(seconds)
  return whole < 3600 ? `${Math.floor(whole / 60)}:${pad(whole % 60)}` : `${Math.floor(whole / 3600)}:${pad(Math.floor((whole % 3600) / 60))}:${pad(whole % 60)}`
}
