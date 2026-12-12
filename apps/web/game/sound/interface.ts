import type { Audio } from '../../audio/mixer'
import type { SoundName } from '../../audio/bank/catalog'
import type { Entity } from '@kharos/engine/ecs'
import type { GameView } from '@kharos/sim'
import { Unit } from '@kharos/sim/components'
import { type Command, resolveOrder } from '@kharos/sim/orders'
import { GUI_PRESS, GRID_PRESS, type Press } from '../../ui/press'

/** Громкость звуков интерфейса: тише боя, но слышна поверх него. */
const VOLUME = 0.35
const HOVER_VOLUME = 0.12
/** Чаще этого, в секундах, выделение не звучит: протянутая рамка меняет его каждый кадр. */
const SELECT_GAP = 0.12

/** Какие приказы как звучат; остальные команды — молча: их и так сопровождает щелчок кнопки. */
const ORDER_SOUNDS: Partial<Record<Command['type'], SoundName>> = {
  move: 'order',
  patrol: 'order',
  route: 'order',
  collect: 'order',
  linkSupply: 'order',
  land: 'order',
  airlift: 'order',
  embark: 'order',
  stopAirlift: 'order',
  serve: 'order',
  pickup: 'order',
  haul: 'order',
  assist: 'order',
  attack: 'attackOrder',
  rally: 'place',
  build: 'place',
  pave: 'place',
  unpave: 'place',
  pipes: 'place',
  walls: 'place',
  wells: 'place',
}

/**
 * Звуки интерфейса: щелчок по кнопке, касание кнопки при наведении, вход в раздел, отказ у недоступной кнопки,
 * подтверждение приказов и выделение юнитов и зданий. Сцена передаёт приказы и отказы. Смена выделения
 * определяется при обновлении кадра.
 */
export function createInterfaceSounds(sim: GameView, audio: Audio) {
  const play = (name: SoundName, volume = VOLUME) => audio.play(name, volume, 0)

  const press = (event: Event) => {
    const { disabled, group, hover } = (event as CustomEvent<Press>).detail
    if (hover) play('hover', HOVER_VOLUME)
    else play(disabled ? 'deny' : group ? 'open' : 'click')
  }
  window.addEventListener(GRID_PRESS, press)
  window.addEventListener(GUI_PRESS, press)

  let selected = ''
  let clock = 0
  let selectedAt = -Infinity
  return {
    denied: () => play('deny'),
    command(player: number, command: Command) {
      // Контекстный приказ звучит по своей цели: атака, строительство или движение.
      let sound = ORDER_SOUNDS[command.type]
      if (command.type === 'order') sound = ORDER_SOUNDS[resolveOrder(sim, player, command.units as Entity[], command, undefined, false)[0]?.type ?? 'move'] ?? 'order'
      if (sound) play(sound)
    },
    /** Раз в кадр: выделение сменилось и в нём что-то есть — щелчок, у юнитов один, у здания другой. Снятое молчит. */
    update(seconds: number, selection: ReadonlySet<Entity>) {
      clock += seconds
      const key = [...selection].join(',')
      if (key === selected) return
      selected = key
      if (!selection.size || clock - selectedAt < SELECT_GAP) return
      selectedAt = clock
      play([...selection].some((entity) => sim.world.has(entity, Unit)) ? 'select' : 'selectBuilding')
    },
    destroy() {
      window.removeEventListener(GRID_PRESS, press)
      window.removeEventListener(GUI_PRESS, press)
    },
  }
}
