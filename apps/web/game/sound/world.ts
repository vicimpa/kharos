import { powerStates } from '@kharos/sim/economy'
import type { Audio } from '../../audio/mixer'
import type { SoundName } from '../../audio/bank/catalog'
import { HEARING, NOTICE_VOLUME, nearness, sideOf, type SoundOutput, type SoundScene } from './hearing'
import { createSoundEvents } from './events'
import { createSoundLoops } from './loops'

/** Раз во сколько секунд пересчитываются петли: они меняются плавно, и чаще не нужно. */
const PERIOD = 0.1
/** Громкость разовых звуков мира вблизи. */
const VOLUMES: Partial<Record<SoundName, number>> = {
  doorsLocked: 0.7, liftoff: 1.1, nukeBlast: 1.6, shieldHit: 0.35, shieldDown: 0.6, shieldUp: 0.35, gate: 0.45, built: 0.5, collapse: 0.45,
  deploy: 0.5, rollout: 0.45, crates: 0.35, paved: 0.25, radar: 0.1,
  warpIn: 0.58, shipBrake: 0.48, shipLand: 0.58, shipLoad: 0.38, shipLaunch: 0.5, shipBoost: 0.48, warpOut: 0.62,
  depleted: 0.4, powerOn: 0.35, powerOff: 0.35, cargo: 0.3, surrender: 0.6,
}
/** Чаще этого, в секундах, один звук не повторяется: ворота закрываются всей стеной, дороги ложатся пачкой. */
const MIN_GAP: Partial<Record<SoundName, number>> = {
  warpIn: 0.12, shipBrake: 0.12, shipLand: 0.12, shipLoad: 0.12, shipLaunch: 0.12, shipBoost: 0.12, warpOut: 0.12,
  gate: 0.15, paved: 0.2, crates: 0.15, shieldHit: 0.08, built: 0.2, rollout: 0.3, radar: 15, brownout: 10, countdown: 0.5, unitReady: 0.5, researched: 1, upgraded: 0.5,
  gift: 1, surrender: 5, powerOn: 0.15, powerOff: 0.15, cargo: 0.2, chat: 0.15, chatSystem: 0.15, coins: 0.3, delivered: 0.5,
}
/**
 * Скачок часов мира больше этого, в тиках, — новый мир или загрузка: всё, что появляется следующие SETTLE секунд, —
 * не события, а мир, который доходит по частям.
 */
const JUMP = 100
const SETTLE = 2

/** Однократные переходы слышны сразу, громкость петель меняется каждые PERIOD секунд. */
export function createWorldSounds(scene: SoundScene, audio: Pick<Audio, 'play' | 'loop'>) {
  let clock = 0
  let since = PERIOD
  let tick = -1
  let settled = 0
  let vision = scene.sim.vision
  let player = scene.player
  let states: ReturnType<typeof powerStates> = new Map()
  const last = new Map<SoundName, number>()

  function emit(name: SoundName, gain: number, pan: number) {
    if (clock - (last.get(name) ?? -Infinity) < (MIN_GAP[name] ?? 0)) return
    last.set(name, clock)
    audio.play(name, gain, pan)
  }
  const output: SoundOutput = {
    play(name, x, y, reach = HEARING, volume = 1) {
      const gain = (VOLUMES[name] ?? 0.4) * volume * nearness(scene, x, y, reach)
      if (gain > 0.01) emit(name, gain, sideOf(scene, x) * 0.8)
    },
    notice(name, volume = NOTICE_VOLUME) { emit(name, volume, 0) },
  }
  let events = createSoundEvents(scene, output)
  let loops = createSoundLoops(scene, audio, output)

  return {
    update(seconds: number) {
      clock += seconds
      const { sim } = scene
      if (vision !== sim.vision || player !== scene.player) {
        vision = sim.vision
        player = scene.player
        events = createSoundEvents(scene, output)
        loops = createSoundLoops(scene, audio, output)
        last.clear()
        since = PERIOD
        tick = -1
      }
      if (tick < 0 || Math.abs(sim.time.tick - tick) > JUMP) settled = clock + SETTLE
      if (tick !== sim.time.tick) {
        tick = sim.time.tick
        states = powerStates(sim)
      }
      const fresh = clock < settled
      const sites = events(clock, fresh, states)
      since += seconds
      if (since < PERIOD) return
      since = 0
      loops(clock, fresh, states, sites)
    },
  }
}
