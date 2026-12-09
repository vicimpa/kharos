// От нуля в обе стороны: 0, −1, 1, −2, 2, … дают индексы 0, 1, 2, 3, 4, …
const indexOf = (n: number) => n < 0 ? -2 * n - 1 : 2 * n

// В каждой вертикальной полосе создаём только занятые строки шириной в 32 ячейки.
const SHIFT = 5
const WIDTH = 1 << SHIFT
const MASK = WIDTH - 1
type Row<T> = (T[] | undefined)[]
type Strip<T> = (Row<T> | undefined)[]

/** Разреженная сетка. Порядок обхода влияет на разъезд юнитов и выбор места у цели. */
export class UnitGrid<T> {
  private readonly strips: (Strip<T> | undefined)[] = []

  constructor(private readonly size: number) {}

  add(x: number, y: number, unit: T) {
    const cellX = Math.floor(x / this.size)
    const cellY = Math.floor(y / this.size)
    const strip = this.strips[indexOf(cellX >> SHIFT)] ??= []
    const row: Row<T> = strip[indexOf(cellY)] ??= new Array(WIDTH)
    const index = cellX & MASK
    const cell = row[index]
    if (cell) cell.push(unit)
    else row[index] = [unit]
  }

  /** Записывает непустые ячейки по строкам и возвращает число записанных. Буфер можно использовать повторно. */
  cells(left: number, top: number, right: number, bottom: number, out: (readonly T[])[]) {
    const firstX = Math.floor(left / this.size)
    const lastX = Math.floor(right / this.size)
    const firstY = Math.floor(top / this.size)
    const lastY = Math.floor(bottom / this.size)
    const first = firstX >> SHIFT
    const last = lastX >> SHIFT
    // Обычно все соседи в одной полосе. Тогда находим её сразу для всех строк.
    if (first === last) {
      const strip = this.strips[indexOf(first)]
      return strip ? this.collect(strip, firstX & MASK, lastX & MASK, firstY, lastY, out, 0) : 0
    }

    // На стыке полос дочитываем строку слева направо, прежде чем начать следующую.
    let count = 0
    for (let y = firstY; y <= lastY; y++) {
      for (let x = first; x <= last; x++) {
        const strip = this.strips[indexOf(x)]
        if (!strip) continue
        const from = x === first ? firstX & MASK : 0
        const to = x === last ? lastX & MASK : MASK
        count = this.collect(strip, from, to, y, y, out, count)
      }
    }
    return count
  }

  private collect(strip: Strip<T>, left: number, right: number, top: number, bottom: number, out: (readonly T[])[], count: number) {
    for (let y = top; y <= bottom; y++) {
      const row = strip[indexOf(y)]
      if (!row) continue
      for (let x = left; x <= right; x++) {
        const cell = row[x]
        if (cell) out[count++] = cell
      }
    }
    return count
  }
}
