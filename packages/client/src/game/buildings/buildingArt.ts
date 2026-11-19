import { BUILDINGS, type BuildingType } from '@kharos/sim-ts/buildings'
import type { BuildingDrawing } from './buildingDrawing'
import { smelter, siliconWorks, distillery, enricher, blockPlant, ammoPlant, partsPlant, mine, evaporator, uraniumMill, rodPlant } from './industrialArt'
import { metalYard, siliconStore, fuelTank, khariteVault, blockYard, ammoBunker, partsLocker, lithiumStore, uraniumCask, rodRack, supplyDepot, requestStation, spaceport, pipeArt, wellArt } from './storageArt'
import { wall, gate, turret, rocketTurret, cannonTurret, laserTurret, arcTurret, shieldGenerator, silo, interceptor } from './defenseArt'
import { generator, factory, matter, command, lab, airfield, radar, windtrap, barracks, repairStation, accumulator, reactor } from './baseArt'

export { TEXELS_PER_TILE as ART_TILE } from '../../render/tileScale'
export { ART_FRAMES, CONNECTION_BITS as WALL_CONNECTION } from './buildingDrawing'
export { GATE_OPEN_VARIANT, SILO_DOOR_STEPS, SILO_RISE_STEPS } from './defenseArt'

export interface BuildingArt extends BuildingDrawing {
  width: number
  height: number
}

const drawings = {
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
