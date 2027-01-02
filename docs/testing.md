# Тесты

Как устроены тесты репозитория: слои, правила времени (D-0025), работа с сетью, рекордер
`fetch` и стражи сборки. Написан по коду `test/**`, правилам [AGENTS.md](../AGENTS.md)
и D-0025 из [DECISIONS.md](../DECISIONS.md); поведение сверено с
`test/contract/operations.test.ts`, `test/contract/snapshots.test.ts`,
`test/unit/codegen.test.ts` (P5), `test/unit/schema-scripts.test.ts`,
`scripts/pack-smoke.mjs` (P1/P3), `test/unit/release-check.test.ts`,
`test/unit/release-workflow.test.ts`, `test/unit/snapshots-run.test.ts`,
`test/unit/snapshots-franchise.test.ts`, `test/unit/snapshots-fs.test.ts` и
`test/helpers/fetch-recorder.mjs`.

## Слои

| Слой     | Файлы                     | Что это                                                                                 |
| -------- | ------------------------- | --------------------------------------------------------------------------------------- |
| unit     | `test/unit/*.test.ts`     | Чистые функции и стабы, без сети                                                        |
| contract | `test/contract/*.test.ts` | Сценарии против локального дубля сервера (`node:http`, только loopback)                 |
| types    | `test/types/*.types.ts`   | Типовые тесты: проверяет `pnpm typecheck` (второй tsconfig-проект)                      |
| fixtures | `test/fixtures/`          | Тела ответов обеих реализаций сервера, враждебная схема SDL, золотые фикстуры снапшотов |
| helpers  | `test/helpers/`           | Не тесты: `wait.ts`, `manual-timers.ts`, `snapshots.ts`, `fetch-recorder.mjs`           |

Раннер — встроенный `node --test`, ассерты — `node:assert/strict`; выполняются только
`*.test.ts` (glob `test/**/*.test.ts`), поэтому вспомогательные файлы — контрактный дубль
`test/contract/mock-server.ts`, загрузчики `*.mjs`, помощники — тестами не считаются.

## Сеть и baseUrl

Тесты не ходят во внешнюю сеть: контрактные сценарии — против дубля на `127.0.0.1`
(порт 0). Клиент в тесте всегда получает `baseUrl` дубля либо выполняется против стаба
`Requester` — без `baseUrl` клиент идёт на живой `https://shikimori.io`.

Живые запросы — только вручную при `SHIKIMORI_LIVE=1` и не более 3 запросов; никогда в
PR-CI; единственное исключение во всём CI — еженедельная сверка снимка `schema-check.yml`
(не тест: один неаутентифицированный GET, см. [schema-updates.md](./schema-updates.md)).
В тестах живые скрипты выполняются под рекордером `fetch`, который сеть не использует
(ниже).

## Время (D-0025)

Время детерминировано, часы не читаются; реальных `setTimeout`-ожиданий в тестах нет.

- **Глобальная подмена часов (`t.mock.timers` + `tick()`) — только в тестах без сети**
  (юнит-тесты со стабами `fetch`). Подмена попадает в таймеры глобального агента undici:
  после `restore` часть таймеров теряется, и следующий `fetch` может не завершиться после
  abort. Прогон клиентских таймеров без сети — помощник `settleByTicks` из
  `test/helpers/wait.ts`.
- **В контрактных тестах с реальными обменами по loopback время — через шов `Timers`
  планировщика**: ручные часы (`ManualTimers`) вторым аргументом конструктора
  `ShikimoriScheduler` (внутренний шов) с ручным `tick()` и удержанием ответа дубля
  `hold`/`release`. Таймер самого дубля захвачен при загрузке модуля и мок-часами не
  подменяется.

```ts
// test/contract/operations.test.ts (DOC-8): ручные часы планировщика
const timers = new ManualTimers();
const scheduler = new ShikimoriScheduler({ minIntervalMs: 50 }, timers);
const client = new ShikimoriClient({ userAgent: '…/0', baseUrl: server.baseUrl, scheduler });

// обмены по loopback идут в реальном времени между тиками,
// ожидания — только по tick() (settleByManualTicks в тесте)
```

```ts
// test/contract/client.test.ts (C20), удержание ответа дубля:
let release!: () => void;
const hold = new Promise<void>((resolve) => {
  release = resolve;
});
const server = await startMockServer([{ status: 200, body: '{}', hold }]);
// …истечение таймаута попытки — по часам теста; в finally — release(), close() клиента и дубля
```

Короткий реальный таймаут (например, 30 мс) допустим только как верхняя граница
длительности теста, когда исход не зависит от гонки. Если после него проверяется факт
реального I/O (например, «до дубля дошёл ровно один запрос»), окно берётся с запасом на
нагруженный раннер — C27 в `test/contract/oauth.test.ts` держит 1 с: за 30 мс запрос до
петли на загруженном раннере не успевал, и проверка факта сама становилась гонкой.

Ожидание фактов (событие, запись дубля, очередь планировщика), а не промежутков —
помощники `test/helpers/wait.ts`: `waitFor(predicate)`, `waitForEvent(events, type)`,
`settleByTicks(t, pending)`. Потолок вращений один на все ожидания — `SPIN_LIMIT`
(1 000 000 `setImmediate`): десять тысяч вращений на быстрой машине — это десятки
миллисекунд, меньше, чем запись десятка файлов, а на зелёном пути цикл всё равно выходит
по факту. Свой spinning-цикл с малым потолком в тесте не пишется.

Примечание: правило D-0025 введено по итогам аудита стадии 4. Часть старых контрактных
тестов клиента (`test/contract/client.test.ts`, паузы планировщика и таймауты попыток)
до сих пор совмещает `t.mock.timers` с loopback-обменами и проходит; новые контрактные
тесты пишутся на шве `ManualTimers` (как `test/contract/operations.test.ts`,
`test/contract/oauth.test.ts` и `test/contract/snapshots.test.ts`).

## Дубль сервера

`test/contract/mock-server.ts` — сценарный дубль: список сценариев `MockScenario`
(`status`, `headers`, `body`, `chunks` с `hold` и `delayMs`, `destroySocket`, `gzip`,
`truncateGzip`, `match` — предикат по записанному запросу). Всё записанное доступно в
`server.requests` (`RecordedRequest`: метод, URL, заголовки, тело, разобранная форма
OAuth-эндпоинтов). `hold` — промис: заголовки или кусок тела не отправляются, пока тест
не разрешит его.

## Рекордер fetch

`test/helpers/fetch-recorder.mjs` — не тест: подключается через `--import` **до старта**
скрипта и подменяет `globalThis.fetch`. Каждый вызов записывается строкой JSON (URL,
заголовки) в файл из `FETCH_RECORDER_OUT`; тело ответа берётся из `FETCH_RECORDER_BODY` и
отдаётся с BOM и CRLF — так покрывается нормализация снимка схемы. Настоящая сеть не
используется.

```ts
// тест строит URL сам — тесты выполняют порождённый процесс так:
const recorderImport = pathToFileURL(join(root, 'test', 'helpers', 'fetch-recorder.mjs')).href;
spawnSync(process.execPath, ['--import', recorderImport, 'scripts/check-schema.mjs'], {
  env: { SHIKIMORI_LIVE: '1', SHIKIMORI_USER_AGENT: 'ua/1', FETCH_RECORDER_OUT: records },
});
```

На Windows `--import` принимает только `file://`-URL, не абсолютный путь. Так тесты живых
скриптов снимка (`test/unit/schema-scripts.test.ts`) проверяют: отказ без env до любого
запроса, ровно один GET с заголовком `user-agent`, отказ от не-SDL тела со статусом 200.

## Тесты драйвера кодогенерации (P5)

`test/unit/codegen.test.ts` гоняет `scripts/codegen.mjs` во временных копиях: копируются
входные данные драйвера (`codegen.ts`, `src/public/schema.ts`, `src/operations/`,
`schema/`, `src/generated/`). Пресеты `@graphql-codegen` и все пути драйвера резолвятся от
`process.cwd()`, поэтому процесс драйвера запускается с `cwd` во временной копии, а
`node_modules` репозитория доступен ей через junction (Windows) / симлинк (POSIX).

Проверяется: `--check` ничего не пишет и выходит с кодом 1, называя `modified:` и
`stale:`; режим записи восстанавливает дерево побайтово и вычищает опустевшие подкаталоги;
враждебная фикстура `test/fixtures/hostile-schema.graphql` генерируется без утечки
враждебных токенов в код (AST-проверка синтаксиса), а `@ts-ignore` в описании SDL валит
генерацию с кодом 2 так, что ничего не записано.

## Золотые фикстуры снапшотов

Байтовый формат файлов снапшота (`<id>.shiki` — `1.shiki`, `5114.shiki`), манифеста
(`manifest.json`) и файла франшизы (`franchise-frieren.shiki`) закреплён золотыми
фикстурами `test/fixtures/snapshots/`: `test/unit/snapshots-format.test.ts` сравнивает
вывод библиотеки с фикстурами побайтово и по захардкоженным sha256. Фикстуры
сгенерированы интерпретатором Python — независимой от библиотеки реализацией формата,
поэтому тест ловит расхождение библиотеки с зафиксированным форматом, а не саму себя.
Руками фикстуры не правятся: перегенерация — командами из
`test/fixtures/snapshots/README.md` (запись байтовая: UTF-8, LF, без BOM).

## Снапшоты: швы и наборы

Помощники (`test/helpers/`):

- `manual-timers.ts` — `ManualTimers`, ручные часы шва `Timers`: интервалы и паузы
  планировщика, паузы ретраев `rename` и значение `now()` (время `fetchedAt` прогона)
  живут в одной очереди и двигаются только `tick()`. `sleep()` ставит паузу в ту же
  очередь ручных таймеров — обмены по loopback и запись файлов идут в реальном времени
  между тиками, ожиданий на реальных таймерах нет. `settleByManualTicks(timers, pending)`
  крутит тики по 1 мс, пока промис не завершится, `tickUntil(timers, fact, message)` —
  пока не наступит факт (запрос дошёл до дубля, файл записан); потолок циклов — общий
  `SPIN_LIMIT`: спин быстр, а файловый I/O на загруженной машине — нет.
- `snapshots.ts` — `makeTempDir()` / `removeTempDir()` (временная папка, очистка в
  `finally` теста), `wrapFs()` (обёртка порта `SnapshotFs`: записывает вызовы строками
  `method path` и подмешивает сбои по методу и пути), `fakeRequester()` /
  `respondWithItems()` / `animeCard()` (фейковый `Requester` с ответами по id и записью
  запросов), `snapshotPaths()` (пути папки снапшотов и манифеста внутри временной).

Наборы:

- `test/unit/snapshots-run.test.ts` — оркестратор прогона (`src/snapshots/run.ts`):
  фейковый `Requester`, `ManualTimers` и реальная ФС во временной папке; сбои порта ФС —
  инъекцией через `wrapFs`, без правки реальной ФС;
- `test/unit/snapshots-franchise.test.ts` — оркестратор файла франшизы
  (`src/snapshots/franchise.ts`): фейковый `Requester`, `ManualTimers` и реальная ФС во
  временной папке; пагинация страницами по 50, потолок в 100 непустых страниц, валидация
  слага `[a-z0-9_]{1,64}`, `censored`, идемпотентность, перезапись и отказы
  `manifest_corrupt` / `manifest_unsupported`, пустой ответ (`missing`), отмена и
  закрытие клиента между страницами, лимиты `format_limit`;
- `test/unit/snapshots-fs.test.ts` — порт ФС (`src/snapshots/fs.ts`): атомарная запись,
  ретраи `rename`, коллизии временных имён, ownership временного файла (чужой файл на
  коллизийном пути не удаляется), проверки до чтения — не-обычный файл и потолок размера
  (`format_limit` с кодами первопричин `ERR_SNAPSHOT_NOT_REGULAR_FILE` /
  `ERR_SNAPSHOT_FILE_TOO_LARGE`) — на реальной ФС во временной папке и через шов
  `NodeFileOps`;
- `test/contract/snapshots.test.ts` — сценарии подгруппы (`anime()`, `franchise()`,
  `archive()`) против дубля сервера; одни `ManualTimers` у планировщика клиента и у
  фабрики снапшотов: и запросы, и запись файлов едут по тикам.

Правила:

- новые тесты прогона — только через шов `ManualTimers`; реальная файловая система —
  только во временной папке (`makeTempDir`), в самом репозитории ничего не пишется;
- Windows-only кейсы (цель, открытая с `r+`, держит `rename` до финальной ошибки) — под
  `skip: process.platform !== 'win32'`;
- шов `NodeFileOps` у `createNodeFs(timers, ops)` — низкоуровневые `writeFile` / `open` /
  `openForRead` / `rename` / `remove`: инъекция ошибок ОС (`EPERM` / `EBUSY` / `EACCES` /
  `EEXIST`) кросс-платформенно, без подмены реальной ФС; `openForRead` отдаёт дескриптор
  со `stat` / `readFile` / `close` — тесты проверок до чтения подставляют фальшивые
  атрибуты (тип, размер) и проверяют, что `readFile` не вызывался.

## Архив снапшотов: фикстуры, шов и interop

Формат архива снапшотов (`.tar.gz`) закреплён золотыми фикстурами
`test/fixtures/archive/`: `golden-gnu.tar` собран GNU tar из Git Bash, `golden-bsdtar.tar`
— встроенным bsdtar Windows. Эталон внешний: тест ловит расхождение писателя библиотеки
с утилитами, а не сам с собой. Фикстуры руками не правятся — команды генерации и sha256
в `README.md` фикстур (файлы `.tar` хранятся в git как binary).

Разбор tar и gzip в тестах — парсер `test/helpers/archive-reader.ts`, независимый от
писателя: числовые поля заголовка терминируются NUL или пробелом (GNU — NUL, bsdtar —
пробел), контрольная сумма пересчитывается, паддинг данных обязан быть нулевым, после
двух нулевых блоков байтов быть не должно.

Наборы:

- `test/unit/snapshots-tar.test.ts` — каждое поле ustar-заголовка против таблицы
  формата, паддинг и конец потока, лимиты полей, побайтовое равенство `tarChunks` с
  `golden-gnu.tar` и разбор обоих golden парсером;
- `test/unit/snapshots-gzip.test.ts` — байты рамки gzip и трейлер (CRC-32, ISIZE),
  стабильность выхода на одинаковых входах и при паузах генератора записей, пустой
  список записей;
- `test/unit/snapshots-pack.test.ts` — упаковка папки на реальной ФС во временной:
  порядок записей (включая файлы франшиз после файлов тайтлов по возрастанию слага),
  фильтр чужих файлов и симлинков, пути по умолчанию, атомарная замена, ошибки приёмника
  и чтения, отмена с удалением временного файла;
- `test/unit/snapshots-interop.test.ts` — живая проверка системным `tar`: архив
  упаковщика читается `tar -tzf` и `tar -xOzf`.

Правила:

- interop-тест пробует `tar --version` и пропускается (`skip`), если системного tar
  нет, — гарант формата остаётся за golden-фикстурами; версию tar тест включает в
  диагностику ассертов;
- системный tar вызывается с `cwd` во временной папке и относительным именем архива:
  GNU tar трактует путь с двоеточием диска (`F:\…`) как адрес удалённого хоста;
- тест фильтра симлинков условный: на Windows без режима разработчика создание
  файлового симлинка даёт `EPERM` — проверка выполняется, только если симлинк создался;
- шов `format` у `packSnapshotDir` (внутренний): тесты подменяют `ArchiveFormat` и
  проверяют порядок записей и ошибки упаковки без привязки к байтам TAR_GZ.

## Стражи по dist (P1/P3) в pack:smoke

`scripts/pack-smoke.mjs` перед упаковкой проверяет спецификаторы модулей в `dist/**` через
AST typescript (`scripts/dist-specifiers.mjs`): статические импорты и реэкспорты,
динамические `import('…')` и `import.defer('…')` с литералом (строка или шаблон без
подстановок), `require()` с литералом, `import x = require('…')`, `import('pkg')` в типовой
позиции, triple-slash-директивы `<reference types|path|lib>`; комментарии и строковые
литералы спецификаторов не производят. Страж — сеть от регрессий, а не песочница:
конкатенация строк, `createRequire` и подобные формы не ловятся (в `dist` их нет).

- в `*.js` разрешены относительные и `node:`-спецификаторы плюс ровно один ленивый
  `import('graphql')` в `dist/graphql/document.js` (optional peer — печать `DocumentNode`);
- в `*.d.ts` не разрешён ни один bare-спецификатор; `<reference lib="…">` разрешён (имена
  стандартной библиотеки TypeScript), остальные директивы — по общему правилу;
- нарушение называет файл, строку и спецификатор: `P1: bare specifier 'zod' in …`.

## Стражи релиза

`test/unit/release-check.test.ts` (25 тестов) проверяет `scripts/release-check.mjs` без
сети. `extractReleaseNotes` берёт тело верхнего раздела `CHANGELOG.md` (CRLF, prerelease,
вложенный заголовок меньшего уровня остаётся в теле; расхождение с версией пакета,
отсутствие заголовков версий и пустое тело — ошибки стража). `tagExists` ищет точный
`refs/tags/<тег>` через фальшивый раннер `gh`: refs-префиксы вроде `v0.1.0-rc.1` не
совпадают с `v0.1.0`, тег кодируется для пути API (`encodeURIComponent`), не нулевой код
выхода и невалидный JSON — ошибка. CLI-контракт (коды выхода 0 / 1 / 2, `--out`,
`--github-output`, печать заметок без `--out`) проверяется двумя путями: реальный
`spawnSync` скрипта во временных каталогах и шов `runCli(argv, deps)` с инъекциями
`runGh`, `root`, `print`, `printError` — путь «тег уже существует → код 1» идёт через
шов, потому что на Windows `spawnSync('gh')` без shell не запускает `.cmd`-заглушку из
PATH. Отдельно закрыты: версия с build metadata (`0.1.0+build.1`) отклоняется стражем
(Changesets такие версии не выпускает); экранирование диагностики `sanitizeText` —
перевод строки в невалидной версии не уходит в stderr как workflow-команда `::error::`;
предел экранирования — скрипт передаёт `sanitizeText` 2000 вместо дефолтных 200, длинная
диагностика `gh` (тест подставляет фальшивую ошибку в 400 символов) не обрезается.

`test/unit/release-workflow.test.ts` (13 тестов) — текстовые стражи YAML; регулярки по
тексту, без парсера: prettier нормализует YAML в гейте. Каждый `uses:` во всех трёх
воркфлоу закреплён полным SHA с комментарием версии; `permissions` в `release.yml` —
ровно три write-скоупа (`contents`, `id-token`, `attestations`) и только на верхнем
уровне во всех трёх воркфлоу (ни job-, ни step-уровня); в `ci.yml`/`schema-check.yml`
релизных write-скоупов нет; `release.yml` триггерится только на `workflow_dispatch`, у
`dry_run` — `type: boolean` и `default: true`; условие публикации
`github.event_name == 'workflow_dispatch' && inputs.dry_run == false` обязано стоять в
шагах «Build attestation» и «Tag and release» (блок шага берётся по имени) и нигде
больше — ни один другой шаг не упоминает `dry_run` в `if:`, всего таких условий два и
нет `!inputs.dry_run`; audit-страж: `pnpm audit --audit-level=critical` стоит раньше
`pnpm install --frozen-lockfile`; перепроверка `release-check.mjs` идёт перед
`gh release create`; обязательные фрагменты (environment `release`, `concurrency` без
отмены, `persist-credentials: false`, страж `GITHUB_REF` против `refs/heads/main`,
`--target "$GITHUB_SHA"`, `actions/attest` по закреплённому SHA); нигде нет
`pull_request_target`; в `release.yml` нет
`pnpm publish`/`npm publish`; контексты `runner`, `steps`, `env` и `job` встречаются
только внутри блоков шагов — в `env` уровня job GitHub их не подставляет и отклоняет
файл целиком; каждый шаг, использующий `RELEASE_DIR`, объявляет его в своём `env`.

## Запуск и покрытие

```sh
pnpm test            # node --test, все *.test.ts
pnpm test:coverage   # + lcov в coverage/ и пороги scripts/check-coverage.mjs
```

Пороги покрытия — по `src/**` (строки ≥ 90 %, ветви ≥ 85 %, функции ≥ 90 %); исключение —
`src/generated/**` (правится только генератором). Полный гейт перед отчётом —
`pnpm verify` (`check` + `pack:smoke`), [CONTRIBUTING.md](../CONTRIBUTING.md).
