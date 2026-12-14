import type { DataOf, Entity, Time } from '@kharos/engine/ecs'
import { allied } from '../players/allies'
import { onTurn, ownerOf, turnToward, wrap } from '../common'
import { Flight, Landing, Converting, Path, Position, Unit } from '../components'
import { SEARCH_LIMIT, isClear, searchCut, searchedTiles, withSearchQuota } from './path'
import type { Sim } from '../state'
import { UnitGrid } from './grid'
import { withUnitSpace } from './space'
import { JAM_TRIES, orderMove } from './destination'
import { UNITS } from './unitTypes'
import { canStand, fastestOf, roadInSight, terrainSpeed } from './passability'

/**
 * Сколько тиков юнит может не подбираться к точке пути ближе, чем подобрался, прежде чем проложить путь заново.
 * Считается не «сдвинулся ли», а «приблизился ли»: ёрзающий на месте в толпе тоже застрял.
 */
const WAIT_TICKS = 30
/**
 * Сколько тиков подряд ехавший напрямую может упираться в местность или здание — скользить вдоль или стоять, — прежде
 * чем попросить путь. Скольжение почти всегда чуть приближает к точке и сошло бы за продвижение: юнит тёрся бы о стену
 * до угла. Ждать WAIT_TICKS тут незачем — местность сама не разойдётся, в отличие от толпы.
 */
const SLIDE_TICKS = 4
/** После поворота у стены полсекунды без продвижения хватает, чтобы отличить упор от скольжения. */
const CORNER_TICKS = 10
/** На сколько тайлов надо подобраться к точке пути ближе прежнего, чтобы это считалось продвижением. */
const PROGRESS = 0.05
/** Сколько раз путь к одной точке прокладывается заново, прежде чем юнит сдастся и встанет. */
const MAX_TRIES = JAM_TRIES
/**
 * Ближе скольких тайлов к цели юнит, исчерпав попытки, сдаётся и встаёт: у цели тесно, и это значит «приехал».
 * Дальше он цель не бросает — приказ не отменяется оттого, что по дороге мешали, — а пробует снова раз в WAIT_TICKS.
 */
const GIVE_UP_REACH = 4
/**
 * Промежуточная точка пути засчитывается, когда юнит подошёл к ней на столько тайлов. Объезжая соседей, он редко
 * проходит точно через точку: требуй точности — кружил бы вокруг неё.
 */
const REACHED = 0.6
/**
 * Последняя точка пути занята другим юнитом: тогда юнит, подъехав к ней на столько тайлов сверх их радиусов,
 * считает, что приехал. Иначе двое с одной целью толкались бы за неё без конца.
 */
const SETTLE = 1
/** Во сколько раз круг разворота считается шире настоящего, когда решается, попадёт ли юнит в точку на ходу. */
const ORBIT_MARGIN = 1.3
/**
 * На сколько секунд вперёд юнит предвидит сближение с соседями. Дальше — рано сворачивать: сосед успеет уйти сам;
 * ближе — поздно: тяжёлая машина не успеет довернуть.
 */
const HORIZON = 1.2
/** Насколько, в радианах, курс может отличаться от направления на точку, чтобы считалось, что юнит едет прямо к ней. */
const AIMED = 0.05
/** Сколько тайлов зазора юнит держит до соседей сверх их радиусов, объезжая их. */
const GAP = 0.1
/** Насколько сильно предвиденное сближение уводит юнит в сторону, против желания ехать к точке. */
const AVOIDANCE = 2
/** Сколько раз за тик разводятся зашедшие друг в друга: одного прохода мало, когда расталкивают цепочкой. */
const SEPARATIONS = 2
/** Сколько юнитов за тик прокладывают путь заново; остальные ждут следующего тика. */
const LOST_SEARCHES = 8
/** Сколько тайлов за тик вместе осматривают перепрокладывающие путь; остальные ждут следующего тика. */
const LOST_TILES = 8000
/** Раз во сколько тиков идущий юнит смотрит, не показалась ли в обзоре дорога. */
const ROAD_LOOK_TICKS = 20
/**
 * На сколько тайлов дальше суммы радиусов юнит замечает соседей: самый быстрый проезжает за HORIZON больше тайла,
 * а встречный — столько же навстречу.
 */
const SENSE = 2.5
/** Сторона ячейки сетки, по которой ищутся соседи, в тайлах. Чем мельче, тем меньше в толпе лишних проверок. */
const CELL = 2
/** Максимальная поправка к окну поиска на ход и расталкивание за один тик. */
const DRIFT = 1
/** Запас на округление при пересчёте расстояния в номера ячеек. */
const CELL_EPSILON = 1e-6
/** Юниты крупнее этого радиуса — редкость: в сетку они не кладутся, их проверяет каждый. */
const LARGE = 0.9

export type MovementPhase = 'grid' | 'steer' | 'contacts' | 'arrivals' | 'routes'

/** На последнем этапе известна работа за весь тик. Одну пару могут растолкнуть несколько раз. */
export interface MovementWork {
  movers: number
  overlaps: number
  replans: number
}

/** Размер очереди на начало одного прохода и число пересечений в нём. */
export interface ContactPass {
  bodies: number
  overlaps: number
}

export type MeasureMovement = (phase: MovementPhase, work?: MovementWork, pass?: ContactPass) => void

type UnitPath = DataOf<[typeof Path]>[0]

/** Номера юнитов с путём могут быть далеко друг от друга после долгой партии. */
const PAGE_SIZE = 256

interface Body {
  entity: Entity
  position: { x: number; y: number }
  unit: { prevX: number; prevY: number }
  radius: number
  /** Масса для расталкивания: крупный сдвигает мелкого сильнее, чем тот его. */
  mass: number
  /** Скорость за прошлый тик, тайлов в секунду: по ней соседи предвидят, где он будет. */
  vx: number
  vy: number
  /** Летающий: с наземными он не сталкивается. */
  air: boolean
  /** Пехота: ей можно к подножию обрыва, см. isWalkable. */
  foot: boolean
  /** Путь на начало тика. Стоящего своего едущий сдвигает с дороги. */
  path?: UnitPath
  /** Пришлось остановиться или скользить вдоль препятствия. */
  blocked: boolean
  /** Разворачивается в здание или меняет высоту. Соседи не могут его сдвинуть. */
  rooted: boolean
  /** Уже в очереди расталкивания. */
  queued: boolean
  /** Последний проверенный свободный тайл в этом проходе. */
  openX: number
  openY: number
  owner: number
}

const inReach = (self: Body, other: Body, dx: number, dy: number, reach: number) => {
  const range = self.radius + other.radius + reach
  return dx * dx + dy * dy < range * range
}

/** Список соседей фиксируем до первого толчка. Координаты каждого читаем заново при расталкивании. */
function gatherInto(self: Body, reach: number, neighbours: Body[], count: number, cells: readonly (readonly Body[])[]) {
  neighbours.length = 0
  const { x, y } = self.position
  for (let i = 0; i < count; i++) {
    const cell = cells[i]
    for (let j = 0; j < cell.length; j++) {
      const other = cell[j]
      if (other === self) continue
      if (inReach(self, other, other.position.x - x, other.position.y - y, reach)) neighbours.push(other)
    }
  }
}

/**
 * Раз в тик: двигает юниты по их путям. Юнит едет к точке пути, предвидя сближение с соседями по их скорости и
 * сворачивая заранее; союзник, что едет рядом в ту же сторону, ему не помеха. Поворачивает он не мгновенно, а со
 * своей скоростью поворота, и едет туда, куда смотрит, — поэтому на поворотах описывает дугу. В стену не упирается,
 * а скользит вдоль неё. Зашедших друг в друга после хода расталкивает: едущий сдвигает стоящего своего, тяжёлый —
 * лёгкого; стоящего чужого не сдвинуть. Летающие летят по прямой над всем и мешают только друг другу.
 */
export function moveUnits(sim: Sim, time: Time, measured?: MeasureMovement) {
  const { world } = sim
  // Соседи с другого слоя не участвуют ни в объезде, ни в толчках, ни в проверке занятой цели.
  const layer = () => ({ grid: new UnitGrid<Body>(CELL), large: [] as Body[] })
  const ground = layer()
  const sky = layer()
  let extent = 0
  // Заполняем только страницы едущих. Деление сохраняет старшие биты номера из сохранения.
  const moving: Body[][] = []
  const movingBody = (entity: Entity) => {
    const page = Math.floor(entity / PAGE_SIZE)
    return moving[page][entity - page * PAGE_SIZE]
  }
  // Клиент рисует юнит между прошлым и нынешним положением, поэтому прошлое запоминается у всех, даже у стоящих.
  world.batch([Position, Unit], (entity, position, unit) => {
    const { radius, speed, kind } = UNITS[unit.type]
    // Скорость за прошлый тик — по тому, где юнит был тогда. Телепорт (выселение из-под здания) скоростью не считается.
    let vx = (position.x - unit.prevX) / time.step
    let vy = (position.y - unit.prevY) / time.step
    // Если обе проекции не превышают speed, длина вектора не больше √2 × speed.
    if ((Math.abs(vx) > speed || Math.abs(vy) > speed) && Math.hypot(vx, vy) > speed * 1.5) vx = vy = 0
    unit.prevX = position.x
    unit.prevY = position.y
    unit.prevFacing = unit.facing
    const landing = kind === 'air' ? world.get(entity, Landing) : undefined
    const body: Body = {
      entity, position, unit, radius, mass: radius * radius, vx, vy, air: kind === 'air' && landing?.height !== 0, foot: kind === 'infantry',
      path: world.get(entity, Path), blocked: false, rooted: world.has(entity, Converting) || !!landing && (landing.rising || landing.height < 1), owner: ownerOf(sim, entity),
      queued: false, openX: NaN, openY: NaN,
    }
    if (body.path) {
      const page = Math.floor(entity / PAGE_SIZE)
      const bodies = moving[page] ??= []
      bodies[entity - page * PAGE_SIZE] = body
    }
    const { grid, large } = body.air ? sky : ground
    if (radius > LARGE) {
      large.push(body)
      return
    }
    // Сетка строится по местам на начало тика; за тик юнит сдвигается куда меньше, чем на ячейку.
    extent = Math.max(extent, radius)
    grid.add(position.x, position.y, body)
  })

  // Сетка хранит центры на начало тика. По каждой оси край любого тела отстоит от своего центра
  // в сетке не дальше extent. Учитываем и движение по пути, и каждый толчок.
  const shift = (body: Body, x: number, y: number) => {
    if (body.radius <= LARGE) {
      const unit = body.unit
      extent = Math.max(extent, body.radius + Math.max(Math.abs(x - unit.prevX), Math.abs(y - unit.prevY)))
    }
    body.position.x = x
    body.position.y = y
  }

  measured?.('grid')

  const cells: (readonly Body[])[] = []
  const nearbyCells = (self: Body, reach: number) => {
    const { x, y } = self.position
    // Учитываем смещение от начальных мест. Крупные корпуса всегда идут после обычных.
    const far = Math.min(self.radius + LARGE + reach + DRIFT, self.radius + extent + reach + CELL_EPSILON)
    const { grid, large } = self.air ? sky : ground
    let count = grid.cells(x - far, y - far, x + far, y + far, cells)
    if (large.length) cells[count++] = large
    return count
  }

  const neighbours: Body[] = []
  const gather = (self: Body, reach: number) => {
    const count = nearbyCells(self, reach)
    gatherInto(self, reach, neighbours, count, cells)
  }

  /**
   * Куда юниту ехать, чтобы не столкнуться: направление к точке (dirX, dirY) со скоростью speed, отведённое от соседей,
   * с которыми он сблизится за HORIZON. Сближение считается по скорости соседа: идущий впереди в ту же сторону не
   * мешает, встречного объезжают заранее. Лоб в лоб оба берут вправо — и расходятся, а не зеркалят друг друга.
   */
  const steer = (self: Body, dirX: number, dirY: number, speed: number) => {
    // До выбора курса никто не сдвинется. Тот же вектор до соседа нужен и для отбора, и для объезда.
    const count = nearbyCells(self, SENSE)
    const { x, y } = self.position
    let awayX = 0
    let awayY = 0
    const ownX = dirX * speed
    const ownY = dirY * speed
    for (let i = 0; i < count; i++) {
      const cell = cells[i]
      for (let j = 0; j < cell.length; j++) {
        const other = cell[j]
        if (other === self) continue
        const offsetX = other.position.x - x
        const offsetY = other.position.y - y
        if (!inReach(self, other, offsetX, offsetY, SENSE)) continue
        // Скорость юнита относительно соседа: как сосед видит его приближение.
        const relativeX = ownX - other.vx
        const relativeY = ownY - other.vy
        const approach = offsetX * relativeX + offsetY * relativeY
        // Уже расходятся. Если корпуса пересеклись, их разведёт расталкивание.
        if (approach <= 0) continue
        const closing = relativeX * relativeX + relativeY * relativeY
        if (closing <= 1e-6) continue
        // Когда они будут ближе всего — и насколько.
        const when = approach / closing
        if (when <= 0 || when > HORIZON) continue
        const missX = offsetX - relativeX * when
        const missY = offsetY - relativeY * when
        const reach = self.radius + other.radius + GAP
        if (Math.abs(missX) >= reach || Math.abs(missY) >= reach) continue
        const miss = Math.hypot(missX, missY)
        if (miss >= reach) continue
        // Уходит от того места, где был бы сосед; прямо на него — вправо от сближения.
        const length = Math.sqrt(closing)
        const sideX = miss > 1e-3 ? -missX / miss : -relativeY / length
        const sideY = miss > 1e-3 ? -missY / miss : relativeX / length
        const urgency = (1 - when / HORIZON) * ((reach - miss) / reach)
        awayX += sideX * urgency
        awayY += sideY * urgency
      }
    }
    return Math.atan2(dirY + awayY * AVOIDANCE, dirX + awayX * AVOIDANCE)
  }

  /** Можно ли телу встать в точку: местность пускает, или оно уже внутри здания и выходит из него. */
  const open = (body: Body, x: number, y: number, inside: boolean) => {
    if (inside) return true
    const tx = Math.floor(x)
    const ty = Math.floor(y)
    // Здания, ворота и местность до конца прохода не меняются.
    if (tx === body.openX && ty === body.openY) return true
    if (!canStand(sim, body.air, tx, ty, body.foot)) return false
    body.openX = tx
    body.openY = ty
    return true
  }

  // При подъезде к месту работы стоящий союзник может уступить вдоль стены до касания корпусов.
  // Сначала пробуем ось с большей проекцией. Сдвиг ограничен двойной глубиной пересечения.
  const alongWall = (body: Body, other: Body, nx: number, ny: number, overlap: number) => {
    const { x, y } = other.position
    const span = (body.radius + other.radius) ** 2
    let horizontal = Math.abs(nx) >= Math.abs(ny)
    for (let i = 0; i < 2; i++, horizontal = !horizontal) {
      const normal = horizontal ? nx : ny
      if (!normal) break
      const across = horizontal ? y - body.position.y : x - body.position.x
      const offset = Math.sign(normal) * Math.sqrt(span - across ** 2)
      if (Math.abs(offset - (horizontal ? x - body.position.x : y - body.position.y)) > 2 * overlap) continue
      const nextX = horizontal ? body.position.x + offset : x
      const nextY = horizontal ? y : body.position.y + offset
      if (open(other, nextX, nextY, false)) return { x: nextX, y: nextY }
    }
  }

  // Ход. Пути меняются после всех проходов: во время них состав мира трогать нельзя.
  /** Увидевшие дорогу на ходу: перестраивают путь с ней. */
  const roadward: { entity: Entity; x: number; y: number; near: number }[] = []
  const stopped: Entity[] = []
  const pushed: Body[] = []
  world.batch([Position, Unit, Path], (entity, position, unit, path) => {
    const body = movingBody(entity)
    if (body.rooted && world.has(entity, Landing)) return
    const { points } = path
    const spec = UNITS[unit.type]
    const { turn, radius } = spec
    // Аварийный привод допускает лишь медленное возвращение к станции.
    const speed = spec.flight && world.get(entity, Flight)?.seconds === 0 ? spec.speed * 0.3 : spec.speed
    // Рабочее задание заново выбирает место, если прежнюю точку перекрыло здание или изменился рельеф.
    if (path.interaction && !canStand(sim, body.air, Math.floor(points[0]), Math.floor(points[1]), body.foot)) {
      stopped.push(entity)
      return
    }
    // Путь проложен без дороги, а она показалась в обзоре — юнит прикинет путь заново. Смотрит не каждый тик.
    if (!path.roads && onTurn(time, entity, ROAD_LOOK_TICKS) && fastestOf(unit.type) > 1 && roadInSight(sim, entity)) {
      if (path.interaction) stopped.push(entity)
      else roadward.push({ entity, x: path.goalX, y: path.goalY, near: path.near })
    }
    // Юнит, под которым выросло здание, выходит из него: внутри здания тайлы ему не преграда.
    const inside = !open(body, position.x, position.y, false)
    pushed.push(body)
    body.queued = true
    if (body.rooted) return
    const dx = points[0] - position.x
    const dy = points[1] - position.y
    const distance = Math.hypot(dx, dy)
    const last = points.length === 2
    // К последней точке юнит подъезжает прямо: объезжая соседей у самой цели, он вертелся бы вокруг неё.
    const avoid = distance > 0 && !(last && distance < radius + SETTLE)
    const heading = avoid ? steer(body, dx / distance, dy / distance, speed) : distance ? Math.atan2(dy, dx) : unit.facing

    unit.facing = turnToward(unit.facing, heading, turn * time.step)
    // Чем сильнее юнит смотрит в сторону, тем медленнее едет; развернувшись больше чем на четверть оборота, крутится на месте.
    const askew = Math.abs(wrap(heading - unit.facing))
    // Песок и болото замедляют наземных: см. terrainSpeed.
    const move = speed * terrainSpeed(sim, unit.type, Math.floor(position.x), Math.floor(position.y)) * time.step * Math.max(0, Math.cos(askew))
    if (!move) return
    // Точка внутри круга, который юнит описывает на полном ходу: в неё не попасть, сколько ни кружи.
    // Тогда он доворачивает на месте. Запас — на то, что поворот идёт шагами. Объезжающий соседа едет не к точке,
    // а мимо него: стой он доворачивать к точке, от которой его отводят, — не тронулся бы никогда.
    // Дальше полного диаметра разворота точка заведомо достижима на ходу.
    const diameter = (2 * speed) / turn
    if (distance < diameter * ORBIT_MARGIN || move >= distance) {
      const wanted = avoid ? Math.atan2(dy, dx) : heading
      if (distance < diameter * ORBIT_MARGIN && Math.abs(wrap(heading - wanted)) <= AIMED) {
        const off = Math.abs(wrap(wanted - unit.facing))
        if (distance < diameter * Math.sin(Math.min(off, Math.PI / 2)) * ORBIT_MARGIN) return
      }
      // Глядя точно на точку пути, юнит приходит в неё ровно, без перелёта.
      if (move >= distance && unit.facing === wanted) {
        if (open(body, points[0], points[1], inside)) {
          shift(body, points[0], points[1])
        } else body.blocked = true
        return
      }
    }
    const stepX = Math.cos(unit.facing) * move
    const stepY = Math.sin(unit.facing) * move
    if (open(body, position.x + stepX, position.y + stepY, inside)) {
      shift(body, position.x + stepX, position.y + stepY)
      return
    }
    // Впереди непроходимое — скользит вдоль него: по той оси, по которой можно и которая ближе к точке.
    const alongX = open(body, position.x + stepX, position.y, inside) ? stepX * dx : -Infinity
    const alongY = open(body, position.x, position.y + stepY, inside) ? stepY * dy : -Infinity
    if (alongX > 0 && alongX >= alongY) shift(body, position.x + stepX, position.y)
    else if (alongY > 0) shift(body, position.x, position.y + stepY)
    body.blocked = true
  })

  // В начале очереди только юниты с путём, в порядке его обхода. Только у них проверяем прибытие.
  const movers = pushed.length
  measured?.('steer')

  // Расталкивание: зашедших друг в друга разводят. Начинают те, кто ехал, — стоящие, которых сдвинули, продолжают
  // цепочку. Стоящих вдали никто не трогает: армия без дела ничего не стоит.
  /** Сдвигается ли тело, когда в него въехал by: своё — да, стоящее чужое — нет, как и разворачивающееся. */
  const yields = (body: Body, by: Body) => !body.rooted && (!!body.path || body.owner === by.owner || allied(sim, body.owner, by.owner))
  let overlaps = 0
  for (let pass = 0, moved = true; pass < SEPARATIONS && moved; pass++) {
    moved = false
    // Сдвинутые в этом проходе вступят только со следующего.
    const end = pushed.length
    const before = overlaps
    for (let i = 0; i < end; i++) {
      const body = pushed[i]
      gather(body, 0)
      for (const other of neighbours) {
        let normalX = other.position.x - body.position.x
        let normalY = other.position.y - body.position.y
        const distance = Math.hypot(normalX, normalY)
        const overlap = body.radius + other.radius - distance
        if (overlap <= 0) continue
        overlaps++
        if (distance > 1e-6) {
          normalX /= distance
          normalY /= distance
        } else {
          // Стоят точка в точку: расходятся в сторону, заданную номерами, — одинаково при каждом прогоне.
          const angle = (body.entity * 7 + other.entity * 13) % 360
          normalX = Math.cos(angle)
          normalY = Math.sin(angle)
        }
        // Доли сдвига: едущий стоящего своего сдвигает целиком, в остальных случаях — по массе.
        const bodyFree = yields(body, other)
        const otherFree = yields(other, body)
        let bodyShare = !bodyFree ? 0 : !otherFree ? 1 : other.mass / (body.mass + other.mass)
        if (bodyFree && otherFree && !!body.path !== !!other.path) bodyShare = body.path ? 0 : 1
        let otherShare = otherFree ? 1 - bodyShare : 0
        let otherX = other.position.x + normalX * overlap * otherShare
        let otherY = other.position.y + normalY * overlap * otherShare
        // Не пускает местность — сдвигается другой.
        if (otherShare && !open(other, otherX, otherY, false)) {
          const slide = body.path?.interaction && !other.path ? alongWall(body, other, normalX, normalY, overlap) : undefined
          if (slide) {
            otherX = slide.x
            otherY = slide.y
          } else {
            otherShare = 0
            bodyShare = bodyFree ? 1 : 0
          }
        }
        const bodyX = body.position.x - normalX * overlap * bodyShare
        const bodyY = body.position.y - normalY * overlap * bodyShare
        if (bodyShare && open(body, bodyX, bodyY, false)) {
          shift(body, bodyX, bodyY)
          moved = true
        } else if (bodyShare && !otherShare && body.path?.interaction) {
          // Чужой или неподвижный сосед не уступит. Отводим вдоль стены саму машину.
          const back = alongWall(other, body, -normalX, -normalY, overlap)
          if (back) {
            shift(body, back.x, back.y)
            moved = true
          }
        }
        if (otherShare) {
          moved = true
          shift(other, otherX, otherY)
          if (!other.queued) {
            pushed.push(other)
            other.queued = true
          }
        }
      }
    }
    measured?.('contacts', undefined, { bodies: end, overlaps: overlaps - before })
  }

  const lost: { entity: Entity; x: number; y: number; tries: number; near: number }[] = []
  /**
   * Дошедшие до конца пути, не дойдя до цели: ищут путь дальше. blocked — тайл последней точки, в которую не встать:
   * её занял сосед.
   */
  const further: { entity: Entity; x: number; y: number; tries: number; near: number; blocked?: [number, number] }[] = []
  /** Юнит не может идти дальше: прокладывает путь заново или, если уже пробовал, встаёт. */
  const giveUp = (entity: Entity, path: UnitPath) => {
    if (path.interaction) {
      stopped.push(entity)
      return
    }
    const position = world.get(entity, Position)!
    const close = Math.hypot(position.x - path.goalX - 0.5, position.y - path.goalY - 0.5) <= path.near + GIVE_UP_REACH
    // Столкновение с преградой на прямом пути обрабатывается раньше. Здесь юнит ждёт, пока толпа
    // разъедется. После MAX_TRIES попыток он тоже ищет обход, даже если его сдерживают только соседи.
    if (path.direct) {
      path.wait = 0
      if (++path.tries >= MAX_TRIES) path.stuck = true
    } else if (path.tries >= MAX_TRIES && close) stopped.push(entity)
    // Сверх нормы — юнит просто ждёт дальше и попробует в следующий тик.
    else if (lost.length < LOST_SEARCHES) lost.push({ entity, x: path.goalX, y: path.goalY, tries: Math.min(path.tries + 1, MAX_TRIES), near: path.near })
  }
  /** Кто стоит в точке (x, y), не давая юниту в неё встать: тот, чей край ближе края юнита. */
  const occupant = (self: Body, x: number, y: number) => {
    gather(self, SENSE)
    for (const other of neighbours) {
      const dx = other.position.x - x
      const dy = other.position.y - y
      const range = self.radius + other.radius
      if (Math.abs(dx) < range && Math.abs(dy) < range && Math.hypot(dx, dy) < range) return other
    }
  }

  for (let i = 0; i < movers; i++) {
    const body = pushed[i]
    const { entity, position, radius, air } = body
    const path = body.path!
    const { points } = path
    // Угол при повороте можно задеть и на хорошем пути. Снимаем рабочий путь, только если закрылась сама прямая.
    if (path.interaction && body.blocked && !isClear((x, y) => canStand(sim, air, x, y, body.foot), position.x, position.y, points[0], points[1])) {
      stopped.push(entity)
      continue
    }
    const left = Math.hypot(points[0] - position.x, points[1] - position.y)
    const last = points.length === 2
    const blocker = left < radius + LARGE + SETTLE ? occupant(body, points[0], points[1]) : undefined
    // Промежуточную точку занял сосед, а юнит уже рядом: точка пропускается — он едет к следующей. Иначе крутился бы
    // у занятой точки, которую не засчитать. Пропускается, только если следующая видна отсюда по прямой: путь спрямлён
    // от точки к точке, и напрямик мимо пропущенной может оказаться скала.
    if (blocker && !last && left < radius + blocker.radius + SETTLE) {
      if (air || isClear((x, y) => canStand(sim, air, x, y, body.foot), position.x, position.y, points[2], points[3])) {
        points.splice(0, 2)
        path.best = -1
        path.wait = 0
        continue
      }
    }
    // Последнюю точку занял тот, кого не сдвинуть, — чужой или разворачивающийся, — или свой, что едет туда же: ближе
    // не подъехать, юнит встаёт, где стоит. Иначе толкался бы за неё без конца. Стоящего своего он сдвинет плечом.
    const settled = blocker && last && left < radius + blocker.radius + SETTLE && (!yields(blocker, body) || (blocker.path && blocker.entity < entity))
    if (left === 0 || settled || (!last && left < REACHED)) {
      points.splice(0, 2)
      path.tries = 0
      path.best = -1
      path.wait = 0
      if (points.length) continue
      // Путь к далёкой цели кончается раньше неё: тогда это не приезд, и юнит ищет путь дальше отсюда.
      const reached = path.near
        ? (position.x - path.goalX - 0.5) ** 2 + (position.y - path.goalY - 0.5) ** 2 <= (path.near + 1) ** 2
        : (Math.floor(position.x) === path.goalX && Math.floor(position.y) === path.goalY) || (!!settled && Math.hypot(position.x - path.goalX - 0.5, position.y - path.goalY - 0.5) < radius + SETTLE + 1)
      if (reached || air || path.interaction) stopped.push(entity)
      else {
        // Вернуть точку: пока путь ищется (а норма тика могла кончиться), юнит едет к ней же.
        points.push(position.x, position.y)
        further.push({ entity, x: path.goalX, y: path.goalY, tries: 0, near: path.near, blocked: settled ? [Math.floor(blocker!.position.x), Math.floor(blocker!.position.y)] : undefined })
      }
      continue
    }
    // Ехал напрямую и упёрся в местность или здание: путь нужен сразу, продвижение вдоль стены не в счёт.
    if (path.direct && body.blocked) {
      if (++path.wait >= SLIDE_TICKS) {
        path.stuck = true
        path.wait = 0
        path.best = -1
      }
      continue
    }
    // Продвижение: подобрался к точке ближе прежнего — ждать нечего. Иначе считает тики, а не дождавшись — ищет путь.
    if (path.best < 0 || left < path.best - PROGRESS) {
      path.best = left
      path.wait = 0
    } else if (++path.wait >= (body.blocked && path.tries < MAX_TRIES && !path.interaction ? CORNER_TICKS : WAIT_TICKS)) {
      giveUp(entity, path)
      path.wait = 0
      path.best = -1
    }
  }

  for (const entity of stopped) world.remove(entity, Path)
  measured?.('arrivals')
  let replans = 0
  const searchedBefore = searchedTiles()
  // Новые поиски начинаются, пока не вышла норма; а все вместе они не осмотрят больше одного обычного поиска сверх неё:
  // первый в тике получает полный поиск, а долгий повторный (см. orderMove) норму не перешагнёт.
  withUnitSpace(sim, () => withSearchQuota(LOST_TILES + SEARCH_LIMIT, () => {
    for (const { entity, x, y, near, blocked } of further) {
      // Поиски сверх нормы тика отложены: юнит постоит у последней точки и поищет в следующий тик.
      if (searchedTiles() - searchedBefore >= LOST_TILES) continue
      const position = world.get(entity, Position)!
      const fromX = Math.floor(position.x)
      const fromY = Math.floor(position.y)
      replans++
      orderMove(sim, entity, x, y, undefined, 0, near)
      // Ближе к цели не подойти — встаёт: иначе искал бы на месте каждый тик. Так и когда новый путь кончается там же,
      // где стоит сосед, не дававший встать в прежний конец: юнит упирался бы в него и искал бы путь каждый тик.
      const next = world.get(entity, Path)
      const end = next?.points.length ? [Math.floor(next.points.at(-2)!), Math.floor(next.points.at(-1)!)] : undefined
      if (end && ((end[0] === fromX && end[1] === fromY) || (end[0] === blocked?.[0] && end[1] === blocked[1]))) world.remove(entity, Path)
    }
    for (const { entity, x, y, near } of roadward) {
      if (searchedTiles() - searchedBefore >= LOST_TILES) break
      if (!world.has(entity, Path)) continue
      // Новый путь помнит, что дорогу уже учёл, и второй раз её не ищет.
      replans++
      orderMove(sim, entity, x, y, undefined, 0, near)
    }
    for (const { entity, x, y, tries, near } of lost) {
      // Не уложившиеся в норму ждут дальше: их путь цел, и после следующего ожидания они попробуют снова.
      if (searchedTiles() - searchedBefore >= LOST_TILES) break
      const before = world.get(entity, Path)?.points
      replans++
      orderMove(sim, entity, x, y, undefined, tries, near)
      // Нового пути нет — не из-за нормы, а потому, что юнита обступили со всех сторон. Обступили те, кто уже стоит
      // без приказа, — значит, он упёрся в доехавших и сам доехал: встаёт, исчерпав попытки. С приказом он не отвечал
      // бы на огонь. Обступили такие же застрявшие — затор разойдётся: юнит ждёт до следующей попытки.
      const path = world.get(entity, Path)
      if (!path || path.points !== before || searchCut()) continue
      const body = movingBody(entity)
      gather(body, GAP)
      if (tries >= MAX_TRIES && neighbours.length > 0 && neighbours.every((other) => !other.path)) world.remove(entity, Path)
    }
  }))
  measured?.('routes', { movers, overlaps, replans })
}

/** Сколько тайлов за тик осматривают поиски пути упёршихся юнитов, ехавших напрямую. */
const PLAN_TILES = 20000

/**
 * Раз в тик, до движения: прокладывает пути юнитам, которые ехали к цели напрямую и упёрлись (Path.stuck), пока
 * не кончится норма тика. Первый в очереди получает путь всегда. Кто не дождался, ждёт следующего тика.
 */
export function planPaths(sim: Sim) {
  const { world } = sim
  const waiting: Entity[] = []
  world.batch([Path], (entity, path) => {
    if (path.direct && path.stuck) waiting.push(entity)
  })
  const searchedBefore = searchedTiles()
  withSearchQuota(PLAN_TILES, () => {
    for (const entity of waiting) {
      const path = world.get(entity, Path)
      if (!path?.stuck) continue
      orderMove(sim, entity, path.goalX, path.goalY, undefined, 0, path.near)
      if (searchedTiles() - searchedBefore >= PLAN_TILES) break
    }
  })
}
