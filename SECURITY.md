# Политика безопасности

Границы доверия, приём и обработка отчётов об уязвимостях для `shikimori-client` —
GraphQL-клиента для Shikimori (только чтение). Написан по коду и записям D-0025–D-0033
и D-0036 ([DECISIONS.md](./DECISIONS.md)); механика редактирования логов описана также в
[docs/errors.md](./docs/errors.md), транспортные гарантии — в
[docs/client.md](./docs/client.md) и [docs/oauth.md](./docs/oauth.md).

## Поддерживаемые версии

Пакет ещё не опубликован (`private: true` в `package.json`, версия `0.0.1`): исправления
безопасности получает текущая линия `0.x` в репозитории на Node.js 24 и 26. Более ранние
коммиты не бэкпортируются. Настройка публикации — [docs/release.md](./docs/release.md).

## Как сообщить об уязвимости

Приватно, через GitHub Security Advisories репозитория: вкладка **Security** →
**Report a vulnerability** (адрес совпадает с `bugs.url` в `package.json`:
<https://github.com/AIC-002/shikimori-client/security>).

- Канал включён владельцем (2027-01-01): **Settings → Code security** → Private
  vulnerability reporting.
- Публичный issue для уязвимости не заводится; e-mail контакт не публикуется.
- Подтверждённая уязвимость: исправление в репозитории, при необходимости запись решения
  в `DECISIONS.md`, публикация advisory — после выпуска исправленной версии.

## Границы доверия

Сервер Шикимори — внешний участник, но доверенный на уровне транспорта: соединение HTTPS,
вопросы подлинности сервера решает TLS. Недоверенные данные — содержимое ответов и
живого SDL:

- тела GraphQL-ответов, включая тексты GraphQL-ошибок;
- тела OAuth-ответов: JSON-поля `error` / `error_description`, заголовок
  `WWW-Authenticate`;
- текст SDL живого ответа в `schema:fetch` — до записи в снимок он проходит валидацию и
  остаётся входом генератора (см. «Снимок схемы»).

### Что попадает наружу

- `Error.message` ошибок — статические строки классов: без тела ответа, токенов,
  статусов, query string (гарантия закреплена тестами, см. [docs/errors.md](./docs/errors.md)).
- Серверные тексты (`error_description`, `WWW-Authenticate`) фильтруются: категории
  Unicode `Cc`/`Cf`/`Zl`/`Zp` вырезаются, обрезка — до 512 code points; перед обрезкой
  текст затирается на известные секреты вызова во всех известных формах кодирования
  (D-0026, D-0027).
- Секреты — токены, `client_secret`, код авторизации, `code_verifier` — не покидают
  процесс иначе как в заголовке `Authorization` или в теле запроса токена/отзыва:
  не в URL, не в логах, не в событиях, не в `Error.message` / `toString()`. Исключение
  по протоколу OAuth — авторизационный URL: в его query уходят `client_id`, `state` и
  `code_challenge` (производное верификатора, не сам верификатор); `state` возвращается
  в колбэке и сверяется постоянным временем.
- Один шлюз редактирования — `src/internal/redact.ts` (`redactFields`, `redactHeaders`):
  все поля логов и событий клиента, `ShikimoriAuth` и `ShikimoriOAuth` проходят через
  него; заголовки ответов — только по allowlist.
- Секретные поля `ShikimoriAuth` — настоящие приватные поля `#`: перечислимая поверхность
  экземпляра (`inspect`, `JSON.stringify`, spread) токены и `client_secret` не выдаёт.
  `tokens` и результат `completeAuthorization` — замороженная копия внутреннего `TokenSet`.

### OAuth

- PKCE S256 всегда (`node:crypto`): верификатор — 43 символа (256 бит энтропии),
  challenge — `base64url(sha256(verifier))`; форма обмена никогда не уходит без
  `code_verifier`.
- `state` — 128 бит, сравнение `timingSafeEqual` (по code units, несовпадение длины даёт
  `false` без исключения).
- `http:` вне loopback отклоняется всегда: у OAuth опции `allowInsecureHttp` нет —
  ни для прямого `ShikimoriOAuth`, ни для привязанного `client.oauth` (D-0025);
  `beginAuthorization` на не-loopback `http:` отклоняется синхронно. Это верно только
  для OAuth: у самого `ShikimoriClient` (GraphQL `baseUrl`) есть явный opt-in
  `allowInsecureHttp: true` — токен идёт по открытому каналу, предупреждение
  выводится один раз.
- `redirect: 'manual'` на каждой HTTP-попытке: заголовок `Authorization` не уходит по
  перенаправлению; непрошедший 3xx — ошибка.
- Ровно одна HTTP-попытка, без ретраев (AUTH-1).
- Обновление токена — single-flight: параллельные вызовы при 401 ждут один refresh
  (AUTH-2); токены сохраняются в хранилище до разрешения промиса (persist-before-resolve).

### Валидация до I/O

До любого сетевого обмена, синхронно:

- имена пользовательских заголовков — HTTP-token (RFC 9110 `tchar`), значения — только
  набор, который принимает undici (HTAB, U+0020–U+007E, U+0080–U+00FF): иначе undici
  отклонил бы запрос внутри I/O с эхом значения в сообщении (D-0026, D-0027);
- `userAgent` — та же проверка в конструкторах `ShikimoriClient` и `ShikimoriOAuth`;
- access-токен — `b64token` RFC 6750, до 8192 символов (`src/internal/bearer-token.ts`):
  при разборе ответа (`invalid_response`) и перед построением `Authorization` для токена
  из хранилища потребителя; `refresh_token` — отсутствие C0/C1/DEL и непарных суррогатов
  (D-0026);
- `credentials` — `clientId` и `clientSecret` валидируются в конструкторах
  (`ShikimoriAuth`), хранятся копией: мутация исходного объекта после конструирования на
  запросы не влияет (D-0026).

### Снимок схемы

`pnpm schema:fetch` — только вручную:

- `SHIKIMORI_LIVE=1` (точное значение) и непустой `SHIKIMORI_USER_AGENT` (1–256 печатных
  ASCII-символов, HTAB допустим) проверяются до любого I/O; значений по умолчанию нет;
- ровно один GET, `redirect: 'manual'`, статус обязан быть 200, предел 2 МиБ на тело
  (и по объявленному `content-length`, и по фактическому объёму при чтении потока);
- тело проверяется как схема GraphQL до записи — структурно (`parse` + `buildASTSchema`)
  и семантически (`validateSchema`): captive-portal-страница, исполняемые определения,
  документ без корневого `Query`, корень-скаляр снимок не заменяют;
- запись атомарна (временный файл-сосед и `renameSync`), диагностика печатается
  экранированной (`sanitizeText`: управляющие и форматные символы → `\u{XX}`).

SDL — недоверенный вход генератора: описания полей попадают только в JSDoc-комментарии
вывода; `*/` внутри комментариев экранируется кодогенерацией (закреплено регрессионным
тестом на `test/fixtures/hostile-schema.graphql`); директивы `@ts-*` / `@eslint-*` в
начале строки JSDoc валят генерацию (код 2, ничего не записано). Дифф `src/generated/**`
рассматривается в PR вместе с диффом снимка (чек-лист —
[docs/schema-updates.md](./docs/schema-updates.md)).

### Цепочка поставок

- Ноль runtime-зависимостей (`dependencies` пусто); `graphql` — optional peer и
  единственный ленивый `import('graphql')` во всём дистрибутиве
  (`dist/graphql/document.js`).
- Страж дистрибутива (P1/P3) собирает спецификаторы всех модулей `dist/**` по AST
  TypeScript (`scripts/dist-specifiers.mjs` в `pack-smoke`): статические импорты и
  реэкспорты, динамические `import()`, `require()`, импорты в типовой позиции,
  triple-slash-директивы. В `*.js` разрешены только относительные, `node:`-спецификаторы
  и тот единственный `import('graphql')`; в `*.d.ts` bare-спецификаторов нет. Страж —
  сеть от регрессий, а не песочница: не ловятся конкатенация строк в спецификаторе,
  `(0, require)`, `createRequire`, `process.getBuiltinModule`, вычисляемые спецификаторы,
  `require.resolve` и алиасы `require` (D-0030, D-0031) — в `dist` их нет, контроль за
  ними остаётся за ревью.
- `minimumReleaseAge: 1440` — новые версии пакетов доступны с задержкой сутки;
  `strictDepBuilds: true`; единственный разрешённый install-скрипт — `lefthook`
  (`allowBuilds` в `pnpm-workspace.yaml`).
- `trustPolicy: no-downgrade` — pnpm падает, если уровень доверия пакета снизился
  относительно предыдущих релизов (пример: выходил через trusted publisher, теперь лишь
  provenance или без свидетельств); сравнение по дате публикации, не по semver; действует
  и на pnpm из поля `packageManager`.
- `trustLockfile` выключен (дефолт): install (в CI — `--frozen-lockfile`) заново
  применяет `minimumReleaseAge`, `trustPolicy`, `blockExoticSubdeps` к каждой записи
  lockfile, поэтому CI может начать падать, если зависимость выпустила версию с более
  слабым доверием; исключения — `trustPolicyExclude`, `trustPolicyIgnoreAfter`.
- `pnpm audit --audit-level=critical` блокирует `critical`; уровни ниже — предупреждение
  (текущее состояние: 2 moderate в `minimatch@10.2.6` через `graphql-config` — только
  dev-инструментарий кодогенерации; те же два — в Dependabot alerts). Непрерывное
  оповещение — Dependabot alerts (dependency graph; включены 2027-01-01): оповещения
  об уязвимостях зависимостей приходят на GitHub, обновления по ним ведёт Renovate.
  Автоматические PR безопасности (Dependabot security updates) не включены — второй
  канал обновлений дублировал бы Renovate. Гейт, блокирующий CI, — только `pnpm audit`
  по `critical`.
- Обновления зависимостей ведёт GitHub App Renovate (`renovate.json`): без automerge —
  каждый PR проходит те же обязательные проверки CI и сливается владельцем;
  `pinDigests: true` — закреплённые SHA действий обновляет Renovate (обновления digest
  идут без задержки); пресет `security:minimumReleaseAgeNpm` держит npm-обновления
  major/minor/patch не младше 3 дней (прочие типы обновлений ограничивает
  `minimumReleaseAge` pnpm); мажорные обновления `typescript` и `@types/node`
  отключены; расписание — ежемесячно.

### CI

- Действия закреплены по полному SHA с комментарием версии — закрепление обязательно
  политикой Actions (`sha_pinning_required`, включена 2027-01-01); во всех трёх workflow
  `actions/checkout` идёт с `persist-credentials: false` — ни один шаг ничего не пушит,
  учётные данные не остаются в `.git/config`.
- `.github/workflows/ci.yml`: `permissions: contents: read`; триггеры только `push`
  (main) и `pull_request` — `pull_request_target` не используется; секретов нет; живой
  сети к `shikimori.io` нет — сеть в `ci.yml` расходуется на реестр пакетов (install,
  audit), дистрибутив Node (`setup-node`) и GitHub (загрузка actions, cache).
- Еженедельный живой `schema:check` (`.github/workflows/schema-check.yml`: по
  понедельникам в 04:00 UTC и вручную): права `contents: read` + `issues: write` — право
  на issues есть только у него; один живой запрос за прогон (`concurrency` без отмены);
  непустая переменная репозитория `SHIKIMORI_USER_AGENT` (не секрет) проверяется до сети;
  при отличии снимка — issue «Schema snapshot differs from live SDL» с меткой `schema`
  (дедупликация — открытые issue того же заголовка от `app/github-actions` с меткой
  `schema`), затем падение шага; при ошибке (код 2) и любом ином ненулевом коде — падение
  шага без issue. До задания переменной воркфлоу падает на страже и живых запросов не
  делает.
- Релизный workflow (`.github/workflows/release.yml`; черновик — файл активен, но до
  настройки владельца публикацию останавливает страж «`private` снят»; только
  `workflow_dispatch`): права `contents: read` + `id-token: write` — право `id-token`
  есть только у него; job в environment `release`, запуски сериализованы (`concurrency`
  без отмены). Три стража: «запуск с `main`» (`GITHUB_REF` обязан быть `refs/heads/main`),
  «`private` снят», «дерево чистое» (в CI-checkout дерево всегда чисто — защита в
  глубину); затем `pnpm verify` и публикация
  `pnpm publish --provenance --access public --no-git-checks` через npm trusted
  publishing (OIDC), без `NODE_AUTH_TOKEN`. Предел стражей: `workflow_dispatch` выполняет
  файл с выбранного ref, на чужой ветке файл может быть изменён — стражи в файле
  закрывают случайный запуск не с той ветки, а не атакующего с правом Write; npm при
  trusted publishing ветку не проверяет, так что и привязка publisher её не закрывает.
  Настоящие барьеры — настройки GitHub (выполнены 2027-01-01) и npm (за владельцем до
  первого релиза — [docs/release.md](./docs/release.md)). GitHub: environment `release` —
  «Deployment branches and tags» только `main` (job с иным ref отклоняется независимо от
  содержимого файла на выбранной ветке); required reviewers — 1 (владелец), «Prevent
  self-review» выключен, обход правил администраторами запрещён; одобрение принадлежит
  тому же аккаунту, что и dispatch — барьер закрывает случайный запуск, но не
  компрометацию сессии владельца. Защита ветки `main`: PR обязателен, требуемых
  одобрений 0 (независимое ревью не требуется), пять проверок CI обязательны, ветка
  актуальна перед слиянием, force-push и удаление запрещены, правила действуют и для
  администратора — прямой push в `main` невозможен. npm: trusted publisher (имя файла
  `release.yml`, environment `release`) и разрешённая прямая публикация в «Allowed
  actions» publisher.

## Осознанные ограничения

- Затирание секретов по значению ограничено известными преобразованиями (сырой вид,
  `encodeURIComponent`, форма, JSON, нижний hex, вид без форматных символов): эхо секрета
  в ином преобразовании в тексте ошибки не распознаётся. Сервер и так знает отправленные
  значения — защита от случайного эха, не от злонамеренного сервера за TLS (D-0027).
- 429, прерванный сигналом вызывающего во время чтения тела, не ставит глобальную паузу
  планировщику: статус уже получен, но ошибка прерывания пробрасывается раньше разбора
  статуса. Окно — время чтения тела (D-0027).
- Граница доверия `TokenStore`: `save()` получает внутренний `TokenSet` по ссылке, объект
  из `load()` становится внутренним состоянием как есть. Хранилище — код потребителя в
  том же процессе; контракт «не мутировать, возвращать свежий объект» описан в TSDoc
  (D-0027).
- `pnpm audit` — гейт только по `critical`; уязвимости уровней ниже остаются
  предупреждением (§4.5 SPEC).

## Правило для контрибьюторов и агентов

- В тестах и разовых пробах `ShikimoriClient` / `ShikimoriOAuth` — только с `baseUrl`
  дубля (`node:http` на loopback) или со стабом `fetch` / `Requester`: без `baseUrl`
  клиент идёт на живой `https://shikimori.io` (после одной такой аудиторской пробы
  правило закреплено в [AGENTS.md](./AGENTS.md) и [docs/testing.md](./docs/testing.md)).
- Живые запросы — только вручную при `SHIKIMORI_LIVE=1`, не более 3 за прогон; никогда
  в PR-CI; единственное исключение — еженедельная сверка снимка `schema-check.yml`: один
  неаутентифицированный GET без токенов, выполняется скриптом с теми же стражами, что и
  ручной запуск. Живые скрипты снимка —
  [docs/schema-updates.md](./docs/schema-updates.md).
- `.env` не читается: `process.env` в `src` отсутствует, окружение читает только
  потребитель.
