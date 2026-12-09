import type { Motion } from '../codec'
import type { Wired } from '../wire'

/** Что подключение знает о сущности: какой она ему ушла и когда хост последний раз сверял её с миром. */
interface Known {
  readonly id: number
  owner: number
  /** Уже доставленный этому подключению JSON компонентов, включая видимый ему маршрут. */
  parts: ReadonlyMap<string, string>
  motion?: Motion
  /** Последняя отправленная сводка пассивного здания. */
  stable?: Wired
  /** Тик последней сверки: возраст в очереди считается от него. */
  checked: number
  /** Проход рассылки, в котором сущность последний раз была в обзоре: не нынешний — её больше не видно. */
  seen: number
  /** Клиент о ней слышал: о пропаже такой ему надо сказать. */
  told: boolean
  /** Сколько сверок подряд она не менялась, см. QUIET_CHECKS. */
  quiet: number
  /**
   * Последний тик, когда её место у подключения было верным: притихшую не сверяют, но что она не сдвинулась, видно
   * каждый тик. От него считается срок движения — тронувшаяся с места едет к новому месту за те тики, что ехала.
   */
  still: number
}

const PAGE_SIZE = 64

interface Page {
  readonly index: number
  count: number
  items: (Known | undefined)[]
}

/**
 * История одной вкладки. Для каждой видимой сущности каждый тик нужен поиск по номеру.
 * В таблице остаются только непустые страницы, даже если за партию сменились миллионы номеров.
 * Близкие номера делят страницу, а для пропавших нужен исходный порядок появления у клиента.
 */
export class EntityHistory {
  private readonly pages = new Map<number, Page>()
  private recent?: Page
  private readonly order: Known[] = []

  get size() { return this.order.length }

  get(id: number) {
    const index = Math.floor(id / PAGE_SIZE)
    // В списке видимых объектов часто идут подряд номера одной страницы.
    const page = this.recent?.index === index ? this.recent : (this.recent = this.pages.get(index))
    return page?.items[id - index * PAGE_SIZE]
  }

  /** Первая сверка сущности с момента её появления в обзоре. */
  add(entry: Known) {
    const index = Math.floor(entry.id / PAGE_SIZE)
    let page = this.pages.get(index)
    if (!page) {
      page = { index, count: 0, items: new Array(PAGE_SIZE) }
      this.pages.set(index, page)
    }
    page.items[entry.id - index * PAGE_SIZE] = entry
    page.count++
    this.order.push(entry)
  }

  /** Сжимаем список на месте. Номера записей без доставленных полей остаются на хосте. */
  removeUnseen(pass: number, remove: number[]) {
    let kept = 0
    for (let i = 0; i < this.order.length; i++) {
      const entry = this.order[i]
      if (entry.seen === pass) {
        if (kept !== i) this.order[kept] = entry
        kept++
        continue
      }
      const index = Math.floor(entry.id / PAGE_SIZE)
      const page = this.pages.get(index)!
      page.items[entry.id - index * PAGE_SIZE] = undefined
      if (--page.count === 0) {
        this.pages.delete(index)
        if (this.recent === page) this.recent = undefined
      }
      if (entry.told) remove.push(entry.id)
    }
    this.order.length = kept
  }
}
