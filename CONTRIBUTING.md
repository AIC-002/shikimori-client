# CONTRIBUTING.md

Как вносить изменения в `shikimori-client`. Спецификация проекта — [SPEC.md](./SPEC.md),
записи об отклонениях — [DECISIONS.md](./DECISIONS.md).

## Требования

- Node.js >= 24 (поддерживаются 24 LTS и 26 LTS; `engines.node: ">=24.0.0"`).
- pnpm 12, версия закреплена полем `packageManager` (`pnpm@12.31.0`). Corepack не входит
  в дистрибутив Node >= 25, поэтому ставьте pnpm напрямую:

  ```sh
  npm install -g pnpm@12.31.0
  ```

- Windows и Unix равноправны: переводы строк нормализует `.gitattributes`
  (`* text=auto eol=lf`), настройки редактора — `.editorconfig`.

## Установка

```sh
pnpm install
```

- `pnpm-lock.yaml` обязателен и коммитится; в CI установка идёт с `--frozen-lockfile`.
- Install-скрипты разрешены только `lefthook` (`allowBuilds` в `pnpm-workspace.yaml`,
  `strictDepBuilds`): его postinstall ставит git-хуки.
- Свежие версии пакетов доступны с задержкой сутки (`minimumReleaseAge: 1440`).

## Полная проверка

```sh
pnpm verify
```

Состав: `lint`, `format:check`, `typecheck`, `test`, `build`, `codegen:check`, `knip`,
`pack:check`, `pack:smoke`. Покрытие с порогами (строки >= 90 %, ветви >= 85 %,
функции >= 90 %) — отдельно: `pnpm test:coverage`.

## Git-хуки (lefthook)

- `pre-commit`: `pnpm lint`, `pnpm typecheck`.
- `pre-push`: `pnpm verify`.

Обход хуков через `--no-verify` запрещён. Если хуки не установлены —
`pnpm exec lefthook install` (обычно их ставит postinstall при `pnpm install`).

## Коммиты

Conventional Commits: `feat:`, `fix:`, `docs:`, `chore:`, … Сообщения коммитов — на
русском; идентификаторы в коде — на английском.

## Процесс изменения

- Ветка `main` защищена: изменения попадают в неё только через PR с зелёными
  обязательными проверками, прямой push невозможен; перед слиянием ветка PR должна быть
  актуальна относительно `main`.
- Разработка идёт стадиями по SPEC §7. Каждая стадия: зелёные targeted-тесты → полный
  `pnpm verify` → обзор нужного грейда.
- Новая логика — сразу с тестами; исправление дефекта начинается с падающего теста.
- Отклонение от правил SPEC — запись в `DECISIONS.md` (номер, дата, решение,
  обоснование) до слияния изменения.
- `SPEC.md` меняет только владелец проекта.
- Изменение снимка схемы (`schema/shikimori.schema.graphql`) или встроенных документов
  (`src/operations/*.graphql`): `pnpm codegen` — и обновлённый `src/generated/**`
  коммитится в том же PR; `pnpm codegen:check` обязан быть зелёным (см.
  [docs/schema-updates.md](./docs/schema-updates.md)).
- Шаги `uses:` в workflow — только с полным SHA и комментарием версии: политика Actions
  (`sha_pinning_required`) отклоняет теги; SHA действий обновляет Renovate.
- Живые скрипты снимка (`pnpm schema:fetch`, `pnpm schema:check` без `--file`) требуют
  `SHIKIMORI_LIVE=1` и `SHIKIMORI_USER_AGENT`; снимок обновляется только вручную.
  Единственный автоматический живой запрос — еженедельный `schema:check` в
  `.github/workflows/schema-check.yml` (только сверка, снимок не пишет); в PR-CI
  (`ci.yml`) живой сети нет — тесты и кодогенерация во внешнюю сеть не ходят.

## Чек-лист PR

PR оформляется по шаблону
[.github/PULL_REQUEST_TEMPLATE.md](./.github/PULL_REQUEST_TEMPLATE.md) — его чек-лист
продублирован ниже. Для изменений снимка схемы в шаблоне есть отдельный блок (см.
[docs/schema-updates.md](./docs/schema-updates.md)).

- [ ] Targeted-тесты изменённой области зелёные, затем полный `pnpm verify` зелёный
      локально.
- [ ] Новая логика покрыта тестами; для исправления дефекта приложен падавший тест.
- [ ] Тесты не ходят во внешнюю сеть; глобальные мок-часы (`t.mock.timers`) — только в
      тестах без сети, в контрактных — шов `Timers` планировщика (`ManualTimers`) и
      `hold`/`release` дубля (D-0025); ожидания — по фактам (`waitFor` и др.), не по времени.
- [ ] Новые зависимости названы явно в описании PR (название, обоснование, влияние на
      дерево зависимостей); `dependencies` остаются пустыми; install-скрипты — только
      через `allowBuilds`.
- [ ] После правки снимка схемы или встроенных документов — `pnpm codegen`, обновлённый
      `src/generated/**` закоммичен в этом PR, `pnpm codegen:check` зелёный.
- [ ] Отклонения от SPEC описаны в `DECISIONS.md`; `SPEC.md` не правится.
- [ ] Затронутые документы обновлены (`README.md`, `docs/*.md`, `AGENTS.md`,
      `CONTRIBUTING.md`).
- [ ] CI-матрица (ubuntu/windows × Node 24/26) зелёная.

## Релиз

Публикация в npm не производится: артефакт релиза — тарболл `pnpm pack`, канал —
GitHub Release. Версионирование (SemVer, до 1.0 — `0.x`), локальный Changesets-поток:
`pnpm changeset` → PR; затем `pnpm release:version` (поднимает версию, пишет `CHANGELOG.md`) и
правка `src/version.ts` — коммитом в том же PR (защита `main` запрещает прямой push,
коммит проходит через PR, как любой другой). Выпуск — `workflow_dispatch` воркфлоу
Release с `main` после одобрения в environment `release`; вход `dry_run` (по умолчанию
включён) прогоняет стражи, `pnpm verify` и pack без создания тега и релиза. Стражи и
предпросмотр заметок релиза — локально и офлайн: `pnpm release:check` (проверка тега —
с `--repo`, она требует `gh`). Чек-лист релиза —
[docs/release.md](./docs/release.md).

## Обновление зависимостей

- Рутинные обновления ведёт Renovate (`renovate.json`; GitHub App установлен): расписание
  — раз в месяц, `pinDigests: true`, `@graphql-codegen/*` — одной группой, `graphql` —
  отдельно (peer-диапазон `^16 || ^17`); `@types/node` и `typescript` — без мажорных
  обновлений (правила конфига, причины — в «Ограничениях» ниже).
- Пресет `security:minimumReleaseAgeNpm` держит npm-обновления major/minor/patch 3 дня
  после публикации. Другие типы обновлений — `lockfileUpdate`, `bump`, `pin`,
  `replacement`, `rollback`, `lockFileMaintenance` — под пресет не подпадают;
  digest-обновления GitHub Actions идут без задержки. При caret-диапазонах большинство PR
  — in-range: их ограничивает не пресет, а `minimumReleaseAge: 1440` pnpm (Renovate
  читает его из `pnpm-workspace.yaml` при обновлении lockfile).
- Версии caret; точные фиксирует lockfile. Обновление: поднять диапазон (или
  `pnpm update`), затем `pnpm install` и `pnpm verify`; lockfile коммитится вместе с
  изменением `package.json`.
- Ограничения:
  - `typescript` закреплён на `~6.0.3`: `typescript-eslint` поддерживает
    TS `>= 4.8.4 < 6.1.0`;
  - `@types/node` — мажор минимальной поддерживаемой Node (`^24`), чтобы код не
    использовал API новее Node 24;
  - новая dev-зависимость требует обоснования в плане стадии и одобрения владельца;
    `dependencies` всегда остаются пустыми;
  - пакет с install-скриптами добавляется только в `allowBuilds`
    (`pnpm-workspace.yaml`), запись — с версией (`lefthook@2.3.3: true`): при обновлении
    `lefthook` версию в записи меняют вместе с зависимостью, иначе `pnpm install` падает
    на непроверенном install-скрипте; поэтому CI в PR Renovate на `lefthook` краснеет до
    ручного обновления записи. Ослаблять запись до `lefthook: true` нельзя — каждый bump
    должен проходить явное подтверждение install-скрипта.

## Уязвимости

Отчёты об уязвимостях — приватно, через private vulnerability reporting на GitHub
(вкладка **Security** → **Report a vulnerability** в репозитории). E-mail контакт не
публикуется. Публичный issue для уязвимости не заводите. Границы доверия и принятые
гарантии безопасности — [SECURITY.md](./SECURITY.md).
