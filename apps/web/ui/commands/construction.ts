import { t } from '@kharos/i18n'
import { BUILDINGS, type BuildingType, UNDERGROUND_REACH } from '@kharos/sim/base'
import { BRIDGE_COST, CLIFF_COST, FOUNDATION_COST, PEAK_COST, ROAD_COST } from '@kharos/sim/terrain'
import type { HudState } from '../../game/hud/read'
import { BACK, DEMOLISH, type Actions, type Page, type Slot, type Slots } from './grid'
import { isSeen, markSeen } from './seen'

type Construction = NonNullable<HudState['construction']>
type Section = 'economy' | 'storage' | 'industry' | 'production' | 'military' | 'defense'

/** Порядок задаёт постоянные ячейки корня. Здания без отдельного раздела попадают в хозяйство. */
const sections: { page: Section; icon: BuildingType; buildings: BuildingType[] }[] = [
  { page: 'economy', icon: 'generator', buildings: [] },
  { page: 'storage', icon: 'metalYard', buildings: ['metalYard', 'siliconStore', 'fuelTank', 'khariteVault', 'lithiumStore', 'uraniumCask', 'blockYard', 'ammoBunker', 'partsLocker', 'rodRack', 'requestStation'] },
  { page: 'industry', icon: 'smelter', buildings: ['smelter', 'siliconWorks', 'distillery', 'enricher', 'evaporator', 'uraniumMill'] },
  { page: 'production', icon: 'blockPlant', buildings: ['blockPlant', 'ammoPlant', 'partsPlant', 'rodPlant', 'batteryPlant', 'kerosenePlant', 'keroseneTank'] },
  { page: 'military', icon: 'factory', buildings: ['barracks', 'factory', 'airfield', 'repairStation', 'supplyDepot', 'silo', 'charger', 'fuelPad'] },
  { page: 'defense', icon: 'wall', buildings: ['wall', 'gate', 'turret', 'rocketTurret', 'cannonTurret', 'laserTurret', 'arcTurret', 'shieldGenerator', 'interceptor', 'radar'] },
]
const sectionByBuilding = new Map<BuildingType, Section>()
for (const section of sections) for (const building of section.buildings) sectionByBuilding.set(building, section.page)
const sectionOf = (building: BuildingType) => sectionByBuilding.get(building) ?? 'economy'

/** Инструменты раздела «Покрытие» — с землеройными работами — и цена тайла; подпись и подсказка — в словаре. */
const PAVE_TOOLS = [
  { tool: 'foundation', cost: FOUNDATION_COST },
  { tool: 'road', cost: ROAD_COST },
  { tool: 'peak', cost: PEAK_COST },
  { tool: 'cliff', cost: CLIFF_COST },
] as const

/** Инструменты раздела «Логистика»: трубы и колодцы. */
const PIPE_TOOLS = [
  { tool: 'pipe', cost: BUILDINGS.pipe.cost },
  { tool: 'well', cost: BUILDINGS.well.cost },
] as const

function constructionRoot(slots: Slots, construction: Construction, hint: BuildingType | undefined, { open, pave }: Actions) {
  const groups = new Map<Section, BuildingType[]>()
  for (const { building } of construction.options) {
    const page = sectionOf(building)
    const group = groups.get(page)
    if (group) group.push(building)
    else groups.set(page, [building])
  }
  // Значок и подсказка раздела берутся только из уже открытых кнопок.
  const sectionSlot = (page: Section | 'paving' | 'logistics', items: readonly string[], title: string) => ({
    page, label: t(`grid.sections.${page}`), title, group: items.length,
    fresh: items.some(item => !isSeen(item)), run: () => open(page),
  })
  sections.forEach(({ page, icon }, index) => {
    const group = groups.get(page)
    if (!group) return
    slots[index] = {
      ...sectionSlot(page, group, group.map(type => t(`buildings.${type}`)).join(', ')),
      building: group.includes(icon) ? icon : group[0],
      hint: !!hint && group.includes(hint),
    }
  })
  const paving = PAVE_TOOLS.map(({ tool }) => tool).filter(tool => construction.tools.includes(tool))
  const pipes = PIPE_TOOLS.map(({ tool }) => tool).filter(tool => construction.tools.includes(tool))
  if (paving.length) slots[sections.length] = {
    ...sectionSlot('paving', paving, paving.map(tool => t(`grid.tools.${tool}`)).join(', ')),
    pave: paving.includes('road') ? 'road' : paving[0],
  }
  if (pipes.length) slots[sections.length + 1] = {
    ...sectionSlot('logistics', pipes, pipes.map(tool => t(`grid.tools.${tool}`)).join(', ')),
    building: pipes[0],
  }
  const active = construction.paving?.tool === 'remove'
  slots[DEMOLISH] = { label: t('grid.remove'), pave: 'remove', active, title: t('grid.removeTip'), run: () => pave(active ? null : 'remove') }
}

export function constructionCommands(slots: Slots, construction: Construction, page: Page, credits: number, hint: BuildingType | undefined, actions: Actions) {
  if (page === 'root') return constructionRoot(slots, construction, hint, actions)
  const { open, pave, place } = actions
  /** Кнопка здания из списка строителя. */
  const buildingSlot = ({ building, cost, affordable, power, idle, materials }: (typeof construction.options)[number]): Slot => ({
    label: t(`buildings.${building}`),
    building,
    cost,
    power,
    idle: idle === power ? undefined : idle,
    materials,
    active: construction.placing === building,
    zones: true,
    about: t(`buildingInfo.${building}`),
    short: !affordable,
    fresh: !isSeen(building),
    seen: building,
    hint: hint === building,
    title: affordable ? undefined : t('grid.shortCredits'),
    run: () => {
      markSeen(building)
      pave(null)
      place(construction.placing === building ? null : building)
    },
  })
  /** Стену и ворота не ставят по одной, а тянут мышью линией, как трубу: их кнопка включает инструмент протяжки. */
  const wallSlot = (option: (typeof construction.options)[number]): Slot => {
    const tool = option.building === 'gate' ? 'gate' : 'wall'
    const active = construction.paving?.tool === tool
    return {
      ...buildingSlot(option),
      cost: active && construction.paving!.tiles > 1 ? construction.paving!.cost : option.cost,
      active,
      title: option.affordable ? t('grid.wallTip') : `${t('grid.wallTip')}. ${t('grid.shortCredits')}`,
      run: () => {
        markSeen(option.building)
        place(null)
        pave(active ? null : tool)
      },
    }
  }
  const toolsPage = page === 'paving' || page === 'logistics'
  if (toolsPage) {
    const tools = page === 'paving' ? PAVE_TOOLS : PIPE_TOOLS
    tools.forEach(({ tool, cost }, i) => {
      // Неисследованный инструмент — пустая ячейка: остальные не сдвигаются.
      if (!construction.tools.includes(tool)) return
      const active = construction.paving?.tool === tool
      slots[i] = {
        label: t(`grid.tools.${tool}`),
        ...(tool === 'pipe' || tool === 'well' ? { building: tool, zones: true } : { pave: tool }),
        cost: active && construction.paving!.tiles > 1 ? construction.paving!.cost : cost,
        active,
        // Трубы и колодцы — стройки, их оплачивают по ходу; покрытие и землеройные работы — сразу.
        ...(tool === 'pipe' || tool === 'well' ? { short: credits < cost } : { disabled: credits < cost }),
        fresh: !isSeen(tool),
        seen: tool,
        title: tool === 'road' && construction.tools.includes('bridge')
          ? `${t('grid.toolTips.road')}. ${t('grid.toolTips.bridge', { bridge: BRIDGE_COST })}`
          : t(`grid.toolTips.${tool}`, { reach: UNDERGROUND_REACH, cost }),
        run: () => {
          markSeen(tool)
          place(null)
          pave(active ? null : tool)
        },
      }
    })
  } else {
    const options = construction.options.filter(({ building }) => sectionOf(building) === page)
    options.slice(0, BACK).forEach((option, i) => (slots[i] = option.building === 'wall' || option.building === 'gate' ? wallSlot(option) : buildingSlot(option)))
  }
  slots[BACK] = {
    label: t('common.back'),
    title: t(toolsPage ? 'grid.backFromPaving' : 'grid.backFromPlacing'),
    run: () => {
      pave(null)
      place(null)
      open('root')
    },
  }
}
