import type { Point } from './camera'

const SLOP = 8
const HOLD_MS = 450
const PAIR_TAP_MS = 500

type Contact = Point & { id: number; time: number }
type Phase = 'down' | 'move' | 'up'
type Mode = 'tap' | 'pan' | 'box' | 'stroke' | 'pair'

export type TouchAction =
  | { kind: 'strokeStart' | 'boxStart' | 'boxMove' | 'strokeMove' | 'finish'; point: Point }
  | { kind: 'tap'; point: Point; held?: true }
  | { kind: 'pinch'; from: Point; to: Point; scale: number }
  | { kind: 'pan'; dx: number; dy: number }
  | { kind: 'cancel' | 'clear' | 'release' }

const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y)

/** У жеста один владелец, а переход от двух пальцев к одному продолжает только панораму. */
export class TouchGesture {
  private readonly contacts = new Map<number, Contact>()
  private start: Contact | null = null
  private mode: Mode = 'tap'
  private possiblePairTap = false
  private pairStart = 0
  private readonly pairOrigins = new Map<number, Contact>()

  get active() {
    return this.contacts.size > 0
  }

  has(id: number) {
    return this.contacts.has(id)
  }

  holding(now: number): Point | null {
    return this.active && this.start && this.mode === 'tap' && now - this.start.time >= HOLD_MS ? this.start : null
  }

  cancel() {
    this.contacts.clear()
    this.pairOrigins.clear()
    this.start = null
    this.possiblePairTap = false
  }

  private pair(contacts = this.contacts) {
    const [a, b] = contacts.values()
    return a && b ? { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, distance: distance(a, b) } : null
  }

  update(phase: Phase, point: Contact, stroke = false, box = true): TouchAction[] {
    const previous = this.contacts.get(point.id)
    if (phase === 'down') {
      if (previous) return []
      const count = this.contacts.size
      this.contacts.set(point.id, point)
      if (count === 0) {
        this.start = point
        this.mode = stroke ? 'stroke' : 'tap'
        return stroke ? [{ kind: 'strokeStart', point }] : []
      }
      this.possiblePairTap = count === 1 && (this.mode === 'tap' || this.mode === 'stroke') &&
        point.time - this.start!.time <= PAIR_TAP_MS && distance(this.start!, this.contacts.values().next().value!) <= SLOP
      this.pairStart = point.time
      this.pairOrigins.clear()
      for (const [id, contact] of this.contacts) this.pairOrigins.set(id, contact)
      this.mode = 'pair'
      return [{ kind: 'cancel' }]
    }

    if (!previous) return []
    const wasPairTap = this.possiblePairTap
    const origin = this.pairOrigins.get(point.id)
    if (origin && distance(origin, point) > SLOP) this.possiblePairTap = false
    if (phase === 'up') {
      this.contacts.delete(point.id)
      if (this.contacts.size) return []
      const mode = this.mode
      const clear = this.possiblePairTap && point.time - this.pairStart <= PAIR_TAP_MS
      const tapped = mode === 'tap' && this.start && distance(this.start, point) <= SLOP
      const held = this.start !== null && point.time - this.start.time >= HOLD_MS
      this.cancel()
      if (clear) return [{ kind: 'clear' }]
      if (tapped) return [{ kind: 'tap', point, ...(held ? { held: true as const } : {}) }]
      if (mode === 'box' || mode === 'stroke') return [{ kind: 'finish', point }]
      return [{ kind: 'release' }]
    }

    const before = this.pair(wasPairTap ? this.pairOrigins : this.contacts)
    this.contacts.set(point.id, point)
    if (this.mode === 'pair') {
      if (this.possiblePairTap) return []
      const after = this.pair()
      if (before && after) return [{ kind: 'pinch', from: before, to: after, scale: before.distance && after.distance ? after.distance / before.distance : 1 }]
      const from = wasPairTap && origin ? origin : previous
      return this.contacts.size === 1 ? [{ kind: 'pan', dx: point.x - from.x, dy: point.y - from.y }] : []
    }
    if (this.mode === 'stroke') return [{ kind: 'strokeMove', point }]
    if (this.mode === 'box') return [{ kind: 'boxMove', point }]
    if (this.mode === 'pan') return [{ kind: 'pan', dx: point.x - previous.x, dy: point.y - previous.y }]
    const start = this.start!
    if (distance(start, point) <= SLOP) return []
    if (box && point.time - start.time >= HOLD_MS) {
      this.mode = 'box'
      return [{ kind: 'boxStart', point: start }, { kind: 'boxMove', point }]
    }
    this.mode = 'pan'
    return [{ kind: 'pan', dx: point.x - start.x, dy: point.y - start.y }]
  }
}
