/** Тайлы квадрата кольцами от центра; внутри кольца — по строкам слева направо. */
export function* tilesAround(x: number, y: number, radius: number) {
  for (let ring = 0; ring <= radius; ring++) {
    for (let dy = -ring; dy <= ring; dy++) {
      // Верхняя и нижняя строки целиком, на остальных — только крайние тайлы.
      const step = Math.abs(dy) === ring ? 1 : 2 * ring
      for (let dx = -ring; dx <= ring; dx += step) yield { x: x + dx, y: y + dy }
    }
  }
}
