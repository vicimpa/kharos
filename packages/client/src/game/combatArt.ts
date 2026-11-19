import { ready, type Sprite } from '../render/atlas'
import { Pixmap } from '../render/pixmap'
import type { TeamColors } from './units/unitArt'

/** Сторона кадра взрыва в пикселях и число кадров от вспышки до дыма. */
const BLAST_FRAME = 48
export const BLAST_FRAMES = 8

/** Цвета взрыва по кадрам: от вспышки через огонь к дыму. */
const BLAST_COLORS = [0xfff6d0, 0xffe07a, 0xffb347, 0xff7a2a, 0xd9481c, 0x8a3a24, 0x55443e, 0x3a3432]

/** Сторона картинки клуба дыма в пикселях и число разных клубов. */
const PUFF_FRAME = 16
export const PUFF_KINDS = 3

/**
 * Грузовой корабль космопорта: пока только чертёж — полётов в игре нет, и корабль не рисуется.
 * Механика полётов вернётся: по кораблям, летящим к космопорту и обратно, игрок должен находить чужую базу.
 * Тогдашнему художнику понадобятся кадры поворота — их пекут из этого чертежа по углам, как у юнитов.
 */
/** Сторона кадра корабля в пикселях: с двигательными блоками и носом корабль длиннее юнита, и в кадр 32
 * пикселей он на косых румбах не влезает углами. */
const SHIP_FRAME = 44
/** Тона корабля: те же, что у построек и юнитов; бортовые огни — красный слева, зелёный справа. */
const SHIP_INK = 0x0b111b
const SHIP_HULL = [0x1c2b3e, 0x2d4560, 0x41617f, 0x6184a3] as const
const SHIP_IRON = [0x1e2024, 0x3a3d43, 0x5b5f66, 0x8b9097] as const
const SHIP_PORT = 0xd23a2a
const SHIP_STARBOARD = 0x3ada6a

/** Простое воспроизводимое случайное число от 0 до 1 по двум целым. */
export function combatNoise(a: number, b: number) {
  const value = Math.sin(a * 127.1 + b * 311.7) * 43758.5453
  return value - Math.floor(value)
}

/** Рисует кадр взрыва: огненный шар из клубов растёт, темнеет и расходится кольцом дыма. */
function drawBlast(frame: number) {
  const image = new Pixmap(BLAST_FRAME, BLAST_FRAME)
  const center = BLAST_FRAME / 2
  const progress = frame / (BLAST_FRAMES - 1)
  const radius = (center - 2) * (0.3 + 0.7 * Math.sqrt(progress))
  const CLOUDS = 7
  /** Клубы по кругу: чем дальше взрыв, тем дальше от центра и мельче. */
  const clouds = (share: number, size: number, color: number) => {
    for (let i = 0; i < CLOUDS; i++) {
      const angle = (i / CLOUDS) * Math.PI * 2 + combatNoise(i, 3) * 0.8
      const reach = radius * share * (0.75 + combatNoise(i, 5) * 0.25)
      image.circle(Math.round(center + Math.cos(angle) * reach), Math.round(center + Math.sin(angle) * reach), radius * size, color)
    }
  }
  if (progress < 0.6) {
    // Огненный шар: тёмная кайма, огонь, светлая сердцевина.
    image.circle(center, center, radius * 0.8, BLAST_COLORS[Math.min(frame + 2, BLAST_FRAMES - 1)])
    clouds(0.6, 0.42, BLAST_COLORS[Math.min(frame + 2, BLAST_FRAMES - 1)])
    image.circle(center, center, radius * 0.68, BLAST_COLORS[frame + 1])
    clouds(0.45, 0.32, BLAST_COLORS[frame + 1])
    image.circle(center, center, radius * 0.45, BLAST_COLORS[frame])
  } else {
    // Дым: клубы расходятся, середина пустеет.
    clouds(0.75, 0.34 * (1.4 - progress), BLAST_COLORS[frame])
    clouds(0.55, 0.2 * (1.4 - progress), BLAST_COLORS[frame - 1])
  }
  return image
}

/** Рисует клуб дыма: несколько кругов вразброс, светлые сверху и тёмные снизу. Цвет задаёт оттенок спрайта. */
function drawPuff(kind: number) {
  const image = new Pixmap(PUFF_FRAME, PUFF_FRAME)
  const center = PUFF_FRAME / 2
  const LOBES = 5
  for (const [shift, color] of [[1, 0xa8a8ae], [0, 0xe6e6ea]] as const) {
    image.circle(center, center + shift, 3.5, color)
    for (let i = 0; i < LOBES; i++) {
      const angle = (i / LOBES) * Math.PI * 2 + combatNoise(i, kind) * 1.2
      const reach = 2.2 + combatNoise(i, kind + 7) * 1.4
      image.circle(Math.round(center + Math.cos(angle) * reach), Math.round(center + Math.sin(angle) * reach) + shift, 2 + combatNoise(i, kind + 13) * 1.2, color)
    }
  }
  return image
}

/**
 * Грузовой корабль: вид сверху, носом под углом angle (радианы, 0 — вправо, растёт по часовой стрелке).
 * Чертёж описан так, будто корабль смотрит вправо: along — вперёд, across — вправо от носа.
 * Приметы грузовика — коробчатый корпус, ряд контейнеров вдоль палубы и двигательные блоки за кормой;
 * на скулах носа горят бортовые огни, красный слева и зелёный справа.
 */
export function drawShip(team: TeamColors, angle: number): Pixmap {
  const image = new Pixmap(SHIP_FRAME, SHIP_FRAME)
  // Координаты — от центра спрайта, как у юнитов: сдвиг к центру делает originX в Pixmap.fill.
  image.originX = image.originY = SHIP_FRAME / 2
  const sin = Math.sin(angle)
  const cos = Math.cos(angle)
  const x = (along: number, across: number) => along * cos - across * sin
  const y = (along: number, across: number) => along * sin + across * cos
  /** Брусок вдоль хода: от from до to по оси «вперёд», со сдвигом across вбок. */
  const bar = (from: number, to: number, across: number, width: number, color: number) =>
    image.line(x(from, across), y(from, across), x(to, across), y(to, across), width, color)
  /** Брусок поперёк хода на расстоянии along вперёд. */
  const beam = (along: number, from: number, to: number, width: number, color: number) =>
    image.line(x(along, from), y(along, from), x(along, to), y(along, to), width, color)
  const dot = (along: number, across: number, radius: number, color: number) =>
    image.circle(x(along, across), y(along, across), radius, color)

  // Корпус — длинная коробка с плоской кормой и тупым носом: так грузовик и узнаётся.
  bar(-10.5, 11.6, 0, 14, SHIP_INK)
  bar(-10, 11.2, 0, 12, SHIP_HULL[1])
  bar(-9.8, 10.8, -5, 0.9, SHIP_HULL[3])
  // Нос со ступенькой.
  beam(12.4, -4.6, 4.6, 1.8, SHIP_INK)
  beam(13.2, -2.6, 2.6, 1.2, SHIP_INK)
  beam(12.4, -3.8, 3.8, 1, SHIP_HULL[1])
  // Двигательные блоки позади кормы: вынесены за борт, из их чёрных сопел бьёт выхлоп.
  for (const side of [-1, 1]) {
    bar(-13.6, -9.6, side * 5, 5.8, SHIP_INK)
    bar(-13.2, -10, side * 5, 4.6, SHIP_IRON[2])
    bar(-13.2, -10, side * 2.6, 1.2, SHIP_IRON[3])
    bar(-13.6, -12.4, side * 5, 5, SHIP_IRON[0])
  }
  // Рубка перед грузом: надстройка во всю палубу со стеклом по передней кромке.
  beam(9.6, -5.4, 5.4, 3.4, SHIP_INK)
  beam(9.6, -4.4, 4.4, 2.2, SHIP_HULL[2])
  beam(10.7, -3.2, 3.2, 1, team[2])
  // Груз: три контейнера вдоль палубы, между ними — тёмные швы, у правого борта каждого — тень.
  for (const along of [5.6, -0.2, -6]) {
    beam(along, -4, 4, 4.6, SHIP_INK)
    bar(along - 1.8, along + 1.8, 0, 6.6, team[1])
    bar(along - 1.8, along + 1.8, 2.8, 1.2, team[0])
  }
  // Огни на скулах носа: слева красный, справа зелёный.
  for (const side of [-1, 1]) {
    dot(11.4, side * 5.4, 1, SHIP_INK)
    dot(11.4, side * 5.4, 0.6, side < 0 ? SHIP_PORT : SHIP_STARBOARD)
  }
  return image
}

/** Взрывы и клубы дыма. */
export function combatSprites(): Sprite[] {
  return [
    ...Array.from({ length: BLAST_FRAMES }, (_, i) => drawBlast(i)),
    ...Array.from({ length: PUFF_KINDS }, (_, i) => drawPuff(i)),
  ].map(ready)
}
