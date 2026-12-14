import { COMBAT_SOUNDS } from './combat'
import { attack, bandpass, clangAt, decay, highpass, lowpass, metal, pulse, random, render } from './dsp'


/** Ворота: шипит гидравлика, створка едет и встаёт с лязгом. */
function gate(rate: number, variant: number) {
  const hiss = bandpass(rate, 2500, 1)
  const whine = lowpass(rate, 400)
  const clang = clangAt(rate, 0.55, 120, 0.7, variant + 1401)
  return render(rate, 1, variant, (t, noise) => {
    const n = noise()
    const moving = t < 0.55 ? attack(t, 0.05) : 0
    const motor = Math.sin(2 * Math.PI * 110 * t) * 0.25 + whine(n) * 0.6
    return hiss(n) * moving * 0.6 + motor * moving + clang(t, n)
  })
}

/** Здание достроено: последний удар — затянутый болт, глухой удар и короткий звонкий аккорд металла. */
function built(rate: number, variant: number) {
  const ratchet = bandpass(rate, 3000, 4)
  const clang = clangAt(rate, 0.22, 160, 0.8, variant + 1501)
  return render(rate, 1, variant, (t, noise) => {
    const n = noise()
    const clicks = t < 0.2 ? pulse(t, 0.035, 0.003) : 0
    return ratchet(n * clicks) * 3 + clang(t, n)
  })
}

/**
 * MCV разворачивается: гидравлика воет и шипит, опоры встают с ударами, щёлкают замки — три с лишним секунды,
 * как и само разворачивание.
 */
function deploy(rate: number, variant: number) {
  const hiss = bandpass(rate, 2200, 1)
  const clangs = [0.5, 1.4, 2.2, 3].map((at, i) => clangAt(rate, at, 90 + i * 25, 0.7, variant + 1601 + i))
  let phase = 0
  return render(rate, 3.4, variant, (t, noise) => {
    const n = noise()
    phase += (2 * Math.PI * (180 + 90 * Math.sin(Math.PI * Math.min(1, t / 3)))) / rate
    const servo = (((phase / (2 * Math.PI)) % 1) * 2 - 1) * 0.12 * attack(t, 0.1) * Math.min(1, (3.2 - t) / 0.2)
    let output = servo + hiss(n) * pulse(t, 0.9, 0.25, 0.3) * 0.5
    for (const clang of clangs) output += clang(t, n)
    return output
  })
}

/** Машина выехала из завода: шипит воротина, лязгает и катится рольставня. */
function rollout(rate: number, variant: number) {
  const hiss = highpass(rate, 2000)
  const rattle = bandpass(rate, 1100, 3)
  const clang = clangAt(rate, 0.5, 130, 0.5, variant + 1701)
  return render(rate, 0.9, variant, (t, noise) => {
    const n = noise()
    const shutter = t < 0.5 ? pulse(t, 0.045, 0.006) * attack(t, 0.05) : 0
    return hiss(n) * decay(t, 0.08) * 0.8 + rattle(n * shutter) * 4 + clang(t, n)
  })
}

/** Груз упал на землю: глухой удар ящиков и стук. */
function crates(rate: number, variant: number) {
  const thud = lowpass(rate, 260)
  const wood = bandpass(rate, 600, 4)
  return render(rate, 0.5, variant, (t, noise) => {
    const n = noise()
    const hits = decay(t, 0.03) + (t > 0.09 ? decay(t - 0.09, 0.02) * 0.6 : 0)
    return thud(n * hits) * 4 + wood(n * hits) * 2
  })
}

/** Покрытие легло: плотный шлепок бетона и скрежет мастерка. */
function paved(rate: number, variant: number) {
  const slap = lowpass(rate, 400)
  const scrape = bandpass(rate, 2500, 2)
  return render(rate, 0.45, variant, (t, noise) => {
    const n = noise()
    return slap(n) * decay(t, 0.04) * 3 + scrape(n) * (t > 0.08 ? attack(t - 0.08, 0.05) * decay(t - 0.08, 0.1) : 0) * 0.8
  })
}

/** Радар: мягкий звон импульса, уходящий эхом. */
function radar(rate: number, variant: number) {
  let phase = 0
  return render(rate, 1.6, variant, (t) => {
    phase += (2 * Math.PI * 1320 * (1 - 0.03 * t) * (1 + variant * 0.008)) / rate
    const echo = t > 0.4 ? decay(t - 0.4, 0.3) * 0.3 : 0
    return Math.sin(phase) * (attack(t, 0.003) * decay(t, 0.15) + echo)
  })
}

/** Сеть перегружена: свет мигает — гул проседает и рвётся. */
function brownout(rate: number, variant: number) {
  let phase = 0
  return render(rate, 1.2, variant, (t) => {
    phase += (2 * Math.PI * (100 - 40 * Math.min(1, t / 0.8)) * (1 + variant * 0.015)) / rate
    const flicker = t < 0.6 ? 0.4 + 0.6 * (Math.sin(2 * Math.PI * 9 * t) > -0.2 ? 1 : 0) : 1
    return (Math.sin(phase) + Math.sign(Math.sin(phase)) * 0.25 + Math.sin(phase * 3) * 0.2) * flicker * decay(t, 0.45) * attack(t, 0.01)
  })
}

/** Тон-колокольчик для уведомлений: ноты notes по очереди через gap, каждая звенит ring секунд. */
function chime(rate: number, variant: number, notes: number[], gap: number, ring: number) {
  return render(rate, gap * (notes.length - 1) + ring * 3, variant, (t) => {
    let output = 0
    notes.forEach((note, i) => {
      const local = t - i * gap
      if (local < 0) return
      const frequency = note * (1 + variant * 0.003)
      output += (Math.sin(2 * Math.PI * frequency * local) + Math.sin(2 * Math.PI * frequency * 2.76 * local) * 0.2 * decay(local, ring / 3)) * attack(local, 0.004) * decay(local, ring)
    })
    return output
  })
}

/** Отсчёт перед ядерным ударом: короткий высокий писк. */
function beep(rate: number, variant: number) {
  let phase = 0
  return render(rate, 0.12, variant, (t) => {
    phase += (2 * Math.PI * 1760 * (1 + variant * 0.005)) / rate
    return (Math.sin(phase) * 0.8 + Math.sign(Math.sin(phase)) * 0.2) * attack(t, 0.003) * Math.min(1, (0.12 - t) / 0.02)
  })
}


/** Лазер попал: шипение прожжённого металла — шум, который тает, с тонким звоном. */
function sizzle(rate: number, variant: number) {
  const hiss = highpass(rate, 3500)
  let phase = variant
  return render(rate, 0.35, variant, (t, noise) => {
    phase += (2 * Math.PI * 2600) / rate
    return hiss(noise()) * attack(t, 0.005) * decay(t, 0.1) * 1.2 + Math.sin(phase) * decay(t, 0.05) * 0.2
  })
}

/** Огонь лизнул цель: потрескивание горящего — щелчки поверх тихого гула пламени. */
function burn(rate: number, variant: number) {
  const next = random(variant + 3101)
  const roar = lowpass(rate, 500)
  const pop = bandpass(rate, 1800, 2)
  return render(rate, 0.5, variant, (t, noise) => {
    const n = noise()
    const crack = next() < 0.004 ? 1 : 0
    return roar(n) * decay(t, 0.2) * 1.4 + pop(crack) * 4 * decay(t, 0.3)
  })
}

/** Разряд ударил в цель: сухой щелчок и треск. */
function zap(rate: number, variant: number) {
  const snap = highpass(rate, 2000)
  const body = bandpass(rate, 700, 2)
  return render(rate, 0.18, variant, (t, noise) => {
    const n = noise()
    return snap(n) * decay(t, 0.008) * 1.5 + body(n) * decay(t, 0.03) * (0.6 + 0.4 * Math.sign(Math.sin(2 * Math.PI * 90 * t)))
  })
}

/** На входе в систему слышен нисходящий свист и раскрытие перехода, при уходе — короткое схлопывание. */
function warp(rate: number, variant: number, arriving: boolean) {
  const peak = arriving ? 0.43 : 0.19
  const tuning = 0.96 + random(variant + 3101)() * 0.08
  const air = bandpass(rate, 1800 * tuning, 1.4)
  const rumble = lowpass(rate, 170)
  let phase = 0
  return render(rate, arriving ? 1.25 : 1, variant, (t, noise) => {
    const n = noise()
    const offset = t - peak
    const sweep = Math.min(1, t / (peak + 0.21))
    phase += 2 * Math.PI * tuning * (100 + 940 * (arriving ? 1 - sweep : sweep) ** 2) / rate
    const swell = offset < 0 ? (t / peak) ** 2 : decay(offset, arriving ? 0.16 : 0.055)
    const snap = offset < 0 ? 0 : decay(offset, 0.035)
    const tail = offset < 0 ? 0 : decay(offset, 0.23)
    const bass = Math.sin(2 * Math.PI * (58 * offset + 5 * (1 - decay(Math.max(0, offset), 0.05))))
    return (Math.sin(phase) * 0.25 + air(n) * 0.85) * swell + n * snap * 0.85 + (bass * 0.55 + rumble(n) * 2.8) * tail
  })
}

/** Шум потока и две турбины с небольшой расстройкой. На посадке слышно включение тормозных двигателей. */
function engines(rate: number, variant: number, phase: 'brake' | 'lift' | 'boost') {
  const duration = phase === 'brake' ? 2.4 : phase === 'lift' ? 1.08 : 1.52
  const tuning = 0.96 + random(variant + 3150)() * 0.08
  let power = 0
  const roar = lowpass(rate, () => 270 + 1850 * power)
  const deep = lowpass(rate, 110)
  const vent = bandpass(rate, 1300, 1.6)
  let angle = 0
  return render(rate, duration, variant, (t, noise) => {
    const n = noise()
    const u = t / duration
    power = phase === 'brake' ? (1 - u) ** 2 : phase === 'lift' ? 0.4 * u : 0.4 + 0.6 * u ** 2
    angle += 2 * Math.PI * tuning * (78 + 228 * power) / rate
    const turbines = Math.sin(angle) + 0.55 * Math.sin(angle * 2.016)
    const thrust = roar(n) * 1.8 + deep(n) * 2.8 + turbines * 0.12
    const brake = phase === 'brake' ? Math.exp(-(((t - 1.45) / 0.27) ** 2)) : 0
    const envelope = attack(t, phase === 'lift' ? 0.38 : 0.1) * attack(duration - t, 0.2)
    return (thrust * (0.45 + power) + vent(n) * brake * 0.65) * envelope
  })
}

/** Шасси касается платформы, амортизаторы сбрасывают давление. */
function shipLand(rate: number, variant: number) {
  const touch = clangAt(rate, 0.005, 96, 0.85, variant + 3160)
  const hiss = highpass(rate, 2600)
  return render(rate, 0.74, variant, (t, noise) => {
    const n = noise()
    const vent = Math.max(0, t - 0.075)
    return touch(t, n) + hiss(n) * attack(vent, 0.03) * decay(vent, 0.18) * 0.55
  })
}

/** Замки трюма срабатывают по очереди вместе с огнями на крышке. */
function shipLoad(rate: number, variant: number) {
  const locks = [0.02, 0.25, 0.48].map((at, i) => clangAt(rate, at, 255 - 36 * i, 0.55, variant + 3170 + i))
  const servo = bandpass(rate, 690, 3)
  return render(rate, 0.88, variant, (t, noise) => {
    const n = noise()
    let output = servo(n) * attack(t, 0.04) * Math.max(0, 1 - t / 0.55)
    for (const lock of locks) output += lock(t, n)
    return output
  })
}

/** Деньги пришли: звон монет — несколько ярких металлических ударов вразнобой. */
function coins(rate: number, variant: number) {
  const next = random(variant + 3201)
  const hits = Array.from({ length: 5 }, (_, i) => ({ at: i * 0.05 + next() * 0.03, ring: metal(2400 + next() * 900, 0.08, variant * 10 + i) }))
  return render(rate, 0.6, variant, (t) => {
    let output = 0
    for (const hit of hits) if (t >= hit.at) output += hit.ring(t - hit.at)
    return output
  })
}

/** Подарок: звонкий восходящий перебор. */
function gift(rate: number, variant: number) {
  return chime(rate, variant, [523, 659, 784, 1047, 1319], 0.06, 0.3)
}

/** Поражение: тяжёлый низкий аккорд, который сползает вниз и гаснет. */
function defeat(rate: number, variant: number) {
  const notes = [110, 130.8, 164.8]
  return render(rate, 4, variant, (t) => {
    const slide = (1 - 0.06 * Math.min(1, t / 3)) * (1 + variant * 0.006)
    let output = 0
    for (const note of notes) {
      const f = note * slide
      output += (Math.sin(2 * Math.PI * f * t) + Math.sin(2 * Math.PI * f * 2 * t) * 0.3 + Math.sin(2 * Math.PI * f * 3 * t) * 0.12) / notes.length
    }
    return output * attack(t, 0.15) * decay(t, 1.4)
  })
}

/** Капитуляция: долгий низкий гудок сирены — база гибнет волной. */
function surrender(rate: number, variant: number) {
  let phase = 0
  return render(rate, 3, variant, (t) => {
    phase += (2 * Math.PI * (150 + 40 * Math.sin(Math.PI * Math.min(1, t / 3))) * (1 + variant * 0.01)) / rate
    return (Math.sin(phase) + Math.sign(Math.sin(phase)) * 0.2 + Math.sin(phase * 1.5) * 0.3) * attack(t, 0.3) * Math.min(1, (3 - t) / 0.6)
  })
}

/** Месторождение выработано: бур сбегает с оборотов и глохнет, два низких тона. */
function depleted(rate: number, variant: number) {
  const grit = lowpass(rate, 900)
  let phase = 0
  return render(rate, 1.4, variant, (t, noise) => {
    phase += (2 * Math.PI * 95 * decay(t, 0.5)) / rate
    const drill = ((((phase / (2 * Math.PI)) % 1) * 2 - 1) * 0.4 + grit(noise())) * decay(t, 0.35)
    const tones = (t > 0.5 ? Math.sin(2 * Math.PI * 330 * t) * decay(t - 0.5, 0.15) : 0) + (t > 0.75 ? Math.sin(2 * Math.PI * 247 * t) * decay(t - 0.75, 0.25) : 0)
    return drill + tones * 0.5
  })
}

/** Рубильник: щелчок и гул, который уходит вниз (выключили) или поднимается (включили). */
function power(rate: number, variant: number, on: boolean) {
  const click = bandpass(rate, 1500, 3)
  let phase = 0
  return render(rate, 0.8, variant, (t, noise) => {
    const sweep = on ? Math.min(1, t / 0.5) : 1 - Math.min(1, t / 0.6)
    phase += (2 * Math.PI * (40 + 80 * sweep)) / rate
    const hum = (Math.sin(phase) + Math.sin(phase * 2) * 0.4) * (on ? attack(t, 0.1) * Math.min(1, (0.8 - t) / 0.3) : decay(t, 0.3))
    return click(noise()) * decay(t, 0.006) * 4 + hum * 0.6
  })
}

/** Кузов полон или пуст: глухой удар груза о металл. */
function cargo(rate: number, variant: number) {
  const thud = lowpass(rate, 220)
  const ring = metal(260 + variant * 20, 0.12, variant + 3301)
  return render(rate, 0.4, variant, (t, noise) => thud(noise()) * decay(t, 0.03) * 3 + ring(t) * 0.35)
}

export const WORLD_SOUNDS = {
  ...COMBAT_SOUNDS,
  gate,
  built,
  deploy,
  rollout,
  crates,
  paved,
  radar,
  brownout,
  countdown: beep,
  unitReady: (rate: number, variant: number) => chime(rate, variant, [660, 880], 0.08, 0.2),
  researched: (rate: number, variant: number) => chime(rate, variant, [523, 659, 784, 1047], 0.09, 0.35),
  upgraded: (rate: number, variant: number) => chime(rate, variant, [587, 880], 0.1, 0.3),
  warheadReady: (rate: number, variant: number) => chime(rate, variant, [440, 415, 440], 0.16, 0.4),
  reward: (rate: number, variant: number) => chime(rate, variant, [784, 988, 1175], 0.07, 0.3),
  delivered: (rate: number, variant: number) => chime(rate, variant, [659, 784, 659], 0.08, 0.25),
  protectionOver: (rate: number, variant: number) => chime(rate, variant, [880, 659, 523], 0.14, 0.3),
  sizzle,
  burn,
  zap,
  warpIn: (rate: number, variant: number) => warp(rate, variant, true),
  shipBrake: (rate: number, variant: number) => engines(rate, variant, 'brake'),
  shipLand,
  shipLoad,
  shipLaunch: (rate: number, variant: number) => engines(rate, variant, 'lift'),
  shipBoost: (rate: number, variant: number) => engines(rate, variant, 'boost'),
  warpOut: (rate: number, variant: number) => warp(rate, variant, false),
  coins,
  gift,
  defeat,
  surrender,
  depleted,
  powerOn: (rate: number, variant: number) => power(rate, variant, true),
  powerOff: (rate: number, variant: number) => power(rate, variant, false),
  cargo,
  chat: (rate: number, variant: number) => chime(rate, variant, [1175], 0.05, 0.12),
  chatSystem: (rate: number, variant: number) => chime(rate, variant, [784], 0.05, 0.12),
} satisfies Record<string, (rate: number, variant: number) => Float32Array>
