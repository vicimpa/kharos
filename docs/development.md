# Разработка Kharos

Откройте [карту архитектуры](architecture/README.md), чтобы проследить приказ от ввода до экрана. Если меняете формат данных, начните с [таблицы владельцев](architecture/ownership.md) и [решений проекта](architecture/decisions.md).

## С чего начать

| Задача | Вход | Зависимости внутри проекта |
| --- | --- | --- |
| Запустить страницу | [apps/web/main.ts](../apps/web/main.ts) | engine, sim, session, i18n |
| Поднять выделенный сервер | [apps/server/main.ts](../apps/server/main.ts) | engine, sim, session, i18n |
| Изменить обмен в партии | [Хост](../packages/session/src/host/index.ts), [реплика](../packages/session/src/replica/index.ts) | engine, sim, i18n |
| Добавить приказ игрока | [Тип](../packages/sim/src/orders/command.ts), [поля сообщения](../packages/session/src/host/command.ts), [исполнение](../packages/sim/src/orders/apply.ts) | sim, session |
| Изменить ход игры | [Системы тика](../packages/sim/src/tick.ts), [каталоги](../packages/sim/src/data/README.md) | engine |
| Изменить ECS или местность | [Мир](../packages/engine/src/ecs/world.ts), [местность](../packages/engine/src/terrain/index.ts) | Нет |
| Перевести текст | [Строки](../packages/i18n/locales/ru.json), [форматирование](../packages/i18n/src/catalog.ts) | Нет |

Страница читает реплику. Локальная партия передаёт приказы через воркер, сетевая через WebSocket. Обе используют один хост. Новые правила и запросы доступности операции размещайте в симуляции. HUD и хост должны одинаково считать, например, сколько товара можно продать. Для новой команды проверьте форму, право на объект, результат тика, повторный вход и [видимость полей](architecture/replication.md).

Язык браузера меняется в [web/language.ts](../apps/web/language.ts). Выделенный сервер [загружает свой язык](../apps/server/main.ts) из настроек. Сессия передаёт ключи и параметры сообщений, а клиент подставляет перевод. Словари находятся в [i18n/locales](../packages/i18n/locales). Движок и симуляция от них независимы.

## Импорты симуляции

Корневой [вход](../packages/sim/src/index.ts) создаёт мир и описывает его типы. Для игровой механики используйте имя каталога. Внутри пакета импортируйте исходный модуль по относительному пути. Между пакетами доступны только [объявленные входы](../packages/sim/package.json).

```ts
import { createSim, type GameView } from '@kharos/sim'
import { Position, Unit } from '@kharos/sim/components'
import { canBuild } from '@kharos/sim/base'
import type { PlayerCommand } from '@kharos/sim/orders'
```

| Задача | Путь после `@kharos/sim/` |
| --- | --- |
| Здания, стройка и улучшения | `base` |
| Экономика, технологии, производство и торговля | `economy` |
| Грузовики, трубы и резервы | `logistics` |
| Движение, бой и игроки | `units`, `combat`, `players` |
| Изменение карты, разведка и память | `terrain`, `vision` |
| Редактирование и подготовленные сцены | `editor`, `scenarios` |
| Настройки и исходные каталоги | `rules`, `settings`, `data/*` |

## Проверки

Выполняйте команды из корня после `bun install --frozen-lockfile`.

| Команда | Что проверяет |
| --- | --- |
| `bun test` | Игровые правила, контракты пакетов, инструменты и локальные ссылки |
| `bun test --randomize --seed 177` | Зависимость тестов от порядка запуска |
| `bun run check` | Объявленные зависимости, циклы, входы воркеров и типы |
| `bun run build` | Те же проверки и сборку в `apps/web/dist` |
| `bun run test:browser` | Собранную игру вводом в Chromium, включая мобильную раскладку, сохранения и редактор |
| `bun run test:game` | Два повтора с загрузками KHRS, четыре сетевых клиента и короткий матч до победы |
| `bun run test:integration` | Жизненный цикл сервера, воркеры и повторный вход, две вкладки с IndexedDB, импорт KHRS 22, восстановление WebGL и события мини-карты |
| `bun tools/smoke/mobileStartup.mjs` | Запуск с сенсорным вводом, возврат к партии, сбои загрузки, звука, WebGL и хоста. Один сценарий ждёт тайм-аут в 60 секунд |
| `bun tools/smoke/mobileStartup.mjs --recover --cached-peer --require-cache` | Возврат из кэша истории в полном headless Chromium, восстановление WebGL и синхронизацию с активной вкладкой |

Браузерные проверки используют Node.js, Playwright и headless Chromium с WebGL2. Для первой установки выполните `bunx playwright-core install chromium` или укажите путь к исполняемому файлу в `CHROME`. Не пересобирайте каталог во время прогона. Для другой сборки укажите `KHAROS_WEB_ROOT` с собственным `dist`. Снимки экрана пишутся в `.cache/smoke/gameplay`.

Каталоги в [tests](../tests) соответствуют частям игры. Для грузовиков запустите `bun test ./tests/sim/logistics`, для клавиш и касаний — `bun test ./tests/web/input`, для репликации — `bun test ./tests/session`. Тесты инструментов лежат рядом с ними в [tools](../tools).

В тесте механики задайте карту, отправьте приказ, продвиньте время и проверьте наблюдаемый эффект. [Заготовки](../tests/fixtures) создают мир, базу, соединение хоста с репликой и окружение браузера. [Повторяемые партии](playtests/README.md) проверяют цепочки целиком.

## Измерения

- `bun run bench 400` измеряет пять минут экономики и минуту боя двух армий по 400 юнитов. Сравнивайте несколько отдельных запусков на одной машине при одинаковой нагрузке. В JSON указаны параметры мира и миллисекунды на тик.
- `bun run bench 400 --verify` повторяет те же сценарии и печатает SHA-256 снимка ECS и байтов карты через каждые 100 тиков. Сравните JSON двух версий через `diff`. Сохранение собирает недостающие чанки, поэтому время тика измеряйте отдельным запуском.
- [Нагрузочные сценарии](../tools/load) запускаются командами `bun run stress 500` для двух армий, `bun run stress:net 500 4` для боя с четырьмя клиентами и `bun run stress:melee 4 200 60` для минутного боя четырёх армий по 200 юнитов.
- `bun tools/playtest/scale.ts 100 360 --fixed-work` измеряет хост и рассылку для ста игроков. Флаг `--ws` добавляет транспорт.
- `bun run balance economy`, `bun run balance research` и `bun run balance movement` дают отчёты по механикам. [Остальные режимы](../tools/balance.ts) используют тот же стенд.
- [Стенд ECS](research/README.md) измеряет отдельные вычисления. Стоимость игрового тика проверяется в самой партии.

Записывайте условия опыта, результат и ограничения в [журнал проверок](../.audit/refactoring/VERIFICATION.md).
