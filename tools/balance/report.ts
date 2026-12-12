export const round = (value: number, digits = 2) => Number(value.toFixed(digits))
export const pad = (value: string | number, width: number) => String(value).padStart(width)
/** Время в секундах как «м:сс». */
export const clock = (time: number) => `${Math.floor(time / 60)}:${String(Math.floor(time % 60)).padStart(2, '0')}`

/** Печатает таблицу: первый столбец шире остальных. */
export function printTable(head: (string | number)[], rows: (string | number)[][], first = 14, rest = 9) {
  const line = (cells: (string | number)[]) => [pad(cells[0], first), ...cells.slice(1).map((cell) => pad(cell, rest))].join(' ')
  console.log(line(head))
  for (const row of rows) console.log(line(row))
}
