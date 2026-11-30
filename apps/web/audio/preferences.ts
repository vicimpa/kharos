/** Музыка играет в меню. Остальные каналы имеют отдельные шины в игровом микшере. */
export const GAME_CHANNELS = ['battle', 'world', 'interface'] as const
export const CHANNELS = ['music', ...GAME_CHANNELS] as const
export type Channel = (typeof CHANNELS)[number]

const MUTED_KEY = 'kharos.muted'
const VOLUME_KEY = 'kharos.volume'
const LEVEL_KEY = 'kharos.level.'

function read(key: string) {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}

function write(key: string, value: string) {
  try {
    localStorage.setItem(key, value)
  } catch {
    // Настройки текущего микшера действуют и без доступа к хранилищу.
  }
}

function gain(key: string) {
  const value = Number(read(key) ?? 1)
  return Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : 1
}

export const loadMuted = () => read(MUTED_KEY) === '1'
export const storeMuted = (muted: boolean) => write(MUTED_KEY, muted ? '1' : '0')
export const loadVolume = () => gain(VOLUME_KEY)
export const storeVolume = (volume: number) => write(VOLUME_KEY, String(volume))
export const loadLevel = (channel: Channel) => gain(LEVEL_KEY + channel)
export const storeLevel = (channel: Channel, value: number) => write(LEVEL_KEY + channel, String(value))
