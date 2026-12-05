/**
 * Двоичные изменения мира. Каждый тик меняются в основном места и повороты едущих — их сотни и тысячи, и в JSON
 * каждое стоило бы под сотню байт. Здесь движение идёт записями по 11–13 байт, выстрелы — их в бою сотни за тик —
 * записями около 30 байт, а всё остальное, редкое, — JSON следом. Кадр: тип (1 байт), тик (4), число записей движения
 * (варинт), записи, число выстрелов (варинт), записи выстрелов (см. ShotRecord), остаток — JSON.
 * Запись: номер сущности (варинт), флаги (1 байт: младший бит — есть ли поворот, остальные семь — за сколько тиков
 * набежало это движение, без единицы, см. SPAN_MOST), x и y (int32, в 1/POSITION тайла), поворот (int16,
 * в 1/FACING радиана).
 */

import type { WeaponType } from '@kharos/sim/combat'
import type { Shot } from '@kharos/sim/components'
import type { Trace } from '@kharos/sim/terrain'
import type { SightPatch } from '@kharos/sim/vision'
import { deflate } from './compression'

/** JSON-часть кадра. Обзор и увиденные следы относятся к тому же тику, что и компоненты. */
export interface DeltaChanges {
  set: [number, Record<string, object>][]
  unset: [number, string[]][]
  remove: number[]
  sight?: SightPatch
  traces?: Trace[]
}

/** Сколько долей тайла в единице координаты: 1/256 тайла глазу не видна. */
export const POSITION = 256
/** Сколько долей радиана в единице поворота: ±π укладывается в int16. */
export const FACING = 10000
/** Дробные поля JSON и координаты двоичного выстрела округляются до тысячных. */
export const WIRE_PRECISION = 1000

const DELTA = 1
/** Кадр с картой мира: тип (1 байт), затем карта saveLand, сжатая deflate. */
export const LAND = 2
const HAS_FACING = 1
/**
 * Самый долгий срок движения, который влезает в запись, в тиках. Хост шлёт сущность не каждый тик, см. replication/world.ts:
 * клиент ведёт её к новому месту столько тиков, сколько она ждала, а не прыжком за один.
 */
export const SPAN_MOST = 128

/** Сколько чисел на запись движения в разобранном кадре: номер, x, y, поворот, срок. */
export const MOTION_FIELDS = 5

/** Движение сущности в целых единицах сети: x, y и поворот; null — поворота у сущности нет. */
export type Motion = [x: number, y: number, facing: number | null]

/**
 * Выстрел в кадре: номер сущности, компонент Shot и тик рождения (см. wire.ts). Запись: номер (варинт), оружие (байт —
 * код из WEAPON_CODES), флаги (байт: стена, по воздуху), игрок, стрелок + 1 и цель + 1 (варинты; ноль — никого),
 * fromX, fromY, toX, toY (int32, в тысячных тайла — как округляет JSON, см. wire.ts), тик рождения (4 байта), срок
 * в тиках (варинт). Клиенту он приходит так же, как пришёл бы в set.
 */
type WireShot = Omit<ReturnType<typeof Shot.create>, 'prevX' | 'prevY' | 'age'>
export type ShotRecord = [id: number, shot: WireShot, born: number]
/** Коды протокола v54. Новый вид получает свободный байт независимо от его места в каталоге. */
const WEAPON_CODES: Record<WeaponType, number> = {
  rifle: 0, machinegun: 1, cannon: 2, launcher: 3, laser: 4, artillery: 5,
  bomb: 6, flame: 7, flak: 8, coreGun: 9, arc: 10,
}
const weaponByCode: (WeaponType | undefined)[] = []
for (const weapon of Object.keys(WEAPON_CODES) as WeaponType[]) weaponByCode[WEAPON_CODES[weapon]] = weapon
const BLOCKED = 1
const AIR = 2
/** Самая длинная запись выстрела в байтах: под неё берётся место. */
const SHOT_MOST = 5 + 1 + 1 + 5 * 3 + 16 + 4 + 5

const encoder = new TextEncoder()
const decoder = new TextDecoder()

/** Полная карта мира в кадре LAND. */
export async function encodeLand(land: Uint8Array): Promise<Uint8Array> {
  const packed = await deflate(land)
  const frame = new Uint8Array(1 + packed.length)
  frame[0] = LAND
  frame.set(packed, 1)
  return frame
}

/** Место и поворот в единицах сети: их и сравнивает хост, и шлёт. */
export const quantize = (x: number, y: number, facing?: number): Motion => [
  Math.round(x * POSITION),
  Math.round(y * POSITION),
  facing === undefined ? null : Math.round(facing * FACING),
]

/**
 * Собирает кадр изменений: motions — номер сущности, её движение и за сколько тиков оно набежало; shots — выстрелы;
 * json — остальное.
 */
export function encodeDelta(tick: number, motions: [id: number, motion: Motion, span: number][], shots: ShotRecord[], json: string): Uint8Array {
  const text = encoder.encode(json)
  const bytes = new Uint8Array(1 + 4 + 5 + motions.length * 16 + 5 + shots.length * SHOT_MOST + text.length)
  const view = new DataView(bytes.buffer)
  let at = 0
  const varint = (value: number) => {
    while (value >= 0x80) {
      bytes[at++] = (value & 0x7f) | 0x80
      value >>>= 7
    }
    bytes[at++] = value
  }
  bytes[at++] = DELTA
  view.setUint32(at, tick)
  at += 4
  varint(motions.length)
  for (const [id, [x, y, facing], span] of motions) {
    varint(id)
    bytes[at++] = (facing === null ? 0 : HAS_FACING) | ((Math.min(SPAN_MOST, Math.max(1, span)) - 1) << 1)
    view.setInt32(at, x)
    view.setInt32(at + 4, y)
    at += 8
    if (facing !== null) {
      view.setInt16(at, facing)
      at += 2
    }
  }
  varint(shots.length)
  for (const [id, shot, born] of shots) {
    varint(id)
    const code = WEAPON_CODES[shot.weapon]
    if (typeof code !== 'number') throw new RangeError(`Неизвестный вид оружия: ${shot.weapon}`)
    bytes[at++] = code
    bytes[at++] = (shot.blocked ? BLOCKED : 0) | (shot.air ? AIR : 0)
    varint(shot.player)
    varint(shot.source + 1)
    varint(shot.target + 1)
    view.setInt32(at, Math.round(shot.fromX * WIRE_PRECISION))
    view.setInt32(at + 4, Math.round(shot.fromY * WIRE_PRECISION))
    view.setInt32(at + 8, Math.round(shot.toX * WIRE_PRECISION))
    view.setInt32(at + 12, Math.round(shot.toY * WIRE_PRECISION))
    view.setInt32(at + 16, born)
    at += 20
    varint(shot.life)
  }
  bytes.set(text, at)
  return bytes.subarray(0, at + text.length)
}

/**
 * Разбирает кадр изменений. motion — номер, x, y, поворот и срок в тиках подряд, уже в тайлах и радианах; поворота
 * нет — NaN.
 */
export function decodeDelta(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  let at = 0
  const varint = () => {
    let value = 0
    for (let shift = 0; shift <= 28; shift += 7) {
      const byte = view.getUint8(at++)
      if (shift === 28 && byte > 15) break
      value += (byte & 0x7f) * 2 ** shift
      if (byte < 0x80) return value
    }
    throw new RangeError('Число не помещается в поле сетевого кадра')
  }
  if (bytes[at++] !== DELTA) throw new Error('Неизвестный двоичный кадр')
  const tick = view.getUint32(at)
  at += 4
  const count = varint()
  // Даже без поворота запись содержит номер, флаги и две координаты.
  if (count > (bytes.byteLength - at) / 10) throw new RangeError('Неполный кадр движения')
  const motion: number[] = new Array(count * MOTION_FIELDS)
  for (let i = 0; i < count; i++) {
    const record = i * MOTION_FIELDS
    motion[record] = varint()
    const flags = bytes[at++]
    motion[record + 1] = view.getInt32(at) / POSITION
    motion[record + 2] = view.getInt32(at + 4) / POSITION
    at += 8
    if (flags & HAS_FACING) {
      motion[record + 3] = view.getInt16(at) / FACING
      at += 2
    } else motion[record + 3] = NaN
    motion[record + 4] = (flags >> 1) + 1
  }
  const shots: [number, Record<string, object>][] = []
  for (let left = varint(); left > 0; left--) {
    const id = varint()
    const code = view.getUint8(at++)
    const weapon = weaponByCode[code]
    if (weapon === undefined) throw new RangeError(`Неизвестный код оружия: ${code}`)
    const flags = bytes[at++]
    const player = varint()
    const source = varint() - 1
    const target = varint() - 1
    const coordinate = (offset: number) => view.getInt32(at + offset) / WIRE_PRECISION
    const shot: WireShot & { born: number } = { weapon, player, source, target, fromX: coordinate(0), fromY: coordinate(4), toX: coordinate(8), toY: coordinate(12), life: 0, blocked: !!(flags & BLOCKED), air: !!(flags & AIR), born: view.getInt32(at + 16) }
    at += 20
    shot.life = varint()
    shots.push([id, { Shot: shot }])
  }
  const rest = JSON.parse(decoder.decode(bytes.subarray(at))) as DeltaChanges
  // Выстрел клиенту — тот же set: новая сущность или поменявшийся компонент.
  return { tick, motion, ...rest, set: shots.length ? [...shots, ...rest.set] : rest.set }
}
