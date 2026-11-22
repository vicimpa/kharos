/** Генератор случайных чисел от 0 до 1 с зерном: один вариант звука всегда одинаков. */
export function random(seed: number) {
  let state = (seed * 2654435761) >>> 0 || 1
  return () => {
    state ^= state << 13
    state ^= state >>> 17
    state ^= state << 5
    return (state >>> 0) / 4294967296
  }
}

/** Однополюсный фильтр. Частота среза в герцах может меняться на каждом сэмпле. */
export function lowpass(rate: number, cutoff: number | (() => number)) {
  const factor = (frequency: number) => 1 - Math.exp((-2 * Math.PI * frequency) / rate)
  const fixed = typeof cutoff === 'number' ? factor(cutoff) : 0
  let last = 0
  return (input: number) => {
    const k = typeof cutoff === 'number' ? fixed : factor(cutoff())
    last += (input - last) * k
    return last
  }
}

export function highpass(rate: number, cutoff: number) {
  const low = lowpass(rate, cutoff)
  return (input: number) => input - low(input)
}

/** Резонатор: полоса шириной frequency / q вокруг frequency, на ней усиление — единица. Удар по нему звенит. */
export function bandpass(rate: number, frequency: number, q: number) {
  const w = (2 * Math.PI * frequency) / rate
  const alpha = Math.sin(w) / (2 * q)
  const a0 = 1 + alpha
  const a1 = (-2 * Math.cos(w)) / a0
  const a2 = (1 - alpha) / a0
  const b = alpha / a0
  let x1 = 0
  let x2 = 0
  let y1 = 0
  let y2 = 0
  return (input: number) => {
    const output = b * (input - x2) - a1 * y1 - a2 * y2
    x2 = x1
    x1 = input
    y2 = y1
    y1 = output
    return output
  }
}

function normalize(samples: Float32Array) {
  let peak = 0
  for (const sample of samples) peak = Math.max(peak, Math.abs(sample))
  if (peak > 0) {
    for (let i = 0; i < samples.length; i++) samples[i] /= peak
  }
  return samples
}

/** Звук длиной seconds: sample(t, noise) — значение в момент t секунд; noise — белый шум этого варианта. */
export function render(rate: number, seconds: number, variant: number, sample: (t: number, noise: () => number) => number) {
  const next = random(variant + 1)
  const noise = () => next() * 2 - 1
  const data = new Float32Array(Math.ceil(rate * seconds))
  for (let i = 0; i < data.length; i++) data[i] = sample(i / rate, noise)
  // Без щелчка в конце: последние миллисекунды гаснут.
  const tail = Math.min(data.length, Math.round(rate * 0.01))
  for (let i = 0; i < tail; i++) data[data.length - 1 - i] *= i / tail
  return normalize(data)
}

/** Затухание: за time секунд звук стихает в e раз. */
export const decay = (t: number, time: number) => Math.exp(-t / time)
/** Быстрая атака за attack секунд, чтобы не щёлкало начало. */
export const attack = (t: number, time: number) => Math.min(1, t / time)

/** Четверть секунды в конце петли подмешивается к началу для плавного стыка. */
export function loop(rate: number, seconds: number, sample: (t: number, noise: () => number) => number) {
  const fade = Math.round(rate * 0.25)
  const length = Math.ceil(rate * seconds)
  const next = random(7)
  const noise = () => next() * 2 - 1
  const raw = new Float32Array(length + fade)
  for (let i = 0; i < raw.length; i++) raw[i] = sample(i / rate, noise)
  const data = raw.slice(0, length)
  for (let i = 0; i < fade; i++) {
    const k = i / fade
    data[i] = data[i] * k + raw[length + i] * (1 - k)
  }
  return normalize(data)
}

/** Удары раз в period секунд со сдвигом offset: огибающая каждого гаснет за time. */
export const pulse = (t: number, period: number, time: number, offset = 0) => decay((((t - offset) % period) + period) % period, time)

/** Металл: звонкие неровные обертоны от основы base, гаснут за time; возвращает сэмпл от времени удара. */
export function metal(base: number, time: number, seed: number) {
  const next = random(seed)
  const ratios = [1, 2.32 + next() * 0.2, 3.89 + next() * 0.3, 5.61 + next() * 0.4, 7.13 + next() * 0.5]
  return (t: number) => {
    let output = 0
    for (let i = 0; i < ratios.length; i++) {
      const overtone = Math.sin(2 * Math.PI * base * ratios[i] * t)
      output += overtone * decay(t, time / (1 + i * 0.6)) / (1 + i * 0.7)
    }
    return output
  }
}

/** Лязг: удар металла о металл в момент at секунд, громкостью level. */
export function clangAt(rate: number, at: number, base: number, level: number, seed: number) {
  const ring = metal(base, 0.25, seed)
  const thud = lowpass(rate, 220)
  return (t: number, n: number) => (t < at ? thud(0) : ring(t - at) * level + thud(n * decay(t - at, 0.02)) * level * 3)
}
