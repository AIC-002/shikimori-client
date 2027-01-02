# AGENTS.md

Правила работы агентов и людей в репозитории `shikimori-client` — GraphQL-клиент для
Shikimori на Node.js: только чтение, ноль runtime-зависимостей, ESM. Источник истины —
[SPEC.md](./SPEC.md); отклонения и уточнения — [DECISIONS.md](./DECISIONS.md).

## Команды

| Команда                | Что делает                                                                                                                                                                                                |
| ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm install`         | Установка зависимостей; lockfile обязателен                                                                                                                                                               |
| `pnpm lint`            | ESLint по всему репозиторию (flat config)                                                                                                                                                                 |
| `pnpm format`          | Prettier: перезаписать файлы                                                                                                                                                                              |
| `pnpm format:check`    | Prettier: только проверка, без записи                                                                                                                                                                     |
| `pnpm typecheck`       | `tsc` без emit, два проекта: базовый (`src/**`, `test/**`, `scripts/**`, `eslint.config.js`) и `test/types/tsconfig.json` (типовые тесты `test/types/*.types.ts`)                                         |
| `pnpm test`            | Тесты через встроенный раннер: `node --test "test/**/*.test.ts"` — выполняются только `*.test.ts`                                                                                                         |
| `pnpm test:coverage`   | Тесты с покрытием (`test/**/*.test.ts`); lcov в `coverage/`, пороги проверяет `scripts/check-coverage.mjs`                                                                                                |
| `pnpm build`           | Сборка `tsc` → `dist/` (ESM `.js` + `.d.ts` + карты) и переписывание импортов в `.d.ts` на `.js`                                                                                                          |
| `pnpm codegen`         | Кодогенерация `src/generated/**` из снимка схемы и документов; пишет только изменившиеся файлы, лишнее внутри каталога удаляет                                                                            |
| `pnpm codegen:check`   | Повторная генерация в память и побайтовое сравнение с `src/generated/**` (коды 0/1/2; списки `missing:`/`stale:`/`modified:`)                                                                             |
| `pnpm schema:fetch`    | Обновление снимка SDL живым GET; требует `SHIKIMORI_LIVE=1` и `SHIKIMORI_USER_AGENT` — только вручную                                                                                                     |
| `pnpm schema:check`    | Снимок против живого SDL (тот же env) или офлайн: `node scripts/check-schema.mjs --file <путь>`                                                                                                           |
| `pnpm knip`            | Мёртвый код, неиспользуемые экспорты и зависимости                                                                                                                                                        |
| `pnpm pack:check`      | `publint` + `attw` (профиль node16; `--ignore-rules=cjs-resolves-to-esm`, `--exclude-entrypoints ./shikimori.schema.graphql`) + `pnpm knip`                                                               |
| `pnpm pack:smoke`      | Сборка и `pnpm pack`, тарболл ставится во временные ESM- и CJS-проекты и запускается                                                                                                                      |
| `pnpm changeset`       | Черновик релиза: файл changeset (SemVer-бамп + запись для `CHANGELOG.md`), коммитится вместе с кодом                                                                                                      |
| `pnpm release:version` | Changesets: потребить changeset-файлы — поднять версию, написать `CHANGELOG.md`; результат закоммитить (имя `version` занято встроенной командой pnpm)                                                    |
| `pnpm release:status`  | Changesets: что ждёт релиза (кандидаты на бамп); код 1 — информативный: с `main` есть изменения без changeset (в PR версии это сам bump)                                                                  |
| `pnpm release:check`   | Стражи релиза и заметки: версия `package.json` равна верхнему разделу `CHANGELOG.md` (строгий semver, тело непустое); с `--repo` — тег `v<версия>` ещё не существует. Без `--out` печатает заметки релиза |
| `pnpm check`           | `lint` + `format:check` + `typecheck` + `test` + `build` + `codegen:check` + `knip` + `pack:check`                                                                                                        |
| `pnpm verify`          | `check` (включая `codegen:check`) + `pack:smoke` — полный гейт перед отчётом                                                                                                                              |

## Правила кода (`src/**`)

- ESM-only (`"type": "module"`); dual-сборка ESM+CJS запрещена.
- Относительные импорты в `src/**` и `test/**` — с расширением `.ts`. При сборке
  `rewriteRelativeImportExtensions` переписывает их в `.js` в emitted JS, а
  `scripts/rewrite-dts-imports.mjs` (запускается в `pnpm build` и pack-smoke) приводит
  относительные импорты в `dist/**/*.d.ts` к `.js` (см. D-0006, D-0017).
- Встроенные модули — только с префиксом `node:`.
- Только стираемый синтаксис TypeScript: без `enum`, `namespace`, parameter properties,
  `import x = require()`, декораторов. Вместо `enum` — объект `as const` + union типов.
- Типы импортируются и экспортируются через `import type` / `export type`.
- У экспортируемых функций и методов — явный тип возвращаемого значения
  (`isolatedDeclarations` проверяется при сборке).
- Без top-level `await` (иначе ломается `require(esm)`) и без `import.meta` в runtime-коде.
- Без `process.env` в `src`: окружение читают только потребитель и скрипты.
- Только Stable API Node.js; экспериментальные API и `--experimental-*` запрещены.
  Единственное исключение — `--experimental-test-coverage` внутри `test:coverage`.
- `dependencies` пусто: ноль runtime-зависимостей. Встроенные средства вместо пакетов:
  `fetch`, `AbortSignal`, `structuredClone`, `node:crypto`, `node:timers/promises`.
- Запись на диск — только в `src/snapshots/**`: `node:fs` импортирует единственный модуль
  `src/snapshots/fs.ts`; ядро клиента остаётся без побочных эффектов (D-0041).
- Только именованные экспорты; `export default` запрещён.
- Без `any` (правило активирует `recommendedTypeChecked`).
- Встроенные документы `src/operations/*.graphql` — только query с ограничениями §5.11:
  `limit` задаётся в документе (серверный дефолт — 2), глубина ≤ 5, без `@deprecated`-полей
  (`relationEn`/`relationRu`) и без одиночного `userRate`; проверяет страж S2
  (`test/unit/documents.test.ts`).
- Скрипты снимка схемы (`schema:fetch`, `schema:check` без `--file`) выходят в сеть только
  при `SHIKIMORI_LIVE=1` и `SHIKIMORI_USER_AGENT` (1–256 символов, печатный ASCII + HTAB);
  env проверяется до любого I/O, ровно один GET, без редиректов, предел 2 МиБ (D-0028/D-0029).

## Тесты

- Раннер — встроенный `node:test`, ассерты — `node:assert/strict`; файлы `*.test.ts`.
- Слои — `test/{unit,contract,types,fixtures,helpers}`. Раннер выполняет только `*.test.ts`
  (glob `test/**/*.test.ts`): вспомогательные файлы — контрактный дубль
  `test/contract/mock-server.ts`, загрузчики `*.mjs`, помощники `test/helpers/wait.ts` —
  тестами не являются. Типовые тесты `test/types/*.types.ts` проверяет `pnpm typecheck`
  (второй проект), раннер их не запускает.
- Никакой внешней сети: контрактные сценарии — против локального `node:http`-дубля
  Шикимори. Живые запросы — только вручную при `SHIKIMORI_LIVE=1`; никогда в PR-CI;
  единственное исключение — еженедельная сверка снимка в `schema-check.yml` (не тест).
- Время — детерминированно, часы не читать; никаких реальных `setTimeout`/`delayMs` в
  тестах. Глобальная подмена часов (`t.mock.timers` + `tick()`) — только в тестах без
  сети: подмена попадает в таймеры глобального агента undici и калечит их (D-0025).
  Существующие тесты `test/contract/client.test.ts` на глобальных мок-часах с обменами
  по loopback (стадия 3, написаны до правила) — документированное исключение (D-0030):
  они детерминированы и зелёные на Node 24 и 26; новые контрактские тесты пишутся только
  через шов, при существенной правке этого файла тесты переносятся на шов.
  В контрактных тестах с реальными обменами по loopback время — через шов `Timers`
  планировщика (`ManualTimers`, второй аргумент конструктора `ShikimoriScheduler` —
  внутренний шов) с ручным `tick()` и удержанием ответа `hold`/`release` дубля
  (`test/contract/mock-server.ts`; его таймер захвачен при загрузке модуля и мок-часами
  не подменяется). Короткий реальный таймаут (например, 30 мс) допустим только как
  верхняя граница длительности теста, когда исход не зависит от гонки. Ожидание фактов
  (событие, запись дубля, очередь планировщика) — помощники `test/helpers/wait.ts`:
  `waitFor`, `waitForEvent`, `settleByTicks`; для ручных часов — `settleByManualTicks`
  и `tickUntil` из `test/helpers/manual-timers.ts`. Собственный spinning-цикл в тесте
  не пишется: потолок вращений общий (`SPIN_LIMIT`), малый потолок — гонка на CI.
- Живые скрипты снимка в тестах — под рекордером `fetch`: `test/helpers/fetch-recorder.mjs`
  подключается `--import` с `file://`-URL (абсолютный путь загрузчик отклоняет) и подменяет
  `globalThis.fetch` до старта скрипта; сеть не используется. Тесты драйвера кодогенерации
  (P5) порождают `scripts/codegen.mjs` во временных копиях репозитория с junction на
  `node_modules`.

## Язык

- Идентификаторы, имена файлов, `Error.message` — английский.
- Документация, комментарии, TSDoc, сообщения коммитов — русский.
- Комментарий в коде — только про ограничение извне (протокол, сервер, бизнес-правило),
  1–2 строки; без пересказа кода и истории правок; без указателей на разделы `SPEC.md`,
  записи `DECISIONS.md` и стадии (`§…`, `D-00xx`, `API-N`) — комментарии `src/**` уходят
  в публикуемый `dist`; проверяет страж `test/unit/code-comments.test.ts`. В тестах
  ссылки на разделы допускаются.

## Запреты

- Не коммитить, не пушить и не публиковать без явной просьбы владельца.
- Публикация в npm запрещена, включая `pnpm publish`. Релиз создаёт только воркфлоу
  `.github/workflows/release.yml` (`workflow_dispatch` с `main`) после одобрения
  environment `release`. Теги `v*`, релизы и их ассеты вручную не создаются, не
  изменяются и не заменяются.
- `SPEC.md` не править (меняет только владелец). Расхождение кода со спецификацией —
  запись в `DECISIONS.md` и сообщение в отчёте.
- `shikimori.io` из тестов и скриптов не трогать: без live-режима — никакой сети;
  live-прогон — только вручную при `SHIKIMORI_LIVE=1` и не более 3 запросов; единственное
  исключение — запланированная еженедельная сверка снимка в `schema-check.yml` (один GET).
- Любой экземпляр `ShikimoriClient`/`ShikimoriOAuth` в тестах, пробах и скриптах — только
  с `baseUrl` дубля на loopback или со стабом `fetch`: без `baseUrl` оба по умолчанию идут
  на живой `shikimori.io` (такой живой запрос уже был).
- `userAgent` в новых тестах, пробах и скриптах, создающих `ShikimoriClient`/`ShikimoriOAuth`,
  и в ручных live-пробах (`SHIKIMORI_USER_AGENT`) — `AnimeMediacenter`; исключение — тесты,
  проверяющие саму валидацию `userAgent`.
- `.env` не читать.
- `src/generated/**` правится только генератором (`pnpm codegen`); свежесть вывода проверяет
  `pnpm codegen:check` (входит в `check` и CI).

## Как проверяться перед отчётом

1. Сначала targeted-тест изменённой области, затем полный `pnpm verify`.
2. После правки документов (`src/operations/*.graphql`) или снимка схемы — `pnpm codegen`,
   обновлённый `src/generated/**` коммитится вместе с изменением; `pnpm codegen:check`
   зелёный.
3. Локальная среда — Node 24. Проверка на Node 26 — переносимым дистрибутивом
   (официальный архив nodejs.org с проверкой SHA-256), если он доступен; иначе в отчёте
   прямо писать «не проверялось на 26». Матрицу Node 24/26 в CI гоняет репозиторий.
