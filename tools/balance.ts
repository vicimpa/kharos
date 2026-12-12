/**
 * Проверяет баланс по каталогам и партиям на карте по умолчанию.
 *
 * Разделы:
 *   table   — боевые числа юнитов: цена, прочность, дальность и урон по классам брони;
 *   duel    — парные бои отрядов равной цены;
 *   delivery — доставка на станцию по трубе, машинами и вместе;
 *   expansion — две базы на одном запасе руды, смена адреса сбора и простой производства;
 *   economy — рудник, производство и разгон настоящими командами;
 *   siege   — штурм узла обороны с ремонтом и без;
 *   raid    — набег на экономику противника;
 *   research — компоненты и лестница исследований: сколько харита на карте, что даёт линия, когда открывается тема;
 *   movement — движение: строй, окружение цели, подъезд строителей и нагрузка; formation, surround, builders, load —
 *              его части по отдельности;
 *   nuke    — ядерный удар и защита: цена, что сносит взрыв, удар по базе и залп против перехватчика;
 *   crossing — армия через карту 512×512 по диагонали на нескольких картах: доезжают ли все. Долгий.
 *
 * Запуск: bun run balance            — таблица и парные бои (как раньше);
 *        bun run balance all        — все разделы;
 *        bun run balance economy    — только один раздел.
 */
import { printDuels, printStats, runCombat } from './balance/combat'
import { runExpansion } from './balance/expansion'
import { runDelivery } from './balance/delivery'
import { runEconomy } from './balance/economy'
import { runSiege } from './balance/siege'
import { runRaids } from './balance/raid'
import { runResearch } from './balance/research'
import { runNuke } from './balance/nuke'
import { printBuilders, printCrossing, printFormation, printLoad, printSurround, runMovement } from './balance/movement'

const modes: Record<string, () => void> = {
  table: printStats,
  duel: printDuels,
  combat: runCombat,
  economy: runEconomy,
  delivery: runDelivery,
  expansion: runExpansion,
  siege: runSiege,
  raid: runRaids,
  research: runResearch,
  nuke: runNuke,
  movement: runMovement,
  formation: printFormation,
  surround: printSurround,
  builders: printBuilders,
  load: printLoad,
  crossing: printCrossing,
  all: () => {
    runCombat()
    runEconomy()
    runDelivery()
    runExpansion()
    runSiege()
    runRaids()
    runResearch()
    runNuke()
    runMovement()
    printCrossing()
  },
}

const mode = process.argv[2] ?? 'combat'
const run = modes[mode]
if (!run) {
  console.error(`Неизвестный раздел «${mode}». Есть: ${Object.keys(modes).join(', ')}`)
  process.exit(1)
}
run()
