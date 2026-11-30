import type { Audio } from '../audio/audio'
import type { SoundName } from '../audio/sounds'
import type { Entity } from '@kharos/engine/ecs'
import { Unit, resolveOrder, type Command, type Sim } from '@kharos/sim'
import { GUI_PRESS, type GuiPress } from '../gui/ui'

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

/** Событие окна: нажата клавиша сетки команд. Сетка шлёт его, звук слушает — так им не нужно знать друг о друге. */
export const GRID_PRESS = 'kharos:grid-press'
export interface GridPress {
  disabled: boolean
  /** Клавиша открывает раздел, а не действие. */
  group: boolean
}

/**
 * Звуки интерфейса: щелчок по кнопке, касание кнопки при наведении, вход в раздел, отказ у недоступной кнопки,
 * подтверждение приказов и выделение юнитов и зданий. Сцена передаёт приказы и отказы. Смена выделения
 * определяется при обновлении кадра.
 */
export function createInterfaceSounds(sim: Sim, audio: Audio) {
  const play = (name: SoundName, volume = VOLUME) => audio.play(name, volume, 0)

  const key = (event: Event) => {
    const { disabled, group } = (event as CustomEvent<GridPress>).detail
    play(disabled ? 'deny' : group ? 'open' : 'click')
  }
  const gui = (event: Event) => {
    const { disabled, group, hover } = (event as CustomEvent<GuiPress>).detail
    if (hover) play('hover', HOVER_VOLUME)
    else play(disabled ? 'deny' : group ? 'open' : 'click')
  }
  window.addEventListener(GRID_PRESS, key)
  window.addEventListener(GUI_PRESS, gui)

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
      window.removeEventListener(GRID_PRESS, key)
      window.removeEventListener(GUI_PRESS, gui)
    },
  }
}
