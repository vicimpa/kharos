import { BUILDINGS } from '../base/buildingTypes'
import { Building, Health, Owner, Position, Site } from '../components'
import { seesFootprint } from './entities'
import type { Sim } from '../state'
import { TRACE_CELL } from '../terrain/traces'

/** Последнее наблюдение здания. Снимки не ссылаются на изменяемые компоненты мира. */
export interface Remembered {
  Position: Pick<ReturnType<typeof Position.create>, 'x' | 'y'>
  Building: Pick<ReturnType<typeof Building.create>, 'type' | 'phase' | 'level'>
  Owner?: Pick<ReturnType<typeof Owner.create>, 'player'>
  Health?: Pick<ReturnType<typeof Health.create>, 'value' | 'max'>
  Site?: Pick<ReturnType<typeof Site.create>, 'type' | 'progress' | 'demolish' | 'undo'>
}

/** Наблюдения каждого игрока, включая отключённых. */
export interface BuildMemory {
  known: Map<number, Map<number, Remembered>>
}

/** Снимки без повторов и пары (номер сущности, индекс снимка) по игроку. */
export interface BuildMemorySave {
  shapes: string[]
  known: Record<string, number[]>
}

/** Сверяем только наблюдаемые поля. При загрузке тем же списком отсеиваем частные сведения из старых KHRS. */
function snapshot(
  position: Remembered['Position'], building: Remembered['Building'], owner?: Remembered['Owner'],
  health?: Remembered['Health'], site?: Remembered['Site'], old?: Remembered,
): Remembered {
  if (old && old.Position.x === position.x && old.Position.y === position.y &&
      old.Building.type === building.type && old.Building.phase === building.phase && old.Building.level === building.level &&
      old.Owner?.player === owner?.player && old.Health?.value === health?.value && old.Health?.max === health?.max &&
      old.Site?.type === site?.type && old.Site?.progress === site?.progress &&
      old.Site?.demolish === site?.demolish && old.Site?.undo === site?.undo) return old
  return {
    Position: { x: position.x, y: position.y },
    Building: { type: building.type, phase: building.phase, level: building.level },
    ...(owner && { Owner: { player: owner.player } }),
    ...(health && { Health: { value: health.value, max: health.max } }),
    ...(site && { Site: { type: site.type, progress: site.progress, demolish: site.demolish, undo: site.undo } }),
  }
}

export function createBuildMemory(save?: BuildMemorySave): BuildMemory {
  const memory: BuildMemory = { known: new Map() }
  if (!save) return memory
  const shapes = save.shapes.map(parts => {
    const data = JSON.parse(parts) as Remembered
    return snapshot(data.Position, data.Building, data.Owner, data.Health, data.Site)
  })
  for (const [player, flat] of Object.entries(save.known)) {
    const known = new Map<number, Remembered>()
    for (let i = 0; i + 1 < flat.length; i += 2) if (shapes[flat[i + 1]]) known.set(flat[i], shapes[flat[i + 1]])
    memory.known.set(Number(player), known)
  }
  return memory
}

export function saveBuildMemory(memory: BuildMemory): BuildMemorySave {
  const places = new Map<string, number>()
  const save: BuildMemorySave = { shapes: [], known: {} }
  for (const [player, known] of memory.known) {
    if (!known.size) continue
    const flat: number[] = []
    for (const [id, data] of known) {
      const parts = JSON.stringify(data)
      let place = places.get(parts)
      if (place === undefined) places.set(parts, (place = save.shapes.push(parts) - 1))
      flat.push(id, place)
    }
    save.known[player] = flat
  }
  return save
}

function seesBuilding(sees: (x: number, y: number) => boolean, at: Remembered['Position'], type: Remembered['Building']['type']) {
  const { width, height } = BUILDINGS[type]
  return seesFootprint(sees, at.x, at.y, width, height)
}

/** В симуляции и при полном сетевом снимке игрок запоминает здания, пока видит хотя бы один тайл основания. */
export function observeBuildings(sim: Sim, player: number) {
  if (sim.options.fog === false) return
  const { world, vision, occupancy, buildMemory } = sim
  const sees = vision.seer(player)
  const seen = new Set<number>()
  let known = buildMemory.known.get(player)
  // Искать снесённые и перенесённые здания нужно, только если встретили не все прежние записи.
  let unseen = known?.size ?? 0
  for (const cell of vision.seenCells(player, TRACE_CELL)) {
    const buildings = occupancy.inCell(cell)
    if (!buildings) continue
    for (const id of buildings) {
      if (seen.has(id)) continue
      const owner = world.get(id, Owner)
      if (owner?.player === player) {
        if (known?.delete(id)) unseen--
        continue
      }
      const position = world.get(id, Position)!
      const building = world.get(id, Building)!
      if (!seesBuilding(sees, position, building.type)) continue
      seen.add(id)
      const old = known?.get(id)
      if (old) unseen--
      const current = snapshot(position, building, owner, world.get(id, Health), world.get(id, Site), old)
      if (current === old) continue
      if (!known) buildMemory.known.set(player, (known = new Map()))
      known.set(id, current)
    }
  }
  // В тумане здание могли снести или перенести редактором. Его прежнее место забывается лишь при осмотре.
  if (known && unseen) for (const [id, old] of known) {
    if (!seen.has(id) && seesBuilding(sees, old.Position, old.Building.type)) known.delete(id)
  }
}

export function updateBuildMemory(sim: Sim) {
  for (const player of sim.vision.players()) observeBuildings(sim, player)
}

export function forgetBuildings(memory: BuildMemory, player: number) {
  memory.known.delete(player)
}
