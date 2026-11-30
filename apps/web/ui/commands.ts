import { t } from '@kharos/i18n'
import { BUILDINGS, LEASH, UNITS, type Stance } from '@kharos/sim'
import type { HudState } from '../game/hud'
import { currentStep, type StepSpec } from '../game/firstSteps'
import { BACK, CANCEL, DEMOLISH, GRID_SIZE, putList, type Actions, type Deal, type FerryDraft, type Page, type Slot, type Slots } from './commandGrid'
import { constructionCommands } from './constructionCommands'
import { haulerCommands, reserveCommands, requestCommands } from './freightCommands'
import { portCommands } from './portCommands'

export { GRID_SIZE, type Deal, type FerryDraft, type Page, type Slot } from './commandGrid'
export { dealOf, marketAvailable } from './portCommands'

/** Постоянные места: превращение, отмена заказа, разбор, назад. Так рука привыкает к ним. */
const CONVERT = 8
/** Улучшение здания: конец второго ряда корня — у зданий, которые улучшают, списков там нет. */
const UPGRADE = 7
/** Выключатель потребителя энергии — в углу корня, где у страниц «Назад». */
const SWITCH = BACK
/** Отдать юнитов союзнику — тоже в углу корня: у юнитов там больше ничего нет. */
const GIFT = BACK
/** Уничтожить своих юнитов — на месте отмены: у юнитов оно занято, только пока разворачивается MCV. */
const SCUTTLE = CANCEL

/** Стойки по порядку кнопок. */
const STANCES: Stance[] = ['aggressive', 'defensive', 'hold', 'passive']
/** Кнопки стоек: подпись и подсказка на текущем языке. */
export const stanceSlots = () => STANCES.map((stance) => ({ stance, label: t(`grid.stances.${stance}`), title: t(`grid.stanceTips.${stance}`, { leash: LEASH }) }))

function productionCommands(slots: Slots, state: HudState, page: Page, step: StepSpec | undefined, { send, deploy }: Actions) {
  const { production, conversion, trade } = state
  // Страницы торговли закрывают собой заказ техники и разбор.
  if (production && page === 'root') {
    putList(
      slots,
      production.options.map(({ unit, cost, affordable, materials, missing, research, capped }) => ({
        label: t(`units.${unit}`),
        unit,
        cost,
        materials,
        disabled: !affordable || production.full || missing.length > 0 || !!research || capped,
        hint: step?.unit === unit,
        title: missing.length
          ? t('grid.needs', { list: missing.map((type) => t(`buildings.${type}`)).join(', ') })
          : research ? t('grid.needsResearch', { name: t(`research.${research}`) })
          : production.full ? t('grid.queueFull')
          : capped && production.army ? t('grid.armyLimit', { used: production.army.used, limit: production.army.limit, supply: UNITS[unit].supply })
          : affordable ? undefined : t('grid.noCredits'),
        run: () => send({ type: 'produce', producer: production.producer, unit }),
      })),
    )
    if (production.queue.length) {
      slots[trade ? BACK : CANCEL] = {
        label: t('grid.cancelOrder'),
        title: t('grid.cancelOrderTip'),
        run: () => send({ type: 'cancelProduction', producer: production.busiest }),
      }
    }
  }

  if (conversion) {
    // MCV разворачивают как строят: кнопка включает выбор места, он доедет туда сам.
    const mcv = conversion.command.type === 'deploy' ? conversion.command.unit : null
    if (conversion.progress === null) {
      slots[CONVERT] = {
        label: conversion.kind === 'deploy' ? t('grid.deploy') : t('grid.pack'),
        building: 'command',
        about: conversion.kind === 'deploy' ? t('buildingInfo.command') : undefined,
        disabled: !conversion.possible,
        active: conversion.choosing,
        hint: mcv !== null && !!step?.deploy && !conversion.traveling,
        title: mcv !== null ? t('grid.deployTip') : undefined,
        run: () => (mcv !== null ? deploy(conversion.choosing ? null : mcv) : send(conversion.command)),
      }
    }
    if ((conversion.progress !== null || conversion.traveling) && conversion.cancel) {
      const cancel = conversion.cancel
      slots[CANCEL] = { label: t('grid.cancel'), run: () => send(cancel) }
    }
  }
}

function giftCommands(slots: Slots, state: HudState, page: Page, { send, open }: Actions) {
  const { construction } = state
  const { gift } = state
  if (gift && !construction) {
    // Отдать юнитов союзнику: они перейдут под его управление там же, где стоят, см. gift.ts.
    if (page === 'root') {
      const allies = state.players.filter(({ own, relation }) => !own && relation === 'ally').length
      slots[GIFT] = {
        label: t('grid.gift'),
        disabled: allies < 1,
        title: allies ? t('grid.giftTip') : t('grid.noAllies'),
        run: () => open('gift'),
      }
    } else if (page === 'gift') {
      // Кому отдать: союзник на ячейку, клик — юниты переходят к нему.
      putList(
        slots,
        state.players
          .filter(({ own, relation }) => !own && relation === 'ally')
          .map(({ player, name }): Slot => ({
            label: name,
            title: t('grid.giftWho'),
            run: () => {
              send({ type: 'gift', units: gift, to: player })
              open('root')
            },
          })),
      )
      slots[BACK] = { label: t('common.back'), run: () => open('root') }
    }
  }

  if (gift) {
    // Уничтожить выбранных юнитов: сначала кнопка, потом подтверждение на своей странице — и на другой клавише.
    if (page === 'root' && !slots[SCUTTLE]) {
      slots[SCUTTLE] = { label: t('grid.scuttle'), title: t('grid.scuttleTip'), run: () => open('scuttle') }
    } else if (page === 'scuttle') {
      slots[0] = {
        label: t('grid.scuttleConfirm', { count: gift.length }),
        title: t('grid.scuttleConfirmTip'),
        run: () => {
          send({ type: 'scuttle', units: gift })
          open('root')
        },
      }
      slots[BACK] = { label: t('common.back'), run: () => open('root') }
    }
  }
}

function buildingCommands(slots: Slots, state: HudState, page: Page, { send, tech, aim }: Actions) {
  const { construction, site, demolish } = state
  const { level } = state
  if (level && page === 'root' && !construction) {
    const { next, raising } = level
    if (next) {
      slots[UPGRADE] = {
        label: t('grid.upgrade', { level: next.level }),
        building: state.building ?? undefined,
        cost: next.cost,
        materials: next.materials,
        disabled: !!next.lack,
        title: next.lack === 'research' ? t('grid.needsResearch', { name: t(`research.${next.topic}`) })
          : next.lack ? t(next.lack === 'credits' ? 'grid.noCredits' : 'grid.upgradeNoMaterials')
          : t('grid.upgradeTip', { gain: t(`levelGains.${level.gain}`), factor: next.factor }),
        run: () => next.buildings.forEach((building) => send({ type: 'upgrade', building, builders: [] })),
      }
    } else if (raising) {
      slots[UPGRADE] = {
        label: t('grid.cancel'),
        title: t('grid.cancelUpgradeTip'),
        run: () => raising.buildings.forEach((building) => send({ type: 'cancelUpgrade', building })),
      }
    }
  }

  const { research } = state
  if (research && page === 'root' && !construction) {
    slots[0] = { label: t('grid.techTree'), title: t('grid.techTreeTip'), about: t('buildingInfo.lab'), run: tech }
    if (research.topic) slots[CANCEL] = { label: t('grid.cancel'), title: t('grid.cancelResearchTip'), run: () => send({ type: 'cancelResearch' }) }
  }

  const { silo } = state
  if (silo && page === 'root' && !construction) {
    const { entity, stage, lack } = silo
    slots[0] = {
      label: t('grid.warhead'),
      good: 'rods',
      cost: stage === 'empty' ? silo.cost : undefined,
      materials: stage === 'empty' ? silo.materials : undefined,
      about: t('grid.warheadAbout'),
      active: stage !== 'empty',
      disabled: !!lack,
      title: stage !== 'empty' ? t('grid.warheadBusy') : lack === 'credits' ? t('grid.noCredits') : lack === 'materials' ? t('grid.warheadNoMaterials') : t('grid.warheadTip', { time: silo.time }),
      run: () => send({ type: 'warhead', silo: entity }),
    }
    slots[1] = {
      label: t('grid.launch'),
      about: t('grid.launchAbout'),
      active: silo.aiming,
      disabled: stage !== 'ready' && stage !== 'launching',
      title: stage === 'launching' ? t('grid.launchRetarget') : stage === 'ready' ? t('grid.launchTip', { seconds: BUILDINGS.silo.warhead!.launch }) : t('grid.launchNoWarhead'),
      run: () => aim(silo.aiming ? null : entity),
    }
    if (stage === 'assembling') slots[CANCEL] = { label: t('grid.cancel'), title: t('grid.cancelWarheadTip'), run: () => send({ type: 'cancelWarhead', silo: entity }) }
    if (stage === 'launching') slots[CANCEL] = { label: t('grid.abortLaunch'), title: t('grid.abortLaunchTip'), run: () => send({ type: 'abortLaunch', silo: entity }) }
  }

  // Отменённую стройку уже разбирают: передумать нельзя, кнопки нет.
  if (site && !site.undo) {
    slots[DEMOLISH] = {
      label: site.demolish ? t('grid.cancelDemolish') : t('grid.cancelBuild'),
      run: () => send({ type: 'cancelBuild', site: site.entity }),
    }
  }
  if (demolish && page === 'root') {
    slots[DEMOLISH] = {
      label: t('grid.remove'),
      cost: demolish.refund,
      gain: true,
      title: t('grid.demolishTip'),
      run: () => demolish.buildings.forEach((building) => send({ type: 'demolish', building, builders: [] })),
    }
  }
}

/**
 * Сетка команд для выбранного: GRID_SIZE ячеек, пустые — null. deal — набираемая сделка космопорта (см. Deal),
 * ferry — набираемый подарок союзнику (см. FerryDraft).
 */
export function commandsOf(state: HudState, page: Page, actions: Actions, deal: Deal | null = null, ferry: FerryDraft | null = null): Slots {
  const slots: Slots = Array(GRID_SIZE).fill(null)
  const step = state.steps ? currentStep(state.steps) : undefined
  const { construction, haul, reserve, request, assembly, switchable, tactics } = state
  const { send, patrol } = actions
  // Поздние команды перекрывают ранние в тех же ячейках, в том числе при смешанном выделении.
  if (construction) constructionCommands(slots, construction, page, state.credits, step?.building, actions)
  productionCommands(slots, state, page, step, actions)
  if (tactics && !construction && page === 'root') {
    const { units } = tactics
    stanceSlots().forEach(({ stance, label, title }, i) => {
      slots[i] = { label, active: tactics.stance === stance, title, run: () => send({ type: 'stance', units, stance }) }
    })
    slots[4] = {
      label: t('grid.patrol'),
      active: tactics.picking || tactics.patrolling > 0,
      title: t('grid.patrolTip'),
      run: () => patrol(!tactics.picking),
    }
  }
  if (!construction) {
    if (haul) haulerCommands(slots, haul, state.mode, page, actions)
    else {
      if (reserve) reserveCommands(slots, reserve, page, actions)
      if (request) requestCommands(slots, request, page, deal, actions)
    }
  }
  giftCommands(slots, state, page, actions)
  if (assembly) {
    slots[0] = {
      label: assembly.on ? t('common.turnOff') : t('common.turnOn'),
      good: assembly.recipe,
      lamp: assembly.on,
      title: assembly.on
        ? t('grid.plantOffTip')
        : t('grid.plantOnTip'),
      run: () => send({ type: 'work', building: assembly.plant, on: !assembly.on }),
    }
  }

  if (switchable && page === 'root' && !slots[SWITCH]) {
    slots[SWITCH] = {
      label: switchable.on ? t('common.turnOff') : t('common.turnOn'),
      lamp: switchable.on,
      title: switchable.on ? t('grid.switchOffTip') : t('grid.switchOnTip'),
      run: () => switchable.buildings.forEach((building) => send({ type: 'work', building, on: !switchable.on })),
    }
  }
  portCommands(slots, state, page, deal, ferry, !!step?.sell, actions)
  buildingCommands(slots, state, page, actions)
  return slots
}
