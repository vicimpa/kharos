import { bandpass, clangAt, highpass, loop, lowpass, pulse, random } from './dsp'

/** Перегрузка электростанции: треск дуг — шум, рвущийся на вспышки, — поверх надсадного гудения сети с перегрузом. */
function overload(rate: number) {
  const next = random(2001)
  const crackle = highpass(rate, 1800)
  const snap = bandpass(rate, 900, 2)
  let gate = 0
  let until = 0
  return loop(rate, 3, (t, noise) => {
    if (t >= until) {
      // Разряды идут пачками: то густо, то пусто.
      const burst = Math.sin(2 * Math.PI * 0.7 * t) > -0.3
      gate = burst && next() < 0.45 ? 0.3 + next() * 0.7 : 0
      until = t + 0.002 + next() * 0.01
    }
    const n = noise()
    const strain = Math.sign(Math.sin(2 * Math.PI * 100 * t)) * 0.12 + Math.sin(2 * Math.PI * 150 * t) * 0.1
    return crackle(n) * gate * 1.3 + snap(n) * gate * 0.8 + strain * (0.8 + 0.2 * Math.sin(2 * Math.PI * 3 * t))
  })
}

/** Стройка: удары молота, трещотка гайковёрта и шипение сварки — вразнобой. */
function construct(rate: number) {
  const hammer = clangAt(rate, 0, 380, 0.5, 2101)
  const ratchet = bandpass(rate, 3200, 5)
  const weld = highpass(rate, 3000)
  return loop(rate, 4, (t, noise) => {
    const n = noise()
    const knock = hammer(((t % 0.7) + 0.7) % 0.7, n) * (t % 2.8 < 2.1 ? 1 : 0)
    const drive = t > 2.2 && t < 3.2 ? ratchet(n * pulse(t, 0.03, 0.002)) * 2 : ratchet(0)
    const spark = weld(n) * (0.2 + 0.2 * Math.sin(2 * Math.PI * 0.6 * t)) * 0.4
    return knock + drive + spark
  })
}

/** Сварка ремонта: треск дуги — рваное шипение — и гул аппарата. */
function weld(rate: number) {
  const next = random(2201)
  const hiss = highpass(rate, 2500)
  let level = 0
  let until = 0
  return loop(rate, 2, (t, noise) => {
    if (t >= until) {
      level = 0.4 + next() * 0.6
      until = t + 0.01 + next() * 0.05
    }
    return hiss(noise()) * level + Math.sign(Math.sin(2 * Math.PI * 100 * t)) * 0.08
  })
}

/** Луч грузовика: переливчатый гул, который дышит, — груз течёт по лучу. */
function tractor(rate: number) {
  return loop(rate, 2, (t) => {
    const wobble = Math.sin(2 * Math.PI * 3 * t)
    return (Math.sin(2 * Math.PI * 220 * t + wobble * 2) * 0.6 + Math.sin(2 * Math.PI * 331 * t + wobble) * 0.3 + Math.sin(2 * Math.PI * 660 * t) * 0.1) * (0.7 + 0.3 * Math.sin(2 * Math.PI * 1.5 * t))
  })
}

/** Привод башни: тонкое жужжание мотора с редуктором. */
function servo(rate: number) {
  const gear = bandpass(rate, 1800, 6)
  return loop(rate, 2, (t, noise) => {
    const phase = (t * 240) % 1
    return (phase * 2 - 1) * 0.4 + gear(noise()) * 0.6 + Math.sin(2 * Math.PI * 480 * t) * 0.15
  })
}

/** Реактор: глубокий мерный пульс насосов, гул и шипение пара. */
function reactor(rate: number) {
  const steam = highpass(rate, 1500)
  const flow = lowpass(rate, 200)
  return loop(rate, 4, (t, noise) => {
    const n = noise()
    const pump = pulse(t, 1, 0.25) * Math.sin(2 * Math.PI * 45 * t)
    return pump * 0.8 + Math.sin(2 * Math.PI * 60 * t) * 0.25 + flow(n) * 0.8 + steam(n) * 0.08 * (1 + Math.sin(2 * Math.PI * 0.25 * t))
  })
}

/** Купол щита: ровный высокий гул поля с медленными биениями. */
function dome(rate: number) {
  return loop(rate, 4, (t) => (Math.sin(2 * Math.PI * 330 * t) + Math.sin(2 * Math.PI * 330.5 * t) + Math.sin(2 * Math.PI * 660.25 * t) * 0.3) * 0.5)
}

/** Гидравлика: створки шахты расходятся — ровный вой насоса и шипение. */
function hydraulic(rate: number) {
  const hiss = bandpass(rate, 2200, 1.5)
  return loop(rate, 2, (t, noise) => {
    const phase = (t * 140) % 1
    return (phase * 2 - 1) * 0.35 + Math.sin(2 * Math.PI * 280 * t) * 0.2 + hiss(noise()) * 0.5
  })
}

/** Пар из шахты: широкое шипение, пульсирующее клубами. */
function steam(rate: number) {
  const hiss = highpass(rate, 800)
  const body = lowpass(rate, 3000)
  return loop(rate, 3, (t, noise) => body(hiss(noise())) * (0.6 + 0.4 * Math.sin(2 * Math.PI * (2 / 3) * t) ** 2))
}

/** Ракетный двигатель: рёв струи с треском — для разгона в шахте и для ракеты в полёте. */
function rocket(rate: number) {
  const next = random(2301)
  const roar = lowpass(rate, 1400)
  const deep = lowpass(rate, 90)
  const crackle = highpass(rate, 2500)
  let gate = 0
  let until = 0
  return loop(rate, 3, (t, noise) => {
    if (t >= until) {
      gate = next() < 0.5 ? 0.3 + next() * 0.7 : 0
      until = t + 0.003 + next() * 0.015
    }
    const n = noise()
    return roar(n) * 2 + deep(n) * 3 + crackle(n) * gate * 0.4
  })
}

/** Накопитель заряжается или отдаёт: тонкий высокий свист преобразователя. */
function charge(rate: number) {
  return loop(rate, 2, (t) => Math.sin(2 * Math.PI * 3200 * t) * 0.3 + Math.sin(2 * Math.PI * 1600 * t) * 0.3 * (0.6 + 0.4 * Math.sin(2 * Math.PI * 2 * t)))
}

/** Трубы: груз течёт — глухое журчание и шорох в металле. */
function flow(rate: number) {
  const gurgle = bandpass(rate, 350, 4)
  const rush = lowpass(rate, 700)
  const swirl = random(2401)
  let level = 0.5
  let until = 0
  return loop(rate, 3, (t, noise) => {
    if (t >= until) {
      level = 0.3 + swirl() * 0.7
      until = t + 0.03 + swirl() * 0.08
    }
    const n = noise()
    return gurgle(n) * level * 2 + rush(n) * 0.8
  })
}

/** Петли мира: громкость каждой задаёт worldSounds.ts в game. */
export const WORLD_LOOPS = { overload, construct, weld, tractor, servo, reactor, dome, hydraulic, steam, rocket, charge, flow } satisfies Record<string, (rate: number) => Float32Array>
