import { SYNTH_RATE, soundPieces } from './samples'

/** Сообщения воркера звука: очередная запись либо окончание его части набора. */
export type SoundsMessage = { key: string; channels: Float32Array<ArrayBuffer>[] } | { done: true }

/** Каждому воркеру достаётся своя часть набора. Записи передаются без копирования. */
const worker = self as unknown as Worker
worker.onmessage = ({ data: keys }: MessageEvent<string[]>) => {
  const pieces = soundPieces()
  for (const key of keys) {
    const channels = pieces.get(key)!(SYNTH_RATE) as Float32Array<ArrayBuffer>[]
    const message: SoundsMessage = { key, channels }
    worker.postMessage(message, [...new Set(channels.map((channel) => channel.buffer))])
  }
  worker.postMessage({ done: true } satisfies SoundsMessage)
}
