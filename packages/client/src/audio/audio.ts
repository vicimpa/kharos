import { createAmbience, type Ambience, type Mood } from './ambience'
import { createFlight, type Flight, type Noises } from './flight'
import { NOISE_SECONDS, REVERB_KEY, distantKey, loopKey, motorKey, noiseKey, runningKey, soundKey } from './bank'
import { createContext, soundBuffer } from './loadSounds'
import { MOTOR_NAMES, RUNNING_NAMES, type MotorName, type RunningName } from './motorSynth'
import { createMotorVoice, type MotorBuffers, type MotorVoice } from './motorVoice'
import { ALL_LOOP_NAMES, ALL_SOUND_NAMES, INTERFACE_SOUNDS, WORLD_SOUND_NAMES, type LoopName, type SoundName } from './sounds'
import { DISTANT_NAMES, SOUND_VARIANTS } from './synth'

/** Больше звуков разом не звучит: в большом бою остальные пропускаются. */
const MAX_VOICES = 32
/** Общая громкость. */
const MASTER = 0.6
/** На сколько звук случайно выше или ниже: одинаковые выстрелы подряд не звучат как запись. */
const DETUNE = 0.08
const STORAGE_KEY = 'kharos.muted'
/** Доля громкости, пока поверх игры открыто меню. */
const DIMMED = 0.25
const VOLUME_KEY = 'kharos.volume'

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

/** Выключен ли звук по выбору игрока. Меню читает и меняет его до того, как звук создан. */
export const loadMuted = () => {
  try {
    return localStorage.getItem(STORAGE_KEY) === '1'
  } catch {
    return false
  }
}

export const storeMuted = (value: boolean) => {
  try {
    localStorage.setItem(STORAGE_KEY, value ? '1' : '0')
  } catch {
    // Без хранилища выбор живёт до перезагрузки.
  }
}

/** Громкость по выбору игрока, от 0 до 1. */
export const loadVolume = () => {
  try {
    const value = Number(localStorage.getItem(VOLUME_KEY) ?? 1)
    return Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : 1
  } catch {
    return 1
  }
}

export const storeVolume = (value: number) => {
  try {
    localStorage.setItem(VOLUME_KEY, String(value))
  } catch {
    // Без хранилища выбор живёт до перезагрузки.
  }
}

/** Группы звука со своей громкостью: каждая ещё и под общей. */
export const CHANNELS = [
  { channel: 'music' },
  { channel: 'battle' },
  { channel: 'world' },
  { channel: 'interface' },
] as const
export type Channel = (typeof CHANNELS)[number]['channel']
const LEVEL_KEY = 'kharos.level.'

/** Громкость группы по выбору игрока, от 0 до 1. */
export const loadLevel = (channel: Channel) => {
  try {
    const value = Number(localStorage.getItem(LEVEL_KEY + channel) ?? 1)
    return Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : 1
  } catch {
    return 1
  }
}

export const storeLevel = (channel: Channel, value: number) => {
  try {
    localStorage.setItem(LEVEL_KEY + channel, String(value))
  } catch {
    // Без хранилища выбор живёт до перезагрузки.
  }
}

let pressed = false
/** Игрок нажал «Продолжить» на экране загрузки: после этого браузер разрешает звук. */
export const markActivated = () => {
  pressed = true
}

/**
 * Нажимал ли игрок что-нибудь на этой странице: тогда браузер разрешает звук сразу, без нового нажатия. Так звук
 * не молчит при переходе из меню в игру и обратно. Браузер без userActivation узнаёт это по кнопке экрана загрузки;
 * если звук он всё же не пустил, его будит следующее нажатие.
 */
export const wasActivated = () => pressed || ((navigator as { userActivation?: { hasBeenActive: boolean } }).userActivation?.hasBeenActive ?? false)

/**
 * Звук игры. Браузер не даёт играть звук, пока игрок ничего не нажал, поэтому голоса заводятся при первом его
 * действии: из записей, синтезированных заранее (см. loadSounds.ts), — петли, ветер полёта (flight.ts) и фон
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
    const Context = window.AudioContext ?? (window as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
    if (!Context) return
    context = createContext(Context)
    // Компрессор не даёт залпу перегрузить звук.
    const compressor = context.createDynamicsCompressor()
    compressor.threshold.value = -18
    compressor.ratio.value = 6
    compressor.connect(context.destination)
    master = context.createGain()
    master.gain.value = level()
    master.connect(compressor)
    // Группы: бой, мир (ветер, даль, полёт, работа зданий и техники) и интерфейс — каждая со своей громкостью.
    for (const channel of ['battle', 'world', 'interface'] as const) {
      const bus = context.createGain()
      bus.gain.value = loadLevel(channel)
      bus.connect(master)
      buses.set(channel, bus)
    }
    const world = buses.get('world')!
    // Все записи уже синтезированы (см. loadSounds.ts): остаётся завести из них голоса.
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
    const noises = Object.fromEntries(NOISE_SECONDS.map(([color]) => [color, soundBuffer(noiseKey(color))])) as unknown as Noises
    const distant = new Map(DISTANT_NAMES.map((name) => [name, Array.from({ length: SOUND_VARIANTS }, (_, variant) => soundBuffer(distantKey(name, variant)))]))
    flight = createFlight(context, world, noises)
    ambience = createAmbience(context, world, noises, soundBuffer(REVERB_KEY, context.sampleRate), distant)
  }
  const events = ['pointerdown', 'pointerup', 'keydown'] as const
  for (const event of events) window.addEventListener(event, start)
  if (wasActivated()) start()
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
      for (const event of events) window.removeEventListener(event, start)
      document.removeEventListener('visibilitychange', onVisibility)
      void context?.close()
      context = null
    },
  }
}
