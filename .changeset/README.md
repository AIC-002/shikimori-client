# Changesets

Каталог версионирования: файл changeset описывает изменение (SemVer-бамп и запись
для `CHANGELOG.md`). Полная документация — https://changesets.dev.

Как добавить changeset:

1. `pnpm changeset` — ответить на вопросы (пакет, тип бампа `patch`/`minor`/`major`,
   описание изменения по-русски); в каталоге появится `.changeset/<имя>.md` —
   закоммитить вместе с изменением кода.
2. Перед релизом: `pnpm version` — потребляет все changeset-файлы, поднимает
   версию в `package.json`, пишет `CHANGELOG.md` и удаляет consumed-файлы;
   результат закоммитить. В том же PR поднять версию и в `src/version.ts` —
   её сверяет `test/unit/version.test.ts`.
3. `pnpm release:status` — чтобы увидеть, какие изменения ожидают релиза.
