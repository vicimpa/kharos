import { toned, type Pixmap } from '../art/pixmap'
import { TEXELS_PER_TILE } from '../tileScale'
import type { TurretType } from '@kharos/sim/combat'
import type { UnitType } from '@kharos/sim/units'

/**
 * Векторные чертежи юнитов, вид сверху. Рисуются на Pixmap в пикселях спрайта от центра юнита.
 * Каждый чертёж рисуется заново для каждого направления: повёрнутый
 * чертёж растеризуется чище, чем повёрнутая картинка.
 */

/** Сторона кадра в пикселях. */
export const UNIT_FRAME = 32
/**
 * Сколько кадров поворота у юнита. Нулевой — вправо, дальше по часовой стрелке. Симуляция угол не ограничивает;
 * кадров столько, чтобы соседние отличались меньше чем на пиксель-два и поворот выглядел непрерывным.
 */
export const UNIT_DIRECTIONS = 64

/** Цвета игрока на юните: тёмный, основной и светлый. */
export type TeamColors = readonly [number, number, number]
/** Свои юниты — синие, чужие — красные, союзники — зелёные, см. allies.ts. */
export const TEAMS = {
  own: [0x1f63d8, 0x5aa9ff, 0xe4f4ff],
  foe: [0xb3261e, 0xff6b5a, 0xffe9e4],
  ally: [0x1f7a3c, 0x4ec973, 0xe8fff0],
} satisfies Record<string, TeamColors>
export type Team = keyof typeof TEAMS
/** Стороны в палитре, по порядку: номер стороны спрайта — место в этом списке. */
export const TEAM_NAMES = Object.keys(TEAMS) as Team[]
/**
 * Цвета-маска: спрайты на карте рисуются ими один раз на все стороны, а цвет стороны подставляет шейдер из
 * TEAM_PALETTE (см. toned). Без палитры маска выглядит своими цветами.
 */
export const MASK_TEAM: TeamColors = [toned(TEAMS.own[0], 0), toned(TEAMS.own[1], 1), toned(TEAMS.own[2], 2)]
/** Палитра шейдера спрайтов: цвета сторон из TEAM_NAMES подряд, по тону в RGB от 0 до 1. */
export const TEAM_PALETTE = new Float32Array(
  TEAM_NAMES.flatMap((team) => TEAMS[team].flatMap((color) => [(color >> 16) / 255, ((color >> 8) & 255) / 255, (color & 255) / 255])),
)

/**
 * Чертёж: рисует юнит, смотрящий под углом angle (радианы, 0 — вправо, растёт по часовой стрелке),
 * в цветах игрока team. phase — кадр анимации хода, от 0 до GAIT_PHASES - 1: на нём колёса, гусеницы и ноги
 * сдвинуты по-своему.
 */
export type UnitArt = (g: Pixmap, angle: number, team: TeamColors, phase: number) => void

/** Чем юнит ходит: от этого зависит анимация хода. */
type Gait = 'tracks' | 'wheels' | 'legs' | 'air'
export const UNIT_GAITS: Record<UnitType, Gait> = {
  mcv: 'tracks', builder: 'wheels', infantry: 'legs', truck: 'wheels', heavyTruck: 'wheels', rocketeer: 'legs', flamer: 'legs', buggy: 'wheels', flak: 'wheels',
  lancer: 'wheels', tank: 'tracks', artillery: 'wheels', tesla: 'tracks', carrier: 'wheels', supplier: 'wheels', airTender: 'wheels', drone: 'air', airTruck: 'air', airTransport: 'air', gunship: 'air', bomber: 'air',
}
/**
 * Кадров анимации хода у наземного юнита; у летающего кадр один. Протектор и звенья гусениц повторяются
 * через столько пикселей, и за кадр сдвигаются на пиксель.
 */
export const GAIT_PHASES = 4
/**
 * Сколько тайлов пути проходит юнит за кадр анимации. Колёса и гусеницы сдвигаются на пиксель за пиксель пути:
 * верх гусеницы бежит относительно корпуса с той же скоростью, с какой корпус — по земле. Ноги шагают реже.
 */
export const GAIT_STEP: Record<Gait, number> = { tracks: 1 / TEXELS_PER_TILE, wheels: 1 / TEXELS_PER_TILE, legs: 0.2, air: Infinity }

interface Track {
  sides: number[]
  width: number
}

/** Колея в пикселях спрайта: эти поперечные координаты используют и чертёж, и следы на земле. */
function track(side: number, width: number): Track {
  return { sides: [-side, side], width }
}

const footsteps = track(1.5, 1.4)
const lightWheels = track(4.5, 3)
const heavyTracks = track(7.5, 4)
const groundTracks = {
  mcv: track(8, 5), builder: track(4, 3), infantry: footsteps, truck: lightWheels, heavyTruck: track(6.6, 3.2), rocketeer: footsteps,
  buggy: lightWheels, flamer: footsteps, flak: lightWheels, lancer: lightWheels, tank: heavyTracks,
  artillery: track(6, 3), tesla: heavyTracks, carrier: track(9, 3.2), supplier: track(7, 3.4), airTender: track(6.6, 3.2),
}
export const UNIT_TRACES: Partial<Record<UnitType, Track>> = groundTracks

const INK = 0x0b111b
const STEEL = [0x1c2b3e, 0x2d4560, 0x41617f, 0x6184a3, 0x9bb9d1] as const
const IRON = [0x1e2024, 0x3a3d43, 0x5b5f66, 0x8b9097, 0xc3c7cc] as const
const HAZARD = [0x7a5a16, 0xc9962b, 0xf0c95a] as const
const ENERGY = [0x4f9dff, 0x9fd0ff, 0xf2fbff] as const

/**
 * Перо, повёрнутое вместе с юнитом: координаты — вперёд (along) и вправо (across) от его центра.
 * Так чертёж описывается один раз, как будто юнит смотрит вправо.
 */
function pen(g: Pixmap, angle: number) {
  const forwardX = Math.cos(angle)
  const forwardY = Math.sin(angle)
  const x = (along: number, across: number) => along * forwardX - across * forwardY
  const y = (along: number, across: number) => along * forwardY + across * forwardX
  return {
    /** Брусок вдоль хода: от from до to по оси «вперёд», со сдвигом across вбок, толщиной width. */
    bar(from: number, to: number, across: number, width: number, color: number) {
      g.line(x(from, across), y(from, across), x(to, across), y(to, across), width, color)
    },
    /** Брусок поперёк хода: на расстоянии along вперёд, от from до to по оси «вправо». */
    beam(along: number, from: number, to: number, width: number, color: number) {
      g.line(x(along, from), y(along, from), x(along, to), y(along, to), width, color)
    },
    dot(along: number, across: number, radius: number, color: number) {
      g.circle(x(along, across), y(along, across), radius, color)
    },
    /** Отрезок между двумя точками, каждая — вперёд и вправо от центра. */
    line(fromAlong: number, fromAcross: number, toAlong: number, toAcross: number, width: number, color: number) {
      g.line(x(fromAlong, fromAcross), y(fromAlong, fromAcross), x(toAlong, toAcross), y(toAlong, toAcross), width, color)
    },
  }
}

type Pen = ReturnType<typeof pen>

/**
 * Поперечные полоски, повторяющиеся через GAIT_PHASES пикселей, на отрезке от from до to вдоль хода: звенья гусеницы
 * или протектор шины. На кадре phase они сдвинуты вперёд на phase пикселей.
 */
function treads(p: Pen, from: number, to: number, across: number, half: number, phase: number, color: number) {
  let along = from + phase
  while (along - GAIT_PHASES >= from) along -= GAIT_PHASES
  for (; along <= to; along += GAIT_PHASES) p.beam(along, across - half, across + half, 1, color)
}

/** Шина: чёрный брусок длиной 2·half вдоль хода, по которому бежит протектор. */
function tire(p: Pen, along: number, across: number, half: number, width: number, phase: number) {
  p.bar(along - half, along + half, across, width, INK)
  treads(p, along - half + 0.5, along + half - 0.5, across, width / 2 - 0.5, phase, IRON[2])
}

/** Ноги пехотинца: на кадрах 1 и 3 одна ступня впереди, другая сзади; на 0 и 2 обе под плечами. */
function legs(p: Pen, phase: number) {
  const stride = phase === 1 ? 2.6 : phase === 3 ? -2.6 : 0
  if (!stride) return
  for (const across of footsteps.sides) {
    const along = across < 0 ? stride : -stride
    p.dot(along, across, 1.3, INK)
    p.dot(along, across, 0.7, IRON[2])
  }
}

/** MCV: широкая гусеничная машина с кабиной спереди и пушкой будущего ядра на крыше. */
const mcv: UnitArt = (g, angle, team, phase) => {
  const p = pen(g, angle)
  for (const side of groundTracks.mcv.sides) {
    p.bar(-13, 13, side, 7, INK)
    p.bar(-12, 12, side, groundTracks.mcv.width, IRON[1])
    treads(p, -12, 12, side, groundTracks.mcv.width / 2, phase, IRON[0])
  }
  p.bar(-11, 12, 0, 14, INK)
  p.bar(-10, 11, 0, 12, STEEL[1])
  p.bar(-10, 11, -5, 2, STEEL[2])
  p.bar(6, 11, 0, 10, STEEL[3])
  p.bar(8, 10, 0, 6, team[2])
  // Пушка будущего ядра едет на крыше — отдельной турелью mcv, см. TURRET_ART.
}

/** Строитель: небольшая колёсная машина со стрелой. */
const builder: UnitArt = (g, angle, team, phase) => {
  const p = pen(g, angle)
  wheels(p, groundTracks.builder, 3.5, phase)
  p.bar(-6, 6, 0, 8, INK)
  p.bar(-5, 5, 0, 6, HAZARD[1])
  p.bar(-5, 5, -2.5, 1, HAZARD[2])
  p.bar(-5, -3, 0, 6, HAZARD[0])
  p.bar(2, 4, 0, 4, team[1])
  p.bar(-1, 8, 2, 2, INK)
  p.dot(8, 2, 1.5, IRON[3])
}

/** Пехотинец: плечи, голова и оружие. */
const infantry: UnitArt = (g, angle, team, phase) => {
  const p = pen(g, angle)
  legs(p, phase)
  p.beam(0, -3.5, 3.5, 5, INK)
  p.beam(0, -2.5, 2.5, 3, team[0])
  p.bar(0, 5, 2.5, 1.2, INK)
  p.dot(0.5, 0, 2, INK)
  p.dot(0.5, 0, 1.2, STEEL[4])
}

/** Грузовик: кабина спереди и открытый кузов с рудой. */
const truck: UnitArt = (g, angle, team, phase) => {
  const p = pen(g, angle)
  for (const side of lightWheels.sides) {
    for (const wheel of [-5, 0, 5]) tire(p, wheel, side, 1.5, lightWheels.width, phase)
  }
  p.bar(-8, 8, 0, 9, INK)
  // Кузов: борта и руда внутри.
  p.bar(-7, 2, 0, 7, IRON[2])
  p.bar(-6, 1, 0, 5, 0x6b2f1e)
  p.bar(-5, 0, -1, 2, 0xb5562e)
  p.dot(-2, 1, 1, 0xe58a4a)
  // Кабина.
  p.bar(3, 7, 0, 7, HAZARD[1])
  p.bar(3, 7, -3, 1, HAZARD[2])
  p.bar(5, 6, 0, 5, team[2])
  // Излучатель транспортного луча за кабиной.
  p.dot(2, 0, 1.8, INK)
  p.dot(2, 0, 1.2, 0x5ff2d0)
  p.dot(1.6, -0.4, 0.5, 0xd8fff6)
}

/** Авиамастерская. На шасси два продольных отсека и выдвижная мачта между ними. */
const airTender: UnitArt = (g, angle, team, phase) => {
  const p = pen(g, angle)
  const wheels = groundTracks.airTender
  for (const side of wheels.sides) {
    for (const axle of [-8, -3, 6]) tire(p, axle, side, 2, wheels.width, phase)
  }
  p.bar(-11, 10, 0, 11, INK)
  p.bar(-10, 9, 0, 9, STEEL[1])
  p.bar(3, 10, 0, 10, team[0])
  p.bar(4, 9, 0, 8, team[1])
  p.bar(7, 9, 0, 6, INK)
  p.bar(7, 8, 0, 5, team[2])
  p.bar(-10, 2, 0, 1, INK)
  for (const x of [-8, -5, -2]) {
    p.bar(x - 1, x + 1, -2.7, 3.5, 0x20667e)
    p.bar(x - 1, x + 1, -3.2, 1.4, 0x7afbf1)
  }
  p.bar(-9, 1, 2.5, 3.5, 0xc65329)
  p.bar(-9, 1, 2, 1.5, 0xffb24f)
  for (const x of [-7, -2]) p.bar(x, x + 1, 2.5, 4, IRON[1])
  p.dot(1, 0, 2.5, INK)
  p.dot(1, 0, 1.5, 0xeeffff)
  for (const side of [-3.5, 3.5]) p.dot(10, side, 0.9, HAZARD[2])
}

/** Большой грузовик с тремя секциями под груз и четырьмя осями. */
const heavyTruck: UnitArt = (g, angle, team, phase) => {
  const p = pen(g, angle)
  const wheels = groundTracks.heavyTruck
  for (const side of wheels.sides) {
    for (const axle of [-10, -5, 3, 9]) tire(p, axle, side, 2, wheels.width, phase)
  }
  p.bar(-12.5, 12, 0, 11, INK)
  p.bar(-11.5, 3, 0, 9.5, team[0])
  for (const bin of [-9, -4.5, 0]) {
    p.bar(bin - 1.7, bin + 1.7, 0, 7.5, HAZARD[0])
    p.bar(bin - 1.7, bin + 1.7, -0.8, 5.5, HAZARD[1])
    p.bar(bin - 1.7, bin + 1.7, -3, 1, HAZARD[2])
  }
  p.beam(3, -5, 5, 2.5, STEEL[2])
  p.dot(3, 0, 2, INK)
  p.dot(3, 0, 1.2, 0x5ff2d0)
  p.bar(5, 11, 0, 9, team[0])
  p.bar(5, 11, -3.5, 1.3, team[1])
  p.beam(9.5, -3, 3, 2, INK)
  p.beam(9.5, -3, 1, 1, team[2])
  for (const side of [-3.5, 3.5]) p.dot(11.5, side, 0.9, HAZARD[2])
}

/** Ракетчик: пехотинец с трубой на плече. */
const rocketeer: UnitArt = (g, angle, team, phase) => {
  const p = pen(g, angle)
  legs(p, phase)
  p.beam(0, -3.5, 3.5, 5, INK)
  p.beam(0, -2.5, 2.5, 3, team[0])
  p.bar(-4, 6, -2.5, 3.2, INK)
  p.bar(-3, 5, -2.5, 1.6, IRON[3])
  p.dot(5.5, -2.5, 1, HAZARD[2])
  p.dot(0.5, 0.5, 2, INK)
  p.dot(0.5, 0.5, 1.2, STEEL[4])
}

/** Огнемётчик: баллоны за спиной, брандспойт в руках и горящий запальник на конце. */
const flamer: UnitArt = (g, angle, team, phase) => {
  const p = pen(g, angle)
  legs(p, phase)
  // Баллоны за спиной.
  for (const across of [-1.6, 1.6]) {
    p.dot(-2.2, across, 1.6, INK)
    p.dot(-2.2, across, 1, HAZARD[1])
  }
  p.beam(0, -3.5, 3.5, 5, INK)
  p.beam(0, -2.5, 2.5, 3, team[0])
  // Брандспойт и запальник.
  p.bar(-1, 6, 1.8, 2.4, INK)
  p.bar(0, 5, 1.8, 1, IRON[3])
  p.dot(6.2, 1.8, 1.1, 0xff8a2a)
  p.dot(0.5, -0.3, 2, INK)
  p.dot(0.5, -0.3, 1.2, STEEL[4])
}

/** Колёса лёгкой машины: по два с каждого борта. */
function wheels(p: Pen, track: Track, spread: number, phase: number) {
  for (const across of track.sides) {
    for (const wheel of [-spread, spread]) tire(p, wheel, across, 2, track.width, phase)
  }
}

function lightHull(p: Pen, team: TeamColors, phase: number) {
  wheels(p, lightWheels, 4.5, phase)
  p.bar(-7, 6, 0, 8, INK)
  p.bar(-6, 5, 0, 6, STEEL[1])
  p.bar(-6, 5, -2.5, 1, STEEL[3])
  p.bar(-6, -4, 0, 6, team[0])
}

/** Зенитка: лёгкое колёсное шасси с поворотной платформой и спаренной автопушкой, задранной вверх. */
const flak: UnitArt = (g, angle, team, phase) => {
  const p = pen(g, angle)
  lightHull(p, team, phase)
  // Платформа и два ствола.
  p.dot(-0.5, 0, 3.6, INK)
  p.dot(-0.5, 0, 2.8, STEEL[2])
  for (const across of [-1.4, 1.4]) {
    p.bar(0, 9, across, 1.8, INK)
    p.bar(1, 8.5, across, 0.8, IRON[4])
  }
  p.dot(-0.5, 0, 1.4, team[1])
}

/** Багги: узкая быстрая машина с дугой безопасности. Пассажира с миниганом рисует gunnerTurret поверх. */
const buggy: UnitArt = (g, angle, team, phase) => {
  const p = pen(g, angle)
  wheels(p, lightWheels, 4, phase)
  p.bar(-6, 7, 0, 7, INK)
  p.bar(-5, 6, 0, 5, IRON[2])
  p.bar(-5, 6, -2, 1, IRON[3])
  p.bar(-5, -3, 0, 5, team[0])
  // Водитель за лобовым стеклом и дуга над ним.
  p.bar(4.5, 6, 0, 4, team[2])
  p.dot(2.5, 0, 1.3, INK)
  p.dot(2.5, 0, 0.8, STEEL[4])
  p.beam(1, -3.5, 3.5, 1, INK)
}

/** Лазерная машина: излучатель на шасси. */
const lancer: UnitArt = (g, angle, team, phase) => {
  const p = pen(g, angle)
  lightHull(p, team, phase)
  p.bar(-2, 8, 0, 3.4, INK)
  p.bar(-1, 7, 0, 1.6, STEEL[4])
  p.dot(8, 0, 1.6, 0xff4d6d)
  p.dot(-2, 0, 3.2, INK)
  p.dot(-2, 0, 2.2, team[1])
}

/** Гусеницы и корпус тяжёлой машины. */
function heavyHull(p: Pen, team: TeamColors, phase: number) {
  for (const side of heavyTracks.sides) {
    p.bar(-11, 11, side, 6, INK)
    p.bar(-10, 10, side, heavyTracks.width, IRON[1])
    treads(p, -10, 10, side, heavyTracks.width / 2, phase, IRON[0])
  }
  p.bar(-9, 10, 0, 12, INK)
  p.bar(-8, 9, 0, 10, STEEL[1])
  p.bar(-8, 9, -4, 2, STEEL[2])
  p.bar(-8, -6, 0, 10, team[0])
}

/** Танк: гусеницы, корпус и погон под башню. Башня — отдельная турель, её рисует cannonTurret поверх. */
const tank: UnitArt = (g, angle, team, phase) => {
  const p = pen(g, angle)
  heavyHull(p, team, phase)
  p.bar(6, 9, 0, 8, STEEL[2])
  p.beam(7.5, -3, 3, 1, STEEL[0])
  p.dot(-1, 0, 6.4, INK)
  p.dot(-1, 0, 5.6, STEEL[0])
}

/**
 * Артиллерия: гаубица на колёсном лафете. Две пары колёс, станины с сошниками назад, щит расчёта и длинный ствол
 * с дульным тормозом вперёд — ствол длиннее корпуса, видно издалека.
 */
const artillery: UnitArt = (g, angle, team, phase) => {
  const p = pen(g, angle)
  // Станины расходятся назад, на концах — сошники.
  p.line(-1, -3, -12, -6, 2.4, INK)
  p.line(-1, 3, -12, 6, 2.4, INK)
  p.line(-1, -3, -11.5, -5.8, 1, IRON[2])
  p.line(-1, 3, -11.5, 5.8, 1, IRON[2])
  p.beam(-12, -7.5, -4.5, 1.6, IRON[3])
  p.beam(-12, 4.5, 7.5, 1.6, IRON[3])
  for (const along of [-3, 3]) for (const across of groundTracks.artillery.sides) tire(p, along, across, 2.2, groundTracks.artillery.width, phase)
  // Лафет.
  p.bar(-6, 5, 0, 9, INK)
  p.bar(-5, 4, 0, 7, STEEL[1])
  p.bar(-5, 4, -2.8, 1, STEEL[3])
  p.bar(-5, -3, 0, 7, team[0])
  // Щит расчёта.
  p.beam(2.5, -5, 5, 2, INK)
  p.beam(2.5, -4.5, 4.5, 1, STEEL[3])
  // Ствол с дульным тормозом.
  p.bar(-2, 14, 0, 3.4, INK)
  p.bar(-1, 13, 0, 1.8, IRON[3])
  p.bar(-1, 13, -0.6, 0.6, IRON[4])
  p.bar(12.5, 15, 0, 4.2, INK)
  p.bar(13, 14.5, 0, 2.6, IRON[2])
  p.dot(-1.5, 0, 2.6, INK)
  p.dot(-1.5, 0, 1.8, team[1])
}

/** Разрядник: тяжёлое шасси с погоном и кожухами питания. Катушка — отдельная турель, её рисует arcTurret поверх. */
const tesla: UnitArt = (g, angle, team, phase) => {
  const p = pen(g, angle)
  heavyHull(p, team, phase)
  for (const side of [-3.5, 3.5]) p.bar(5, 9, side, 2, ENERGY[0])
  p.dot(0, 0, 6.6, INK)
  p.dot(0, 0, 5.8, IRON[1])
}

/**
 * Носитель: колёсное шасси танка — по три колеса с борта и плоская палуба с четырьмя гнёздами под турели.
 * Сами турели — отдельные сущности, их рисует проход units/pass.ts поверх корпуса.
 */
const carrier: UnitArt = (g, angle, team, phase) => {
  const p = pen(g, angle)
  for (const side of groundTracks.carrier.sides) {
    for (const wheel of [-8, 0, 8]) {
      p.bar(wheel - 3, wheel + 3, side, 4.6, INK)
      p.bar(wheel - 2.3, wheel + 2.3, side, groundTracks.carrier.width, IRON[1])
      treads(p, wheel - 2.3, wheel + 2.3, side, groundTracks.carrier.width / 2, phase, IRON[3])
    }
  }
  p.bar(-12, 12, 0, 15, INK)
  p.bar(-11, 11, 0, 13, STEEL[1])
  p.bar(-11, 11, -5.5, 2, STEEL[2])
  p.bar(-11, -9, 0, 13, team[0])
  p.bar(10, 12, 0, 8, team[2])
  p.beam(0.5, -5.5, 5.5, 1, STEEL[0])
}

/**
 * Машина снабжения: длинное шестиколёсное шасси, кабина спереди, за ней — кузов с ящиками патронов под тентом
 * и мачта излучателя раздачи. Пулемётчика рисует gunnerTurret поверх, над кабиной.
 */
const supplier: UnitArt = (g, angle, team, phase) => {
  const p = pen(g, angle)
  for (const side of groundTracks.supplier.sides) {
    for (const wheel of [-8, -2.5, 6]) tire(p, wheel, side, 2, groundTracks.supplier.width, phase)
  }
  p.bar(-12, 11, 0, 11, INK)
  p.bar(-11, 10, 0, 9, STEEL[1])
  p.bar(-11, 10, -3.8, 1.4, STEEL[2])
  // Кузов: тент в цвет стороны и ящики под ним рядами.
  p.bar(-11, 2, 0, 10, INK)
  p.bar(-10.5, 1.5, 0, 9, team[0])
  for (const along of [-8.5, -4.5, -0.5]) {
    for (const across of [-2.4, 2.4]) {
      p.bar(along - 1.4, along + 1.4, across, 3.6, INK)
      p.bar(along - 1, along + 1, across, 2.8, 0x5b6b2e)
      p.bar(along - 1, along + 1, across - 0.9, 0.8, 0x8a9c4a)
    }
  }
  p.beam(-11, -4.5, 4.5, 1, HAZARD[1])
  // Кабина.
  p.bar(3, 10, 0, 10, INK)
  p.bar(3.5, 9.5, 0, 9, HAZARD[1])
  p.bar(3.5, 9.5, -3.5, 1.2, HAZARD[2])
  p.bar(8, 9.5, 0, 7, team[2])
  // Мачта излучателя раздачи на заднем борту.
  p.dot(-11.5, 3.5, 2, INK)
  p.dot(-11.5, 3.5, 1.3, 0x5ff2d0)
  p.dot(-11.9, 3.1, 0.5, 0xd8fff6)
}

/** Дрон: четыре винта крестом и маленький корпус. */
const drone: UnitArt = (g, angle, team) => {
  const p = pen(g, angle)
  for (const [along, across] of [[4, 4], [4, -4], [-4, 4], [-4, -4]]) {
    p.line(0, 0, along, across, 2.4, INK)
    p.line(0, 0, along, across, 1, IRON[2])
    p.dot(along, across, 2.8, INK)
    p.dot(along, across, 1.8, IRON[3])
    p.dot(along, across, 0.7, IRON[0])
  }
  p.bar(0, 6, 0, 1.6, INK)
  p.dot(0, 0, 3.2, INK)
  p.dot(0, 0, 2.2, team[0])
  p.dot(0.5, -0.5, 1, team[2])
}

/** Летающий грузовик: четыре винта на длинных балках, под ними — грузовой контейнер в жёлто-чёрных полосах. */
const airTruck: UnitArt = (g, angle, team) => {
  const p = pen(g, angle)
  for (const [along, across] of [[6, 6], [6, -6], [-6, 6], [-6, -6]]) {
    p.line(0, 0, along, across, 2.4, INK)
    p.line(0, 0, along, across, 1, IRON[2])
    p.dot(along, across, 3.2, INK)
    p.dot(along, across, 2.2, IRON[3])
    p.dot(along, across, 0.8, IRON[0])
  }
  // Контейнер.
  p.bar(-4.5, 4.5, 0, 8, INK)
  p.bar(-3.5, 3.5, 0, 6, HAZARD[1])
  for (const along of [-2, 1]) p.beam(along, -3, 3, 1, HAZARD[0])
  // Кабина спереди.
  p.bar(4, 7, 0, 4, INK)
  p.bar(4.5, 6.5, 0, 2.4, team[0])
  p.dot(6, -0.6, 0.7, team[2])
}

/** Транспортный самолёт с парой винтовых гондол, высокой хвостовой балкой и полосами на грузовом люке. */
const airTransport: UnitArt = (g, angle, team) => {
  const p = pen(g, angle)
  for (const side of [-1, 1]) {
    p.line(2, 0, -2, side * 13, 6, INK)
    p.line(2, 0, -2, side * 12.5, 4, STEEL[3])
    p.line(0, side * 9, -1.5, side * 12.5, 4, team[0])
    p.bar(-4, 6, side * 8, 4.5, INK)
    p.bar(-3, 5, side * 8, 2.6, STEEL[2])
    p.beam(6, side * 8 - 3.5, side * 8 + 3.5, 1.4, INK)
    p.dot(6, side * 8, 1.3, team[1])
    p.line(-9, 0, -11, side * 7, 3.6, INK)
    p.line(-9, 0, -11, side * 6.5, 2, team[1])
  }
  p.bar(-12, 8, 0, 8, INK)
  p.bar(-11, 8, 0, 6, team[0])
  p.dot(8.5, 0, 4.3, INK)
  p.dot(8.5, 0, 3.2, team[1])
  p.beam(10, -2, 2, 1.5, team[2])
  p.bar(-7, 5, 0, 6.5, INK)
  p.bar(-6, 4, 0, 4.5, HAZARD[1])
  for (const along of [-4, -1, 2]) p.beam(along, -2, 2, 1, HAZARD[0])
  p.bar(-11, -8, 0, 2, team[2])
}

// Орбитальный челнок. Две мотогондолы, плоское треугольное крыло и грузовой отсек с золотыми замками.
export function drawShuttle(g: Pixmap, angle: number) {
  const p = pen(g, angle)
  for (const side of [-1, 1]) {
    const wing = side * 9
    p.line(5, 0, -7, wing, 6, INK)
    p.line(5, 0, -7, wing, 4, IRON[4])
    p.line(-3, 0, -7, wing, 3, STEEL[2])
    p.bar(-10, 0, side * 7, 5, INK)
    p.bar(-8, 0, side * 7, 3, STEEL[3])
    p.bar(-6, -2, side * 7, 1.5, IRON[4])
    p.dot(-10, side * 7, 1.5, ENERGY[1])
    p.dot(-7, wing, 1, HAZARD[2])
  }
  p.bar(-9, 7, 0, 10, INK)
  p.bar(-9, 7, 0, 8, IRON[4])
  p.bar(-10, -1, 0, 6, STEEL[1])
  for (let x = -8; x < 0; x += 3) p.beam(x, -2, 2, 1, HAZARD[1])
  p.bar(5, 12, 0, 6, INK)
  p.bar(5, 12, 0, 4, IRON[4])
  p.beam(6, -2.5, 2.5, 4, STEEL[0])
  p.beam(7, -2, 2, 1.5, ENERGY[1])
  p.dot(12, 0, 1, ENERGY[2])
}

/** Штурмовик: фюзеляж, крылья с ракетными блоками и хвост. */
const gunship: UnitArt = (g, angle, team) => {
  const p = pen(g, angle)
  p.beam(-1, -11, 11, 6, INK)
  p.beam(-1, -10, 10, 4, STEEL[1])
  p.beam(-2, -10, 10, 1, STEEL[3])
  p.beam(-1, -10, -7, 4, team[0])
  p.beam(-1, 7, 10, 4, team[0])
  for (const side of [-6.5, 6.5]) {
    p.bar(-2, 6, side, 3.4, INK)
    p.bar(-1, 5, side, 1.6, IRON[3])
    p.dot(5.5, side, 0.9, HAZARD[2])
  }
  p.beam(-9, -4, 4, 3.4, INK)
  p.beam(-9, -3, 3, 1.6, STEEL[2])
  p.bar(-10, 10, 0, 6, INK)
  p.bar(-9, 9, 0, 4, STEEL[2])
  p.bar(-9, 9, -1.5, 1, STEEL[3])
  p.bar(4, 8, 0, 2.6, team[2])
}

/** Бомбардировщик: широкое крыло-стрела с двумя моторами, бомбовый отсек на брюхе и двойной хвост. */
const bomber: UnitArt = (g, angle, team) => {
  const p = pen(g, angle)
  // Крыло-стрела: от носа назад к законцовкам.
  for (const side of [-1, 1]) {
    p.line(4, 0, -6, side * 13, 5, INK)
    p.line(4, 0, -6, side * 12.5, 3, STEEL[1])
    p.line(3, side * 1, -5, side * 11.5, 1, STEEL[3])
    p.dot(-6, side * 12, 1.4, team[0])
    // Мотор на крыле.
    p.bar(-3, 4, side * 6, 3.4, INK)
    p.bar(-2, 3, side * 6, 1.8, IRON[3])
    p.dot(4, side * 6, 1, HAZARD[2])
  }
  // Двойной хвост.
  for (const side of [-3, 3]) {
    p.bar(-12, -7, side, 2.4, INK)
    p.bar(-11, -7, side, 1, STEEL[2])
  }
  // Фюзеляж и бомбовый отсек.
  p.bar(-11, 11, 0, 6, INK)
  p.bar(-10, 10, 0, 4, STEEL[2])
  p.bar(-10, 10, -1.5, 1, STEEL[3])
  p.bar(-5, 3, 0, 3, INK)
  p.bar(-4, 2, 0, 1.6, HAZARD[1])
  p.bar(-10, -7, 0, 4, team[0])
  p.bar(6, 10, 0, 2.6, team[2])
}

/**
 * Свет юнита. lamps — ореолы самих ламп: место вперёд (along) и вправо (across) от центра юнита в пикселях спрайта,
 * glow — радиус ореола в пикселях местности. beam — луч вперёд из точки along на оси юнита: длина, полуширина
 * у источника (near) в пикселях и расширение на пиксель длины (spread). Источник луча стоит перед самым носом
 * юнита: силуэт юнита свет не пропускает, и из-под него луч бы не вышел.
 */
interface UnitLights {
  lamps: { along: number; across: number; glow: number }[]
  beam: { along: number; length: number; near: number; spread: number; level: number }
}

/** Машины светят двумя фарами, пехотинец — фонарём у оружия. */
export const UNIT_LIGHTS: Record<UnitType, UnitLights> = {
  mcv: {
    lamps: [{ along: 12, across: -4, glow: 3 }, { along: 12, across: 4, glow: 3 }],
    beam: { along: 14, length: 72, near: 7, spread: 0.3, level: 1 },
  },
  builder: {
    lamps: [{ along: 6, across: -2, glow: 2 }, { along: 6, across: 2, glow: 2 }],
    beam: { along: 10, length: 52, near: 4, spread: 0.3, level: 1 },
  },
  heavyTruck: {
    lamps: [{ along: 12, across: -3.5, glow: 2.5 }, { along: 12, across: 3.5, glow: 2.5 }],
    beam: { along: 14, length: 60, near: 6, spread: 0.3, level: 1 },
  },
  truck: {
    lamps: [{ along: 8, across: -2.5, glow: 2 }, { along: 8, across: 2.5, glow: 2 }],
    beam: { along: 11, length: 56, near: 4.5, spread: 0.3, level: 1 },
  },
  infantry: {
    lamps: [{ along: 5, across: 2.5, glow: 1.5 }],
    beam: { along: 7, length: 36, near: 1.5, spread: 0.22, level: 0.9 },
  },
  rocketeer: {
    lamps: [{ along: 4, across: 2.5, glow: 1.5 }],
    beam: { along: 7, length: 36, near: 1.5, spread: 0.22, level: 0.9 },
  },
  flamer: {
    lamps: [{ along: 6, across: 1.5, glow: 1.5 }],
    beam: { along: 7, length: 30, near: 1.5, spread: 0.25, level: 0.8 },
  },
  flak: {
    lamps: [{ along: 7, across: -2.5, glow: 2 }, { along: 7, across: 2.5, glow: 2 }],
    beam: { along: 10, length: 56, near: 4, spread: 0.3, level: 1 },
  },
  buggy: {
    lamps: [{ along: 7, across: -2, glow: 2 }, { along: 7, across: 2, glow: 2 }],
    beam: { along: 10, length: 60, near: 4, spread: 0.28, level: 1 },
  },
  lancer: {
    lamps: [{ along: 6, across: -2.5, glow: 2 }, { along: 6, across: 2.5, glow: 2 }],
    beam: { along: 10, length: 52, near: 4, spread: 0.3, level: 1 },
  },
  tank: {
    lamps: [{ along: 10, across: -4, glow: 2.5 }, { along: 10, across: 4, glow: 2.5 }],
    beam: { along: 15, length: 60, near: 6, spread: 0.3, level: 1 },
  },
  artillery: {
    lamps: [{ along: 6, across: -3, glow: 2 }, { along: 6, across: 3, glow: 2 }],
    beam: { along: 9, length: 52, near: 4, spread: 0.3, level: 1 },
  },
  tesla: {
    lamps: [{ along: 10, across: -4, glow: 2.5 }, { along: 10, across: 4, glow: 2.5 }],
    beam: { along: 13, length: 60, near: 6, spread: 0.3, level: 1 },
  },
  carrier: {
    lamps: [{ along: 12, across: -4.5, glow: 2.5 }, { along: 12, across: 4.5, glow: 2.5 }],
    beam: { along: 15, length: 60, near: 6, spread: 0.3, level: 1 },
  },
  airTender: {
    lamps: [{ along: 10, across: -3.5, glow: 2 }, { along: 10, across: 3.5, glow: 2 }],
    beam: { along: 13, length: 54, near: 5, spread: 0.3, level: 1 },
  },
  supplier: {
    lamps: [{ along: 10, across: -3.5, glow: 2.5 }, { along: 10, across: 3.5, glow: 2.5 }],
    beam: { along: 13, length: 60, near: 5, spread: 0.3, level: 1 },
  },
  airTransport: {
    lamps: [{ along: 6, across: -8, glow: 2 }, { along: 6, across: 8, glow: 2 }],
    beam: { along: 13, length: 54, near: 5, spread: 0.32, level: 0.8 },
  },
  airTruck: {
    lamps: [{ along: 7, across: 0, glow: 1.5 }],
    beam: { along: 8, length: 44, near: 2, spread: 0.3, level: 0.8 },
  },
  drone: {
    lamps: [{ along: 5, across: 0, glow: 1.5 }],
    beam: { along: 7, length: 40, near: 2, spread: 0.3, level: 0.8 },
  },
  bomber: {
    lamps: [{ along: 9, across: -6, glow: 2 }, { along: 9, across: 6, glow: 2 }],
    beam: { along: 13, length: 56, near: 4, spread: 0.32, level: 0.9 },
  },
  gunship: {
    lamps: [{ along: 10, across: 0, glow: 2.5 }],
    beam: { along: 12, length: 64, near: 4, spread: 0.35, level: 1 },
  },
}

export const UNIT_ART = { mcv, builder, infantry, truck, heavyTruck, rocketeer, flamer, buggy, flak, lancer, tank, artillery, tesla, carrier, supplier, airTender, drone, airTruck, airTransport, gunship, bomber } satisfies Record<UnitType, UnitArt>

/** Сторона кадра турели в пикселях: два тайла, чтобы влез длинный ствол. */
export const TURRET_FRAME = 32

/** Танковая башня: круглая, с люком и длинным стволом с дульным тормозом. */
const cannonTurret: UnitArt = (g, angle, team) => {
  const p = pen(g, angle)
  p.bar(2, 13, 0, 3.6, INK)
  p.bar(2, 12.5, 0, 1.6, IRON[3])
  p.bar(11.5, 14, 0, 4.4, INK)
  p.bar(12, 13.5, 0, 2.6, IRON[2])
  p.dot(0, 0, 5.4, INK)
  p.dot(0, 0, 4.4, STEEL[2])
  p.dot(-1, 0, 3.4, team[0])
  p.dot(-1.5, -1.5, 1.6, team[1])
  p.dot(-2, 1.5, 1, IRON[4])
}

/** Ракетная турель: квадратный блок с двумя пусковыми трубами. */
const rocketTurret: UnitArt = (g, angle, team) => {
  const p = pen(g, angle)
  p.bar(-3, 3, 0, 6.4, INK)
  p.bar(-2.4, 2.4, 0, 5, team[0])
  p.bar(-2.4, -1.2, 0, 5, team[1])
  for (const side of [-1.5, 1.5]) {
    p.bar(0, 6, side, 2.2, INK)
    p.bar(0.5, 5.5, side, 1, IRON[4])
    p.dot(5.6, side, 0.6, HAZARD[2])
  }
}

/** Ремонтная турель: жёлтый купол с рукой-излучателем. */
const repairTurret: UnitArt = (g, angle) => {
  const p = pen(g, angle)
  p.bar(0, 5.5, 0, 2.2, INK)
  p.bar(0, 5, 0, 1, IRON[3])
  p.dot(5.6, 0, 1.5, INK)
  p.dot(5.6, 0, 0.9, 0x7dffa8)
  p.dot(-0.5, 0, 3.4, INK)
  p.dot(-0.5, 0, 2.6, HAZARD[1])
  p.dot(-1.2, -0.8, 1, HAZARD[2])
}

/** Разрядная башня: катушка на кольце и два электрода вперёд со светящимися концами. */
const arcTurret: UnitArt = (g, angle, team) => {
  const p = pen(g, angle)
  for (const side of [-2.6, 2.6]) {
    p.bar(2, 11, side, 2.6, INK)
    p.bar(2, 10, side, 1.2, IRON[3])
    p.dot(11, side, 1.4, ENERGY[1])
    p.dot(11, side, 0.6, ENERGY[2])
  }
  p.dot(0, 0, 5.4, INK)
  p.dot(0, 0, 4.6, IRON[2])
  p.beam(-3.5, -2.5, 2.5, 1.4, team[0])
  p.dot(0, 0, 3.4, INK)
  p.dot(0, 0, 2.6, ENERGY[0])
  p.dot(0, 0, 1.2, ENERGY[2])
}

/** Пассажир багги: плечи и шлем в цвет команды, миниган — светлый блок стволов с жёлтым дульным срезом. */
const gunnerTurret: UnitArt = (g, angle, team) => {
  const p = pen(g, angle)
  p.beam(0, -3.6, 3.6, 4.4, INK)
  p.beam(0, -2.8, 2.8, 2.8, team[1])
  p.bar(0, 7.5, 1.8, 3, INK)
  p.bar(1, 7, 1.8, 1.4, IRON[4])
  p.dot(7.2, 1.8, 0.8, HAZARD[2])
  p.dot(-1, -0.6, 1.5, INK)
  p.dot(-1, -0.6, 0.9, team[2])
}

/**
 * Пушка главного здания: широкий купол цвета команды с линзой и спаренный излучатель с голубыми концами. Купол —
 * along пикселей вперёд от центра, стволы длиной reach. Та же пушка стоит на крыше главного здания и на MCV.
 */
function coreGun(p: Pen, along: number, reach: number, team: TeamColors) {
  for (const side of [-2.2, 2.2]) {
    p.bar(along + 2, along + reach, side, 2.8, INK)
    p.bar(along + 2.5, along + reach - 0.5, side, 1.4, IRON[3])
    p.dot(along + reach, side, 1.3, ENERGY[1])
    p.dot(along + reach, side, 0.6, ENERGY[2])
  }
  p.dot(along, 0, 7.2, INK)
  p.dot(along, 0, 6.2, STEEL[2])
  p.dot(along - 0.8, 0, 4.8, team[0])
  p.dot(along - 1.8, -1.8, 2, team[1])
  p.dot(along + 2.2, 0, 1.8, INK)
  p.dot(along + 2.2, 0, 1.1, ENERGY[0])
}

/** Лазерная турель: купол цвета команды и один излучатель с голубой линзой на конце. */
const laserTurret: UnitArt = (g, angle, team) => {
  const p = pen(g, angle)
  p.bar(1, 10, 0, 2.6, INK)
  p.bar(1.5, 9.5, 0, 1.2, IRON[3])
  p.dot(10, 0, 1.4, ENERGY[1])
  p.dot(10, 0, 0.7, ENERGY[2])
  p.dot(0, 0, 4.6, INK)
  p.dot(0, 0, 3.8, STEEL[2])
  p.dot(-0.6, 0, 2.8, team[0])
  p.dot(-1.2, -1.2, 1.1, team[1])
}

const coreTurret: UnitArt = (g, angle, team) => coreGun(pen(g, angle), 0, 14, team)

export const TURRET_ART = { gunner: gunnerTurret, arc: arcTurret, cannon: cannonTurret, rocket: rocketTurret, repair: repairTurret, laser: laserTurret, core: coreTurret, mcv: coreTurret } satisfies Record<TurretType, UnitArt>
