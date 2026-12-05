import { createLandWindow, type LandWindow } from './terrain/window'
import type { Pass } from './renderer'
import type { Scene } from '../game/scene'
import { createTerrainPass } from './terrain/pass'
import { createLightingPass } from './weather/lighting'
import { createPrecipitationPass } from './weather/precipitation'
import { createBuildingsPass } from './buildings/pass'
import { createCombatPasses } from './combat/pass'
import { createCursorPass } from './overlays/cursor'
import { createDecalsPass } from './terrain/decals'
import { createFogPass } from './overlays/fog'
import { createDepositsPass } from './terrain/deposits'
import { createPavingPass } from './terrain/paving'
import { createDropsPass } from './terrain/drops'
import { createFlowPass } from './overlays/flow'
import { createPowerPass } from './overlays/power'
import { createSelectionPass } from './overlays/selection'
import { createUnitsPasses } from './units/pass'
import type { Art } from './art/draw'

/**
 * Создаёт проходы игры по одному, отдавая управление после каждого: проход собирает свои шейдеры и заливает свой
 * атлас, и экран загрузки растягивает это на кадры (см. warmUp.ts). Игре, которой нужны все проходы сразу, — finish.
 * Порядок проходов — порядок отрисовки, снизу вверх. Витрине не нужны зоны, выделение и курсор.
 */
export function* stagePasses(gl: WebGL2RenderingContext, scene: Scene, art: Art, showcase: boolean): Generator<void, { passes: Pass[]; landWindow: LandWindow }> {
  const landWindow = createLandWindow(gl)
  const owned: { destroy(): void }[] = [landWindow]
  function* stage(pass: Pass) {
    owned.push(pass)
    yield
    return pass
  }
  try {
    const terrain = yield* stage(createTerrainPass(gl, scene, landWindow))
    const deposits = yield* stage(createDepositsPass(gl, scene, art.deposits))
    const paving = yield* stage(createPavingPass(gl, scene, art.paving))
    const drops = yield* stage(createDropsPass(gl, scene, art.drops))
    const decals = yield* stage(createDecalsPass(gl, scene, art.decals))
    const units = createUnitsPasses(gl, scene, art.units)
    owned.push(units.ground, units.emplacements, units.air)
    yield
    const buildings = yield* stage(createBuildingsPass(gl, scene, art.buildings))
    const flow = yield* stage(createFlowPass(gl, scene))
    const combat = createCombatPasses(gl, scene, art.combat)
    owned.push(combat.dust, combat.lights, combat.effects)
    yield
    const precipitation = yield* stage(createPrecipitationPass(gl, scene, landWindow))
    const lighting = yield* stage(createLightingPass(gl, scene, [units.ground, buildings, units.emplacements]))
    const fog = yield* stage(createFogPass(gl, scene))
    let play: { power: Pass; selection: Pass; cursor: Pass } | null = null
    if (!showcase) {
      const power = yield* stage(createPowerPass(gl, scene, art.power))
      const selection = yield* stage(createSelectionPass(gl, scene, art.selection))
      const cursor = yield* stage(createCursorPass(gl, scene))
      play = { power, selection, cursor }
    }
    const passes = [
      terrain,
      deposits,
      paving,
      drops,
      // Следы, гарь и остовы — на земле, под юнитами.
      decals,
      units.ground,
      buildings,
      // Поток по трубам — поверх труб, под турелями и летающими.
      flow,
      units.emplacements,
      // Пыль от винтов — на земле и на крышах, под летающими.
      combat.dust,
      // Летающие — над зданиями.
      units.air,
      precipitation,
      combat.lights,
      lighting,
      // Туман — над миром и его светом, под зонами, выделением и курсором. Он же — темнота за краем мира: её видно
      // и в витрине, где тумана нет.
      fog,
      ...(play ? [play.power] : []),
      combat.effects,
      ...(play ? [play.selection, play.cursor] : []),
    ]
    owned.length = 0
    return { passes, landWindow }
  } finally {
    for (const resource of owned.reverse()) resource.destroy()
  }
}
