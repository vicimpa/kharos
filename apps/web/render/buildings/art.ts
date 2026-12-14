import { BUILDINGS, type BuildingType } from '@kharos/sim/base'
import type { BuildingDrawing } from './drawing'
import { smelter, siliconWorks, distillery, enricher, blockPlant, ammoPlant, partsPlant, mine, evaporator, uraniumMill, rodPlant } from './industrial'
import { metalYard, siliconStore, fuelTank, khariteVault, blockYard, ammoBunker, partsLocker, lithiumStore, uraniumCask, rodRack, supplyDepot, requestStation, spaceport, exchange, pipeArt, wellArt } from './storage'
import { batteryPlant, charger, fuelPad, kerosenePlant, keroseneTank } from './aviation'
import { wall, gate, turret, rocketTurret, cannonTurret, laserTurret, arcTurret, shieldGenerator, silo, interceptor } from './defense'
import { generator, factory, matter, command, lab, airfield, radar, windtrap, barracks, repairStation, accumulator, reactor } from './base'

export { TEXELS_PER_TILE as ART_TILE } from '../tileScale'
export { ART_FRAMES, CONNECTION_BITS as WALL_CONNECTION } from './drawing'
export { GATE_OPEN_VARIANT, SILO_DOOR_STEPS, SILO_RISE_STEPS } from './defense'

export interface BuildingArt extends BuildingDrawing {
  width: number
  height: number
}

const drawings = {
  batteryPlant, charger, fuelPad, kerosenePlant, keroseneTank,
  silo,
  interceptor,
  rodPlant,
  rodRack,
  reactor,
  evaporator,
  uraniumMill,
  lithiumStore,
  uraniumCask,
  accumulator,
  repairStation,
  supplyDepot,
  requestStation,
  shieldGenerator,
  lab,
  airfield,
  command,
  smelter,
  siliconWorks,
  distillery,
  enricher,
  blockPlant,
  ammoPlant,
  partsPlant,
  factory,
  generator,
  matter,
  radar,
  windtrap,
  barracks,
  mine,
  metalYard,
  siliconStore,
  fuelTank,
  khariteVault,
  blockYard,
  ammoBunker,
  partsLocker,
  spaceport,
  exchange,
  wall,
  gate,
  pipe: pipeArt,
  well: wellArt,
  turret,
  rocketTurret,
  cannonTurret,
  laserTurret,
  arcTurret,
} satisfies Record<BuildingType, BuildingDrawing>

/** Чертёж получает размер основания из описания вида при сборке каталога. */
export const BUILDING_ART = Object.fromEntries((Object.keys(drawings) as BuildingType[]).map(type => {
  const { width, height } = BUILDINGS[type]
  return [type, { width, height, ...drawings[type] }]
})) as Record<BuildingType, BuildingArt>
