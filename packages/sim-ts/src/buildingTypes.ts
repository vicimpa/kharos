import { BUILDINGS, type BuildingSpec, type BuildingType } from '@kharos/base/buildings'

export { BUILDINGS, type BuildingSpec, type BuildingType } from '@kharos/base/buildings'

/** Описание вида здания со всеми необязательными полями. */
export const buildingSpec = (type: BuildingType): BuildingSpec => BUILDINGS[type]

/** Главное здание — Settlement Core: в него разворачивается MCV. */
export const CORE: BuildingType = 'command'
export const BUILDING_TYPES = Object.keys(BUILDINGS) as BuildingType[]
/** Что возводят строители, в порядке меню (BuildingSpec.menu). Остальные здания появятся вместе с тем, для чего они нужны. */
export const BUILDABLE: BuildingType[] = BUILDING_TYPES.filter((type) => BUILDINGS[type].menu !== undefined).sort((a, b) => BUILDINGS[a].menu! - BUILDINGS[b].menu!)

/** Сколько единиц прочности у здания на кредит его цены. */
const BUILDING_HP = 2

/** Сколько урона выдерживает здание этого вида. */
export const buildingHp = (type: BuildingType) => buildingSpec(type).hp ?? BUILDINGS[type].cost * BUILDING_HP
