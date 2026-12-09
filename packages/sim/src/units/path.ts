/** Можно ли юниту находиться в тайле. */
export type Walkable = (x: number, y: number) => boolean
/**
 * Во сколько раз шаг по тайлу дороже шага по ровному: 1 — ровное, больше — медленная местность, меньше — дорога.
 * Не меньше fastest, переданного в findPath.
 */
export type Slowness = (x: number, y: number) => number

const EVEN: Slowness = () => 1

/** Сколько тайлов поиск осматривает, прежде чем сдаться и повести к ближайшему найденному, если не сказано иначе. */
export const SEARCH_LIMIT = 20000
const DIAGONAL = Math.SQRT2
/** Насколько по бокам от линии движения должно быть свободно, в тайлах. */
const CLEARANCE = 0.3

/** Куча с наименьшим приоритетом наверху: очередь тайлов для поиска. */
class Heap {
  private readonly items: number[] = []
  private readonly priorities: number[] = []

  size = 0

  push(item: number, priority: number) {
    const { items, priorities } = this
    let at = this.size++
    while (at > 0) {
      const parent = (at - 1) >> 1
      if (priorities[parent] <= priority) break
      items[at] = items[parent]
      priorities[at] = priorities[parent]
      at = parent
    }
    items[at] = item
    priorities[at] = priority
  }

  pop() {
    const { items, priorities } = this
    const top = items[0]
    const size = --this.size
    const item = items[size]
    const priority = priorities[size]
    if (size) {
      let at = 0
      for (;;) {
        let child = at * 2 + 1
        if (child >= size) break
        if (child + 1 < size && priorities[child + 1] < priorities[child]) child++
        if (priorities[child] >= priority) break
        items[at] = items[child]
        priorities[at] = priorities[child]
        at = child
      }
      items[at] = item
      priorities[at] = priority
    }
    return top
  }
}

let searched = 0
/** Сколько тайлов осмотрели все поиски пути с начала работы: по приросту видно, во что обошлись поиски за тик. */
export const searchedTiles = () => searched
/** До какого значения searched поискам можно осматривать тайлы: норма тика, см. searchQuota. */
let cap = Infinity

/**
 * Норма: поиски пути внутри run вместе осматривают не больше tiles тайлов. Норма — лимит самих поисков, а не проверка
 * между ними: один долгий поиск её не перешагнёт. Вложенная норма не шире внешней. Снимается и когда run бросил:
 * иначе норма осталась бы навсегда, и путей не находил бы никто.
 */
export function withSearchQuota<T>(tiles: number, run: () => T): T {
  const previous = cap
  cap = Math.min(cap, searched + Math.max(0, tiles))
  cut = false
  try {
    return run()
  } finally {
    cap = previous
  }
}

/** Оборвала ли норма последний поиск, см. searchCut. */
let cut = false

/**
 * Оборвала ли норма последний findPath: ему досталось меньше тайлов, чем он просил, и он истратил их все. Такой
 * поиск — не ответ «пути нет»: тому, кто искал, надо подождать следующего тика, а не бросать цель. Поиск, упёршийся
 * в собственный лимит, оборванным не считается: его неполный путь годится, юнит продолжит с его конца.
 */
export const searchCut = () => cut

/** Сначала четыре стороны, затем диагонали. От порядка зависят проверка углов и выбор из равных путей. */
const STEPS = [
  { dx: 1, dy: 0, price: 1 },
  { dx: -1, dy: 0, price: 1 },
  { dx: 0, dy: 1, price: 1 },
  { dx: 0, dy: -1, price: 1 },
  { dx: 1, dy: 1, price: DIAGONAL },
  { dx: 1, dy: -1, price: DIAGONAL },
  { dx: -1, dy: 1, price: DIAGONAL },
  { dx: -1, dy: -1, price: DIAGONAL },
] as const

/** Сторона окна вокруг старта, внутри которого поиск хранит тайлы в массивах, а не в словарях: так в разы быстрее. */
const WINDOW = 512
const HALF = WINDOW / 2

/** Цель у края окна или дальше. Поиск к точке может вернуть только часть пути. */
export const beyondWindow = (fromX: number, fromY: number, toX: number, toY: number) => Math.abs(toX - fromX) >= HALF - 1 || Math.abs(toY - fromY) >= HALF - 1

/** Попадает ли тайл в окно поиска. Начало находится в ячейке (HALF, HALF). */
export const inPathWindow = (fromX: number, fromY: number, x: number, y: number) =>
  x >= fromX - HALF && x < fromX + HALF && y >= fromY - HALF && y < fromY + HALF

/** На сколько тайлов достаточно приблизиться за один участок пути к далёкому месту работы. */
const APPROACH_LEG = 64

/** Память поиска в окне, одна на все поиски. Тайл относится к текущему поиску, если его метка равна generation. */
let stamps: Uint32Array | undefined
let costs: Float64Array
let expanded: Float64Array
let parents: Int32Array
let passable: Uint8Array
let prices: Float64Array
let generation = 0
const windowQueue = new Heap()

/**
 * Кратчайший путь по тайлам от (fromX, fromY) до (toX, toY), алгоритм A*. Ходить можно в восемь сторон,
 * но не наискось мимо угла препятствия. Возвращает тайлы пути подряд: x, y, x, y… — без начального.
 * Если до цели не дойти, ведёт к ближайшему к ней тайлу, до которого дойти можно.
 * near — на сколько тайлов достаточно подойти к цели: путь кончается в первом найденном тайле не дальше этого.
 * limit — сколько тайлов поиск осматривает, прежде чем сдаться. slowness — цена шага по тайлу: путь ищется самый быстрый,
 * а не самый короткий; fastest — самая низкая цена шага, какая бывает у этого юнита (дорога).
 */
export function findPath(walkable: Walkable, fromX: number, fromY: number, toX: number, toY: number, near = 0, limit = SEARCH_LIMIT, slowness = EVEN, fastest = 1): number[] {
  const goal = {
    x: toX, y: toY, distance: (x: number, y: number) => octile(Math.abs(toX - x), Math.abs(toY - y)),
    reached: near
      ? (x: number, y: number) => (x - toX) ** 2 + (y - toY) ** 2 <= near * near
      : (x: number, y: number) => x === toX && y === toY,
  }
  return limitedSearch(walkable, fromX, fromY, goal, limit, slowness, fastest)
}

interface Goal {
  x: number
  y: number
  distance(x: number, y: number): number
  reached(x: number, y: number): boolean
}

const octile = (dx: number, dy: number) => Math.max(dx, dy) + (DIAGONAL - 1) * Math.min(dx, dy)

/** Путь к любому подходящему тайлу. Прямоугольник даёт нижнюю оценку расстояния до его целей. */
export function findPathToArea(walkable: Walkable, fromX: number, fromY: number, area: { left: number; top: number; right: number; bottom: number }, reached: Goal['reached'], slowness: Slowness, fastest: number) {
  const { left, top, right, bottom } = area
  const x = Math.max(left, Math.min(fromX, right))
  const y = Math.max(top, Math.min(fromY, bottom))
  const distance = (x: number, y: number) => octile(Math.max(0, left - x, x - right), Math.max(0, top - y, y - bottom))
  // Ближайшая точка прямоугольника за окном — в нём нет ни одной конечной точки. Ищем до первого
  // достаточного сближения. Так дорога может огибать препятствие с любой стороны, а остаток нормы
  // тика достаётся другим рейсам. При пересечении с окном по-прежнему нужен настоящий подъезд.
  const far = !inPathWindow(fromX, fromY, x, y)
  const next = distance(fromX, fromY) - APPROACH_LEG
  const stop = far ? (tx: number, ty: number) => distance(tx, ty) <= next : reached
  const tiles = limitedSearch(walkable, fromX, fromY, { x, y, distance, reached: stop }, SEARCH_LIMIT, slowness, fastest)
  const endX = tiles.at(-2) ?? fromX
  const endY = tiles.at(-1) ?? fromY
  if (reached(endX, endY)) return { tiles, x: endX, y: endY }
  // Цель работы сохраняется. Следующий участок построит рабочее задание.
  if (tiles.length && !searchCut() && beyondWindow(fromX, fromY, x, y)) return { tiles, x, y }
}

function limitedSearch(walkable: Walkable, fromX: number, fromY: number, goal: Goal, limit: number, slowness: Slowness, fastest: number) {
  // Норма тика кончилась — искать нечем: пути нет.
  const narrowed = cap - searched < limit
  cut = false
  limit = Math.min(limit, cap - searched)
  if (limit <= 0) {
    cut = true
    return []
  }
  try {
    return search(walkable, fromX, fromY, goal, limit, slowness, fastest)
  } finally {
    cut = narrowed && searched >= cap
  }
}

function search(walkable: Walkable, fromX: number, fromY: number, goal: Goal, limit: number, slowness: Slowness, fastest: number): number[] {
  if (!beyondWindow(fromX, fromY, goal.x, goal.y)) {
    const path = findNearPath(walkable, fromX, fromY, goal, limit, slowness, fastest)
    if (path) return path
  } else {
    // Цель за окном: путь ведёт к ближайшему к ней тайлу окна, дальше юнит ищет оттуда, см. movement.ts.
    // Искать сразу весь путь словарями — в разы дольше, а армии с дальним приказом нужны сотни путей.
    const path = findNearPath(walkable, fromX, fromY, goal, limit, slowness, fastest, true)
    if (path?.length) return path
  }
  limit = Math.min(limit, cap - searched)
  if (limit <= 0) return []
  return findFarPath(walkable, fromX, fromY, goal, limit, slowness, fastest)
}

/**
 * Поиск пути внутри окна вокруг старта. Возвращает null, если цель не найдена, а поиск упёрся в край окна:
 * тогда путь, возможно, лежит за ним, и искать надо без окна. partial — вести к ближайшему к цели тайлу и тогда.
 */
function findNearPath(walkable: Walkable, fromX: number, fromY: number, goal: Goal, limit: number, slowness: Slowness, fastest: number, partial = false): number[] | null {
  if (!stamps) {
    stamps = new Uint32Array(WINDOW * WINDOW)
    costs = new Float64Array(WINDOW * WINDOW)
    expanded = new Float64Array(WINDOW * WINDOW)
    parents = new Int32Array(WINDOW * WINDOW)
    passable = new Uint8Array(WINDOW * WINDOW)
    prices = new Float64Array(WINDOW * WINDOW)
  }
  const stamp = stamps
  const current = ++generation
  // Левый верхний тайл окна.
  const originX = fromX - HALF
  const originY = fromY - HALF
  const distance = (x: number, y: number) => goal.distance(x, y) * fastest
  // После достижения цели или исчерпания нормы в очереди остаются тайлы.
  // Следующий поиск заново заполняет только рабочую часть обоих массивов.
  const open = windowQueue
  open.size = 0
  const start = HALF * WINDOW + HALF
  stamp[start] = current
  costs[start] = 0
  expanded[start] = -1
  passable[start] = 1
  open.push(start, distance(fromX, fromY))

  let closest = start
  let closestDistance = distance(fromX, fromY)
  let visited = 0
  let found = false
  let edge = false

  while (open.size && visited < limit) {
    visited++
    const at = open.pop()
    // В куче остаются старые записи улучшенного тайла. Его соседи уже проверены по нынешней цене.
    // Запись по-прежнему входит в лимит, чтобы порядок и результат ограниченного поиска сохранялись.
    const reached = costs[at]
    if (expanded[at] === reached) continue
    expanded[at] = reached
    const localX = at % WINDOW
    const localY = (at - localX) / WINDOW
    const x = localX + originX
    const y = localY + originY
    if (goal.reached(x, y)) {
      closest = at
      found = true
      break
    }
    for (const { dx, dy, price } of STEPS) {
      const nextLocalX = localX + dx
      const nextLocalY = localY + dy
      if (nextLocalX < 0 || nextLocalY < 0 || nextLocalX >= WINDOW || nextLocalY >= WINDOW) {
        edge = true
        continue
      }
      const next = at + dy * WINDOW + dx
      if (stamp[next] !== current) {
        stamp[next] = current
        costs[next] = Infinity
        expanded[next] = -1
        passable[next] = walkable(x + dx, y + dy) ? 1 : 0
        prices[next] = passable[next] ? slowness(x + dx, y + dy) : Infinity
      }
      if (!passable[next]) continue
      const total = reached + price * prices[next]
      if (total >= costs[next]) continue
      // Если диагональ внутри окна, обе её стороны тоже внутри и уже проверены в этом обходе.
      if (dx && dy && (!passable[at + dx] || !passable[at + dy * WINDOW])) continue
      costs[next] = total
      parents[next] = at
      const left = distance(x + dx, y + dy)
      if (left < closestDistance) {
        closest = next
        closestDistance = left
      }
      open.push(next, total + left)
    }
  }
  if (!found && edge && !partial) {
    searched += visited
    return null
  }

  searched += visited
  const path: number[] = []
  for (let at = closest; at !== start; at = parents[at]) {
    path.push(Math.floor(at / WINDOW) + originY, (at % WINDOW) + originX)
  }
  return path.reverse()
}

/** То же, что findPath, но без окна: тайлы хранятся в словарях. Медленнее, зато годится для пути любой длины. */
function findFarPath(walkable: Walkable, fromX: number, fromY: number, goal: Goal, limit: number, slowness: Slowness, fastest: number): number[] {
  // Тайлы нумеруются относительно старта: поиск не уходит дальше SEARCH_LIMIT шагов, этого окна хватает.
  const SPAN = 1 << 15
  const key = (x: number, y: number) => (y - fromY + SPAN / 2) * SPAN + (x - fromX + SPAN / 2)
  const distance = (x: number, y: number) => goal.distance(x, y) * fastest

  const cost = new Map<number, number>()
  const parent = new Map<number, number>()
  const open = new Heap()
  const start = key(fromX, fromY)
  cost.set(start, 0)
  open.push(start, distance(fromX, fromY))

  let closest = start
  let closestDistance = distance(fromX, fromY)
  let visited = 0

  while (open.size && visited < limit) {
    visited++
    const current = open.pop()
    const x = (current % SPAN) + fromX - SPAN / 2
    const y = Math.floor(current / SPAN) + fromY - SPAN / 2
    if (goal.reached(x, y)) {
      closest = current
      break
    }
    const reached = cost.get(current)!
    for (const { dx, dy, price } of STEPS) {
      const nextX = x + dx
      const nextY = y + dy
      if (!walkable(nextX, nextY)) continue
      if (dx && dy && (!walkable(nextX, y) || !walkable(x, nextY))) continue
      const next = key(nextX, nextY)
      const total = reached + price * slowness(nextX, nextY)
      if (total >= (cost.get(next) ?? Infinity)) continue
      cost.set(next, total)
      parent.set(next, current)
      const left = distance(nextX, nextY)
      if (left < closestDistance) {
        closest = next
        closestDistance = left
      }
      open.push(next, total + left)
    }
  }

  searched += visited
  const path: number[] = []
  for (let at = closest; at !== start; at = parent.get(at)!) {
    path.push(Math.floor(at / SPAN) + fromY - SPAN / 2, (at % SPAN) + fromX - SPAN / 2)
  }
  return path.reverse()
}

/**
 * Свободен ли прямой путь между двумя точками (в тайлах, дробных) с запасом по бокам. Со slowness прямая годится,
 * только если на ней нет тайлов медленнее концов: спрямление не должно срезать угол через болото. Если хоть один конец
 * на дороге, прямая не заходит на тайлы медленнее него: иначе спрямление уводило бы с дороги.
 */
export function isClear(walkable: Walkable, fromX: number, fromY: number, toX: number, toY: number, slowness = EVEN) {
  const dx = toX - fromX
  const dy = toY - fromY
  const length = Math.hypot(dx, dy)
  if (!length) return walkable(Math.floor(fromX), Math.floor(fromY))
  const sideX = (-dy / length) * CLEARANCE
  const sideY = (dx / length) * CLEARANCE
  const steps = Math.ceil(length / 0.2)
  const from = slowness(Math.floor(fromX), Math.floor(fromY))
  const to = slowness(Math.floor(toX), Math.floor(toY))
  // С дороги прямая не сходит: срезав по обочине, юнит ехал бы медленнее, чем по найденному пути.
  const slowest = Math.min(from, to) < 1 ? Math.min(from, to) : Math.max(from, to)
  let prevLeftX = NaN
  let prevLeftY = NaN
  let prevRightX = NaN
  let prevRightY = NaN
  let prevCenterX = NaN
  let prevCenterY = NaN
  for (let i = 0; i <= steps; i++) {
    const x = fromX + (dx * i) / steps
    const y = fromY + (dy * i) / steps
    const leftX = Math.floor(x + sideX)
    const leftY = Math.floor(y + sideY)
    if (leftX !== prevLeftX || leftY !== prevLeftY) {
      if (!walkable(leftX, leftY)) return false
      prevLeftX = leftX
      prevLeftY = leftY
    }
    const rightX = Math.floor(x - sideX)
    const rightY = Math.floor(y - sideY)
    if (rightX !== prevRightX || rightY !== prevRightY) {
      if ((rightX !== leftX || rightY !== leftY) && !walkable(rightX, rightY)) return false
      prevRightX = rightX
      prevRightY = rightY
    }
    const centerX = Math.floor(x)
    const centerY = Math.floor(y)
    if (centerX !== prevCenterX || centerY !== prevCenterY) {
      if (slowness(centerX, centerY) > slowest) return false
      prevCenterX = centerX
      prevCenterY = centerY
    }
  }
  return true
}

/**
 * Спрямляет путь: выбрасывает точки, мимо которых можно пройти по прямой. Точки — дробные, x, y подряд;
 * (fromX, fromY) — откуда путь начинается. Без этого юнит ходил бы по сетке лесенкой.
 */
export function smoothPath(walkable: Walkable, fromX: number, fromY: number, points: number[], slowness = EVEN) {
  const result: number[] = []
  let anchorX = fromX
  let anchorY = fromY
  let at = 0
  const visible = (index: number) => isClear(walkable, anchorX, anchorY, points[index], points[index + 1], slowness)
  while (at < points.length) {
    // Самая дальняя точка, видная из опорной, становится новой опорной. Проверять подряд каждую — квадрат от длины
    // пути, а у армии путей сотни: дальность ищется скачками вдвое, потом делением пополам.
    let next = at
    let step = 2
    while (next + step < points.length && visible(next + step)) {
      next += step
      step *= 2
    }
    for (step >>= 1; step >= 2; step >>= 1) {
      const far = Math.min(next + step, points.length - 2)
      if (far > next && visible(far)) next = far
    }
    anchorX = points[next]
    anchorY = points[next + 1]
    result.push(anchorX, anchorY)
    at = next + 2
  }
  return result
}
