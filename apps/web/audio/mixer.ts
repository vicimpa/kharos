import { createAmbience, type Ambience, type Mood } from './ambience'
import { createFlight, type Flight, type NoiseBuffer } from './flight'
import { REVERB_KEY, distantKey, loopKey, motorKey, noiseKey, runningKey, soundKey } from './bank/samples'
import { createContext, onAudioGesture } from './context'
import { soundBuffer } from './bank/load'
import { GAME_CHANNELS, loadLevel, loadMuted, loadVolume, storeMuted, storeVolume, type Channel } from './preferences'
import { MOTOR_NAMES, RUNNING_NAMES, type MotorName, type RunningName } from './synth/motors'
import { createMotorVoice, type MotorBuffers, type MotorVoice } from './motorVoice'
import { ALL_LOOP_NAMES, ALL_SOUND_NAMES, INTERFACE_SOUNDS, WORLD_SOUND_NAMES, type LoopName, type SoundName } from './bank/catalog'
import { DISTANT_NAMES, SOUND_VARIANTS } from './synth/common'

/** Больше звуков разом не звучит: в большом бою остальные пропускаются. */
const MAX_VOICES = 32
/** Общая громкость. */
const MASTER = 0.6
/** На сколько звук случайно выше или ниже: одинаковые выстрелы подряд не звучат как запись. */
const DETUNE = 0.08
/** Доля громкости, пока поверх игры открыто меню. */
const DIMMED = 0.25

export interface Audio {
  /** Звучит звук name громкостью volume (0..1) и в стороне pan: -1 — слева, 1 — справа. */
  play(name: SoundName, volume: number, pan: number): void
  /** Фоновая петля name звучит громкостью volume (0 — молчит) в стороне pan. Меняется плавно, сколько ни зови. */
  loop(name: LoopName, volume: number, pan: number): void
  /**
   * Свой голос мотора для машины, которую слышно отдельно: running — чем звучит её ход, squeal — скрипит ли она
   * разворотом: гусеницы — скрежетом траков, колёса — визгом шин. null — звук ещё не готов: тогда машину слышно в общей петле.
   */
  motor(name: MotorName, running: RunningName | null, squeal: boolean): MotorVoice | null
  /** Раз в кадр: ветер полёта камеры, speed — от 0 (стоит) до 1 (несётся во весь опор). */
  flight(seconds: number, speed: number): void
  /** Раз в кадр: фон мира под погоду и высоту камеры. */
  ambience(seconds: number, mood: Mood): void
  /** Включён ли звук: выбор игрока хранится в браузере. */
  muted: boolean
  /** Громкость от 0 до 1, тоже из браузера. */
  volume: number
  /** Приглушено: открыто меню поверх игры. Не запоминается. */
  dimmed: boolean
  /** Перечитывает из браузера выключение, громкость и громкость групп: их поменяли в настройках. */
  refresh(): void
  destroy(): void
}

/**
 * Звук игры. Браузер не даёт играть звук, пока игрок ничего не нажал, поэтому голоса заводятся при первом его
 * действии: из записей, синтезированных заранее (см. bank/load.ts), — петли, ветер полёта (flight.ts) и фон
 * (ambience.ts). До этого play, flight и ambience ничего не делают. Звук не стоит и в скрытой вкладке.
 */
export function createAudio(): Audio {
  let context: AudioContext | null = null
  let master: GainNode | null = null
  const buffers = new Map<SoundName, AudioBuffer[]>()
  let flight: Flight | null = null
  let ambience: Ambience | null = null
  const motors = new Map<MotorName, MotorBuffers>()
  const runnings = new Map<RunningName, AudioBuffer>()
  const buses = new Map<Channel, GainNode>()
  let voices = 0
  const loops = new Map<LoopName, { gain: GainNode; panner: StereoPannerNode }>()
  /** Как быстро петля догоняет новую громкость, в секундах: без этого она бы щёлкала. */
  const GLIDE = 0.25
  let muted = loadMuted()
  let volume = loadVolume()
  let dimmed = false
  const level = () => (muted ? 0 : MASTER * volume * (dimmed ? DIMMED : 1))

  const start = () => {
    if (context) {
      if (context.state !== 'running') void context.resume()
      return
    }
    context = createContext()
    if (!context) return
    // Компрессор не даёт залпу перегрузить звук.
    const compressor = context.createDynamicsCompressor()
    compressor.threshold.value = -18
    compressor.ratio.value = 6
    compressor.connect(context.destination)
    master = context.createGain()
    master.gain.value = level()
    master.connect(compressor)
    // Группы: бой, мир (ветер, даль, полёт, работа зданий и техники) и интерфейс — каждая со своей громкостью.
    for (const channel of GAME_CHANNELS) {
      const bus = context.createGain()
      bus.gain.value = loadLevel(channel)
      bus.connect(master)
      buses.set(channel, bus)
    }
    const world = buses.get('world')!
    // Все записи уже синтезированы (см. bank/load.ts): остаётся завести из них голоса.
    for (const name of ALL_SOUND_NAMES) buffers.set(name, Array.from({ length: SOUND_VARIANTS }, (_, variant) => soundBuffer(soundKey(name, variant))))
    for (const name of ALL_LOOP_NAMES) {
      const buffer = soundBuffer(loopKey(name))
      const source = context.createBufferSource()
      source.buffer = buffer
      source.loop = true
      const gain = context.createGain()
      gain.gain.value = 0
      const panner = context.createStereoPanner()
      source.connect(gain).connect(panner).connect(world)
      // Петли разной длины начинаются вразнобой: так их стыки не совпадают.
      source.start(0, Math.random() * buffer.duration)
      loops.set(name, { gain, panner })
    }
    for (const name of RUNNING_NAMES) runnings.set(name, soundBuffer(runningKey(name)))
    for (const name of MOTOR_NAMES) motors.set(name, { idle: soundBuffer(motorKey(name, false)), load: soundBuffer(motorKey(name, true)) })
    const noise: NoiseBuffer = color => soundBuffer(noiseKey(color))
    const distant = new Map(DISTANT_NAMES.map((name) => [name, Array.from({ length: SOUND_VARIANTS }, (_, variant) => soundBuffer(distantKey(name, variant)))]))
    flight = createFlight(context, world, noise)
    ambience = createAmbience(context, world, noise, soundBuffer(REVERB_KEY, context.sampleRate), distant)
  }
  const stopGestures = onAudioGesture(start)
  // Звук идёт и в скрытой вкладке: кадры игры там идут по таймеру (см. frames.ts). Если браузер или система всё же
  // остановили звук, вернувшаяся вкладка его будит.
  const onVisibility = () => {
    if (context && !document.hidden && context.state !== 'running') void context.resume()
  }
  document.addEventListener('visibilitychange', onVisibility)

  return {
    play(name, volume, pan) {
      if (!context || !master || muted || context.state !== 'running' || voices >= MAX_VOICES || volume <= 0.01) return
      const variants = buffers.get(name)
      if (!variants) return
      const source = context.createBufferSource()
      source.buffer = variants[Math.floor(Math.random() * variants.length)]
      source.playbackRate.value = 1 + (Math.random() * 2 - 1) * DETUNE
      const gain = context.createGain()
      gain.gain.value = volume
      const panner = context.createStereoPanner()
      panner.pan.value = Math.max(-1, Math.min(1, pan))
      source.connect(gain).connect(panner).connect(buses.get(INTERFACE_SOUNDS.has(name) ? 'interface' : WORLD_SOUND_NAMES.has(name) ? 'world' : 'battle')!)
      voices++
      source.onended = () => {
        voices--
        source.disconnect()
        gain.disconnect()
        panner.disconnect()
      }
      source.start()
    },
    loop(name, volume, pan) {
      const voice = loops.get(name)
      if (!context || !voice) return
      voice.gain.gain.setTargetAtTime(Math.max(0, volume), context.currentTime, GLIDE)
      voice.panner.pan.setTargetAtTime(Math.max(-1, Math.min(1, pan)), context.currentTime, GLIDE)
    },
    motor(name, running, squeal) {
      const buffers = motors.get(name)
      if (!context || context.state !== 'running' || !buffers || (running && !runnings.has(running))) return null
      return createMotorVoice(context, buses.get('world')!, buffers, running ? runnings.get(running)! : null, squeal ? (runnings.get(running === 'clatter' ? 'squeal' : 'screech') ?? null) : null)
    },
    flight(seconds, speed) {
      if (context?.state === 'running') flight?.update(seconds, speed)
    },
    ambience(seconds, mood) {
      if (context?.state === 'running') ambience?.update(seconds, mood)
    },
    get muted() {
      return muted
    },
    set muted(value) {
      muted = value
      storeMuted(value)
      if (master) master.gain.value = level()
    },
    get volume() {
      return volume
    },
    get dimmed() {
      return dimmed
    },
    set dimmed(value) {
      dimmed = value
      if (master) master.gain.value = level()
    },
    refresh() {
      muted = loadMuted()
      volume = loadVolume()
      if (master) master.gain.value = level()
      for (const [channel, bus] of buses) bus.gain.value = loadLevel(channel)
    },
    set volume(value) {
      volume = value
      storeVolume(value)
      if (master) master.gain.value = level()
    },
    destroy() {
      stopGestures()
      document.removeEventListener('visibilitychange', onVisibility)
      void context?.close()
      context = null
    },
  }
}
