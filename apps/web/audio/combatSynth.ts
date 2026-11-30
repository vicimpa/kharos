import { attack, bandpass, clangAt, decay, highpass, lowpass, metal, random, render } from './dsp'

/** Огнемёт: хлопок поджига и рёв струи — шум, который вспыхивает и гаснет, со светлым шипением сверху. */
function flame(rate: number, variant: number) {
  let t = 0
  const roar = lowpass(rate, () => 700 + 1500 * decay(t, 0.12))
  const hiss = highpass(rate, 3000)
  const flutter = random(variant + 601)
  let gust = 1
  return render(rate, 0.55, variant, (time, noise) => {
    t = time
    if (Math.floor(time * 60) !== Math.floor((time - 1 / rate) * 60)) gust = 0.7 + flutter() * 0.3
    const n = noise()
    return (roar(n) * 2.4 * gust + hiss(n) * 0.25) * attack(time, 0.02) * decay(time, 0.18)
  })
}

/** Зенитка: сухой хлопок выстрела и тугой «тумп» снаряда, как удар по барабану. */
function flak(rate: number, variant: number) {
  const crack = highpass(rate, 2200)
  const body = lowpass(rate, 500)
  let phase = 0
  return render(rate, 0.35, variant, (t, noise) => {
    const n = noise()
    phase += (2 * Math.PI * (90 + 140 * decay(t, 0.02))) / rate
    return crack(n) * decay(t, 0.006) * 0.8 + body(n) * decay(t, 0.05) * 1.6 + Math.sin(phase) * decay(t, 0.07) * 0.8
  })
}

/** Гаубица: удар ниже пушечного, раскат катится дольше и уходит эхом. */
function artillery(rate: number, variant: number) {
  const crack = highpass(rate, 1200)
  const rumble = lowpass(rate, 220)
  const echo = lowpass(rate, 400)
  let phase = 0
  return render(rate, 1.9, variant, (t, noise) => {
    const n = noise()
    phase += (2 * Math.PI * (30 + 50 * decay(t, 0.15))) / rate
    const tail = t > 0.35 ? echo(n) * decay(t - 0.35, 0.45) * 0.9 : echo(0)
    return crack(n) * decay(t, 0.015) * 0.9 + Math.sin(phase) * decay(t, 0.4) * 1 + rumble(n) * decay(t, 0.5) * 2.6 + tail
  })
}

/** Бомба: свист падения — тон сползает вниз и крепнет. */
function bombFall(rate: number, variant: number) {
  let phase = variant * 0.3
  const air = bandpass(rate, 1400, 3)
  return render(rate, 0.9, variant, (t, noise) => {
    phase += (2 * Math.PI * (1500 - 700 * (t / 0.9))) / rate
    const swell = attack(t, 0.5) * Math.min(1, (0.9 - t) / 0.05)
    return (Math.sin(phase) * 0.5 + air(noise()) * 0.8) * swell
  })
}

/** Пуля попала: короткий щелчок о броню, иногда со звоном рикошета. */
function ricochet(rate: number, variant: number) {
  const next = random(variant + 701)
  const whine = next() < 0.6
  const start = 2800 + next() * 1600
  const tick = highpass(rate, 2500)
  let phase = 0
  return render(rate, whine ? 0.3 : 0.06, variant, (t, noise) => {
    phase += (2 * Math.PI * start * (1 - 0.35 * Math.min(1, t / 0.3))) / rate
    return tick(noise()) * decay(t, 0.004) * 1.2 + (whine ? Math.sin(phase) * attack(t, 0.01) * decay(t, 0.08) * 0.35 : 0)
  })
}

/** Подбитая машина: скрежет и хруст смятого металла после взрыва, долгий звон обшивки. */
function wreck(rate: number, variant: number) {
  const next = random(variant + 801)
  const crunch = bandpass(rate, 900 + next() * 400, 2)
  const ring = metal(180 + next() * 120, 0.6, variant + 811)
  const rattle = highpass(rate, 1500)
  return render(rate, 1.4, variant, (t, noise) => {
    const n = noise()
    const grit = t < 0.5 ? crunch(n) * (0.5 + 0.5 * Math.sin(2 * Math.PI * 23 * t) ** 2) * decay(t, 0.15) * 2 : crunch(0)
    return grit + ring(t) * 0.5 + rattle(n) * (next() < 0.003 ? 1 : 0) * decay(t, 0.5) * 3
  })
}

/** Рушится здание: глухой обвал — рокот, удары падающих плит и сыплющийся щебень. */
function collapse(rate: number, variant: number) {
  const next = random(variant + 901)
  const rumble = lowpass(rate, 140)
  const debris = bandpass(rate, 700, 1.5)
  const grit = highpass(rate, 2500)
  const falls = Array.from({ length: 7 }, () => ({ at: 0.15 + next() * 1.6, level: 0.5 + next() * 0.5 }))
  const thuds = lowpass(rate, 300)
  return render(rate, 2.6, variant, (t, noise) => {
    const n = noise()
    let hits = 0
    for (const fall of falls) if (t >= fall.at) hits += decay(t - fall.at, 0.05) * fall.level
    const sprinkle = next() < 0.02 * decay(t, 0.9) ? 1 : 0
    return rumble(n) * attack(t, 0.05) * decay(t, 0.8) * 3 + thuds(n * hits) * 4 + debris(n) * decay(t, 0.6) * 0.6 + grit(sprinkle) * 0.8
  })
}

/**
 * Ядерный взрыв: оглушительный удар, огромный бас, который сам почти не слышно, а чувствуется, и раскаты — один за
 * другим, всё дальше. Через полсекунды приходит ударная волна — второй тупой удар и рёв ветра.
 */
function nuke(rate: number, variant: number) {
  let t = 0
  const body = lowpass(rate, () => 90 + 1600 * decay(t, 0.3))
  const wind = bandpass(rate, 450, 0.8)
  const rolls = lowpass(rate, 160)
  const next = random(variant + 1001)
  const thunders = Array.from({ length: 5 }, (_, i) => ({ at: 1.2 + i * 0.7 + next() * 0.6, level: 0.8 / (1 + i * 0.4) }))
  let phase = 0
  return render(rate, 6, variant, (time, noise) => {
    t = time
    const n = noise()
    phase += (2 * Math.PI * (24 + 30 * decay(time, 0.4))) / rate
    const blast = body(n) * attack(time, 0.003) * decay(time, 1.1) * 3 + Math.sin(phase) * decay(time, 1.4) * 1.3
    const wave = time > 0.55 ? (Math.sin(2 * Math.PI * 40 * (time - 0.55)) * decay(time - 0.55, 0.15) * 0.4 + wind(n) * decay(time - 0.55, 1.2) * 2.5) * attack(time - 0.55, 0.01) : wind(0)
    let rolling = 0
    for (const thunder of thunders) if (time >= thunder.at) rolling += thunder.level * attack(time - thunder.at, 0.2) * decay(time - thunder.at, 0.9)
    return blast + wave + rolls(n) * rolling * 3
  })
}

/** Створки шахты встали: тяжёлый замок — глухой удар и звон металла. */
function doorsLocked(rate: number, variant: number) {
  const clang = clangAt(rate, 0, 95, 1, variant + 1101)
  const second = clangAt(rate, 0.12, 140, 0.6, variant + 1111)
  return render(rate, 1.2, variant, (t, noise) => {
    const n = noise()
    return clang(t, n) + second(t, n)
  })
}

/**
 * Старт ракеты: зажигание — хлопок и треск, — двигатель выходит на полную тягу с рёвом, который рвётся и
 * трещит, и ракета уходит вверх: рёв темнеет и стихает.
 */
function liftoff(rate: number, variant: number) {
  let t = 0
  const roar = lowpass(rate, () => 300 + 2200 * Math.min(1, t / 0.6) * decay(Math.max(0, t - 1.5), 1.5))
  const crackle = highpass(rate, 2000)
  const deep = lowpass(rate, 80)
  const next = random(variant + 1201)
  let gate = 1
  let until = 0
  return render(rate, 5, variant, (time, noise) => {
    t = time
    const n = noise()
    if (time >= until) {
      gate = 0.3 + next() * 0.7
      until = time + 0.004 + next() * 0.02
    }
    const swell = attack(time, 0.4) * decay(Math.max(0, time - 1.2), 1.4)
    return (roar(n) * 2.6 + crackle(n) * gate * 0.35 + deep(n) * 3) * swell + crackle(n) * decay(time, 0.03) * 1.5
  })
}

/** Щит принял удар: всплеск — шум с резким скольжением вниз и дрожащий звон поля. */
function shieldHit(rate: number, variant: number) {
  let t = 0
  const sweep = lowpass(rate, () => 600 + 5000 * decay(t, 0.05))
  let phase = variant * 0.2
  return render(rate, 0.45, variant, (time, noise) => {
    t = time
    phase += (2 * Math.PI * (380 + 220 * decay(time, 0.06)) * (1 + 0.02 * Math.sin(2 * Math.PI * 35 * time))) / rate
    return sweep(noise()) * decay(time, 0.05) * 1.3 + Math.sin(phase) * attack(time, 0.004) * decay(time, 0.15) * 0.6
  })
}

/** Щит пробит: поле гаснет — гул падает вниз, рвётся треском и глохнет. */
function shieldDown(rate: number, variant: number) {
  const crackle = highpass(rate, 1500)
  const next = random(variant + 1301)
  let phase = 0
  let gate = 0
  let until = 0
  return render(rate, 1.4, variant, (t, noise) => {
    if (t >= until) {
      gate = next() < 0.5 ? next() : 0
      until = t + 0.005 + next() * 0.02
    }
    phase += (2 * Math.PI * (320 * decay(t, 0.5) + 30)) / rate
    const hum = (Math.sin(phase) + Math.sin(phase * 2) * 0.4) * decay(t, 0.45)
    return hum * 0.8 + crackle(noise()) * gate * decay(t, 0.35) * 0.9
  })
}

/** Щит поднялся: гул нарастает снизу вверх и встаёт на ровную ноту. */
function shieldUp(rate: number, variant: number) {
  let phase = 0
  return render(rate, 1, variant, (t) => {
    phase += (2 * Math.PI * (120 + 260 * Math.min(1, t / 0.6)) * (1 + variant * 0.01)) / rate
    return (Math.sin(phase) + Math.sin(phase * 2.01) * 0.35) * attack(t, 0.5) * Math.min(1, (1 - t) / 0.3)
  })
}

export const COMBAT_SOUNDS = {
  flame,
  flak,
  artillery,
  bombFall,
  ricochet,
  wreck,
  collapse,
  nukeBlast: nuke,
  doorsLocked,
  liftoff,
  shieldHit,
  shieldDown,
  shieldUp,
}
