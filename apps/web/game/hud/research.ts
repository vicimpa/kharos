import type { GameView } from '@kharos/sim'
import { type BuildingType, buildingSpec } from '@kharos/sim/base'
import { Building, Research } from '@kharos/sim/components'
import {
  type LabLack, PAVE_RESEARCH, TOPICS, type Topic, type Trigger, currentTopic, isLab, planOf, progressOf,
  researchOf, tierOf, topicPrice, topicSpec, topicsBefore, unlockedBy,
} from '@kharos/sim/economy'
import { DIG_KINDS, DIG_RESEARCH, type DigKind } from '@kharos/sim/terrain'
import type { UnitType } from '@kharos/sim/units'
import { clockOf, exactOf, round, type Stack } from './format'

/**
 * Тема в окне исследований: ярус и предшественники, цена целиком и срок одной лаборатории, готовость от 0 до 1,
 * каким номером она стоит в очереди (0 — её там нет), что она открывает, и status: done — открыта; available — все
 * предшественники открыты, можно вести сейчас; soon — станет можно, когда очередь дойдёт до недостающих; locked —
 * чего-то из нужного нет ни в открытом, ни в очереди. trigger — у темы-открытия: что должно случиться.
 */
export interface TopicView {
  topic: Topic
  tier: number
  after: readonly Topic[]
  cost: number
  materials: Stack[]
  time: string
  progress: number
  status: 'done' | 'available' | 'soon' | 'locked'
  trigger: Trigger | null
  order: number
  buildings: readonly BuildingType[]
  units: readonly UnitType[]
  /** Инструменты покрытия, которые открывает тема: фундамент, дорога, мост, землеройные работы. */
  paves: readonly ('foundation' | 'road' | 'bridge' | DigKind)[]
}

/**
 * Дерево технологий игрока: темы, план, лаборатории — сколько всего, сколько ведут тему и их суммарная скорость,
 * чего недостаёт стоящим (lack и сколько лабораторий так стоит), и left — сколько ещё идти нынешней теме при нынешней
 * скорости; null — она стоит или темы нет.
 */
export interface TechState {
  topics: TopicView[]
  plan: Topic[]
  /** Тема, которую лаборатории ведут сейчас: первая в плане или та, что её подменяет, пока той не хватает сырья. */
  current: Topic | null
  labs: { count: number; working: number; speed: number; lacks: { lack: LabLack; count: number }[] }
  left: string | null
}

/** Состав дерева задан контентом. Цена зависит от правил мира, прогресс и очередь — от игрока. */
const paveKinds = Object.keys(PAVE_RESEARCH) as (keyof typeof PAVE_RESEARCH)[]
const catalog = TOPICS.map((topic) => {
  return {
    topic, tier: tierOf(topic), after: topicsBefore(topic), trigger: topicSpec(topic).trigger ?? null,
    ...unlockedBy(topic),
    paves: [...paveKinds.filter((kind) => PAVE_RESEARCH[kind] === topic), ...(topic === DIG_RESEARCH ? DIG_KINDS : [])],
  }
})

function statusOf({ topic, trigger, after }: typeof catalog[number], known: readonly string[], plan: readonly Topic[]): TopicView['status'] {
  if (known.includes(topic)) return 'done'
  if (trigger) return 'locked'
  if (after.every((before) => known.includes(before))) return 'available'
  return after.every((before) => known.includes(before) || plan.includes(before)) ? 'soon' : 'locked'
}

/** Дерево технологий игрока: темы, план и как работают его лаборатории. */
export function techOf(sim: GameView, player: number): TechState {
  const { world } = sim
  const known = sim.rules.techTree ? researchOf(sim, player) : TOPICS
  const plan = [...planOf(sim, player)]
  let count = 0
  let working = 0
  let speed = 0
  const lacks = new Map<LabLack, number>()
  for (const [entity, research] of world.query(Research)) {
    if (!isLab(sim, player, entity)) continue
    count++
    speed += research.speed
    if (research.speed > 0) working++
    if (research.lack && research.lack !== 'idle') lacks.set(research.lack as LabLack, (lacks.get(research.lack as LabLack) ?? 0) + 1)
  }
  for (const [entity, building] of world.query(Building)) if (buildingSpec(building.type).researches && !world.has(entity, Research) && isLab(sim, player, entity)) count++
  // Ведут не обязательно первую тему плана: без сырья она уступает следующей, см. currentTopic.
  const current = currentTopic(sim, player)
  const price = current && topicPrice(sim, current)
  const left = price && speed > 0 ? clockOf(((1 - progressOf(sim, player, current)) * price.seconds) / speed) : null
  return {
    topics: catalog.map((entry) => {
      const { topic, tier, after, trigger, buildings, units, paves } = entry
      const { cost, materials, seconds } = topicPrice(sim, topic)
      return {
        topic, tier, after, cost, materials: exactOf(materials), time: clockOf(seconds),
        progress: round(progressOf(sim, player, topic)),
        status: statusOf(entry, known, plan), trigger, order: plan.indexOf(topic) + 1,
        buildings, units, paves,
      }
    }),
    plan,
    current: current ?? null,
    labs: { count, working, speed: round(speed), lacks: [...lacks].map(([lack, count]) => ({ lack, count })) },
    left,
  }
}
