/** Разреженная сетка. Порядок обхода влияет на разъезд юнитов и выбор места у цели. */
export class UnitGrid<T> {
  private readonly rows = new Map<number, Map<number, T[]>>()

  constructor(private readonly size: number) {}

  add(x: number, y: number, unit: T) {
    const cellX = Math.floor(x / this.size)
    const cellY = Math.floor(y / this.size)
    let row = this.rows.get(cellY)
    if (!row) {
      row = new Map()
      this.rows.set(cellY, row)
    }
    const cell = row.get(cellX)
    if (cell) cell.push(unit)
    else row.set(cellX, [unit])
  }

  /** Посещает все ячейки, касающиеся прямоугольника. Точное расстояние проверяет вызывающий код. */
  visit(left: number, top: number, right: number, bottom: number, visit: (unit: T) => void) {
    const firstX = Math.floor(left / this.size)
    const lastX = Math.floor(right / this.size)
    const lastY = Math.floor(bottom / this.size)
    for (let y = Math.floor(top / this.size); y <= lastY; y++) {
      const row = this.rows.get(y)
      if (!row) continue
      for (let x = firstX; x <= lastX; x++) {
        const cell = row.get(x)
        if (cell) for (const unit of cell) visit(unit)
      }
    }
  }
}
