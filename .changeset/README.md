# Changesets

Каталог версионирования: файл changeset описывает изменение (SemVer-бамп и запись
для `CHANGELOG.md`). Полная документация — https://changesets.dev.

Как добавить changeset:

1. `pnpm changeset` — ответить на вопросы (пакет, тип бампа `patch`/`minor`/`major`,
   описание изменения по-русски); в каталоге появится `.changeset/<имя>.md` —
   закоммитить вместе с изменением кода.
2. Перед релизом: `pnpm release:version` — потребляет все changeset-файлы, поднимает
   версию в `package.json`, пишет `CHANGELOG.md` и удаляет consumed-файлы;
   результат закоммитить. В том же PR поднять версию и в `src/version.ts` —
   её сверяет `test/unit/version.test.ts`. Имя `version` занято встроенной командой
   pnpm (`pnpm version` поднимает версию сам, без changesets), поэтому скрипт назван
   `release:version`.
3. `pnpm release:status` — чтобы увидеть, какие изменения ожидают релиза. Код выхода 1
   здесь информативный: относительно `main` есть изменения без changeset — в PR версии
   это сам bump версии.

Пакет `"private": true`, поэтому в `config.json` задано
`"privatePackages": { "version": true, "tag": false }`: без этого Changesets приватные
пакеты не версионирует, а теги создаёт релизный воркфлоу.
