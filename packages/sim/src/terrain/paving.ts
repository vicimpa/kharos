import type { Entity } from '@kharos/engine/ecs'
import { Terrain, isCliffFoot, isPassable, terrainAt, tileKey } from '@kharos/engine/terrain'
import { BUILDINGS, CORE, siteAt } from '../base/buildings'
import { isOwn } from '../common'
import { Building, Owner, Pave, Position, Repair, Site, Unit } from '../components'
import { cancelBuild, demolish } from '../base/construction'
import { PAVE_LIMIT, assignBuilders, paveCost, workTicks } from '../base/worksites'
import { pipeAt } from '../logistics/piping'
import { cancelDig } from './earthworks'
import { addCredits, pay } from '../economy/credits'
import type { GameView, Sim } from '../state'
import { inForeignZone } from '../economy/zones'
import { PAVE_RESEARCH, hasResearch } from '../economy/topics'
import { NO_PAVE, PAVE_KINDS, paveKindOf, paveOwnerOf, type PaveKind } from './paved'

export { BRIDGE_COST, FOUNDATION_COST, PAVE_LIMIT, ROAD_COST, buildSpeed, paveCost } from '../base/worksites'
export { FOUNDATION_SPEED, NO_PAVE, ROAD_SPEED, isPaved, paveCode, paveKindOf, paveOwnerAt, type PaveKind } from './paved'

/**
 * Можно ли игроку заложить покрытие в тайл: внутри карты, не в чужой зоне и не у подножия обрыва; на тайле нет
 * работы над покрытием, а готовое покрытие — разве что своё другого вида: фундамент меняют на дорогу и обратно, и прежнее
 * действует, пока новое не готово. Фундамент — на скале или песке, дорога — где угодно, кроме гор. Дорогу кладут только
 * на свободное от зданий и площадок, фундамент — и под свои здания и площадки: строители кладут его с края. Своей
 * зоны покрытию не нужно.
 */
export function canPave(sim: GameView, player: number, kind: PaveKind, x: number, y: number) {
  if (!Number.isInteger(x) || !Number.isInteger(y) || !PAVE_KINDS.includes(kind)) return false
  const { bounds } = sim
  if (x < bounds.left || y < bounds.top || x >= bounds.right || y >= bounds.bottom) return false
  const terrain = terrainAt(sim.land, x, y)
  if (kind === 'foundation' ? terrain !== Terrain.Rock && terrain !== Terrain.Sand : !isPassable(terrain)) return false
  // У подножия обрыва стоит его стенка: класть туда нельзя, как и строить, см. canPlace.
  if (isCliffFoot(sim.land, x, y)) return false
  // Покрытие открывают исследования: фундамент, дороги, а дорогу по болоту — мосты.
  if (!hasResearch(sim, player, PAVE_RESEARCH[kind === 'road' && terrain === Terrain.Swamp ? 'bridge' : kind])) return false
  if (sim.paving.at(x, y) !== undefined) return false
  const laid = sim.paving.laid(x, y)
  if (laid !== NO_PAVE && (paveKindOf(laid) === kind || paveOwnerOf(laid) !== player)) return false
  const standing = sim.occupancy.at(x, y) ?? siteAt(sim, x, y)
  if (standing !== undefined && (kind !== 'foundation' || !isOwn(sim, player, standing))) return false
  return !inForeignZone(sim, player, x, y, 1, 1)
}

/**
 * Закладывает покрытие в тайлы (x и y подряд) и посылает к нему строителей. Платят за каждый тайл сразу; на что
 * не хватило кредитов и куда нельзя — не кладут. Дальше по соседним тайлам строители пойдут сами. Возвращает,
 * сколько заложено.
 */
export function orderPave(sim: Sim, player: number, kind: PaveKind, tiles: readonly number[], builders: Entity[]) {
  let first: Entity | undefined
  let count = 0
  for (let i = 0; i + 1 < tiles.length && i < PAVE_LIMIT * 2; i += 2) {
    const x = tiles[i]
    const y = tiles[i + 1]
    if (!canPave(sim, player, kind, x, y) || !pay(sim, player, paveCost(sim, kind, x, y))) continue
    const entity = sim.world.spawn(Position({ x, y }), Pave({ kind }), Owner({ player }))
    first ??= entity
    count++
  }
  if (first !== undefined) assignBuilders(sim, player, first, builders)
  return count
}

/**
 * Разбирает строителями своё на тайлах: покрытие, трубы с колодцами и здания, основание которых целиком попало
 * в тайлы (главное здание не разбирают — его сворачивают). Недостроенное покрытие и не начатые стройки отменяются
 * сразу, с возвратом кредитов целиком; готовое покрытие строители разбирают без возврата, готовые трубы и здания —
 * с возвратом половины цены. Без своих строителей среди units не разбирают ничего. assign — кого из них послать
 * сразу: занятым работа встаёт в очередь, см. issueTileOrder в orders/builders.ts.
 */
export function removePave(sim: Sim, player: number, tiles: readonly number[], units: Entity[], assign: Entity[] = units) {
  const builders = units.filter((entity) => isOwn(sim, player, entity) && sim.world.has(entity, Repair) && sim.world.has(entity, Unit))
  if (!builders.length) return false
  let first: Entity | undefined
  let count = 0
  const taken = new Set<Entity>()
  const covered = new Set<number>()
  for (let i = 0; i + 1 < tiles.length && i < PAVE_LIMIT * 2; i += 2) covered.add(tileKey(tiles[i], tiles[i + 1]))
  for (let i = 0; i + 1 < tiles.length && i < PAVE_LIMIT * 2; i += 2) {
    // Трубу снимают, даже если рамка задела её одним тайлом: она сама в тайл.
    const pipe = pipeAt(sim, player, tiles[i], tiles[i + 1])
    if (pipe !== undefined) taken.add(pipe)
    const building = buildingWithin(sim, player, tiles[i], tiles[i + 1], covered)
    if (building !== undefined) taken.add(building)
    // Землеройную работу отменяют с возвратом, как недостроенное покрытие.
    if (cancelDig(sim, player, tiles[i], tiles[i + 1])) count++
    const entity = sim.paving.at(tiles[i], tiles[i + 1])
    if (entity !== undefined) {
      if (!isOwn(sim, player, entity)) continue
      const pave = sim.world.get(entity, Pave)!
      count++
      if (!pave.done) {
        addCredits(sim, player, paveCost(sim, pave.kind, tiles[i], tiles[i + 1]))
        sim.world.destroy(entity)
        continue
      }
      pave.remove = true
      sim.paving.reopen(entity)
      first ??= entity
      continue
    }
    // Готовое покрытие разбирают строители: на тайле заводится работа разбора, а покрытие действует, пока она идёт.
    const code = sim.paving.laid(tiles[i], tiles[i + 1])
    if (code === NO_PAVE || paveOwnerOf(code) !== player) continue
    count++
    const kind = paveKindOf(code)
    const work = workTicks(paveCost(sim, kind, tiles[i], tiles[i + 1]), sim.time.step)
    const removal = sim.world.spawn(Position({ x: tiles[i], y: tiles[i + 1] }), Pave({ kind, work, done: true, remove: true }), Owner({ player }))
    first ??= removal
  }
  for (const entity of taken) {
    count++
    // Стройку отменяют: площадка исчезает сразу, недостроенное строители разбирают, как и готовое.
    if (sim.world.has(entity, Site)) {
      cancelBuild(sim, player, entity)
      if (sim.world.alive(entity)) first ??= entity
    } else if (demolish(sim, player, entity, [])) first ??= entity
  }
  if (first !== undefined) assignBuilders(sim, player, first, assign)
  return count > 0
}

/**
 * Своё здание или стройка в тайле (x, y), основание которого целиком лежит в covered (ключи tileKey);
 * undefined — такого нет. Главное здание и то, что уже разбирают, не в счёт.
 */
export function buildingWithin(sim: GameView, player: number, x: number, y: number, covered: ReadonlySet<number>): Entity | undefined {
  const { world } = sim
  const entity = sim.occupancy.at(x, y) ?? siteAt(sim, x, y)
  if (entity === undefined || !isOwn(sim, player, entity)) return undefined
  const site = world.get(entity, Site)
  const type = world.get(entity, Building)?.type ?? site?.type
  if (type === undefined || type === CORE || site?.demolish) return undefined
  const position = world.get(entity, Position)!
  const { width, height } = BUILDINGS[type]
  for (let ty = position.y; ty < position.y + height; ty++) {
    for (let tx = position.x; tx < position.x + width; tx++) if (!covered.has(tileKey(tx, ty))) return undefined
  }
  return entity
}
