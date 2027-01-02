---
'shikimori-client': minor
---

Новая проекция `characters` в `client.snapshots.anime()` и метод `client.snapshots.franchise()` для выгрузки состава франшизы.

В `client.snapshots.anime()` добавлена третья проекция `'characters'` — 12-я встроенная операция `AnimeCharacters` (`src/operations/anime-characters.graphql`) и обёртка `animeCharacters()` в подпуте `shikimori-client/operations`: выгружает роли персонажей без описаний (`description`/`descriptionHtml`) и без `rolesRu`, чанками по 10 id с адаптивным делением при бюджетной ошибке сервера.

Новый метод `client.snapshots.franchise(slug, { dir, censored?, signal?, priority? })` выгружает всех участников франшизы встроенной операцией `AnimesOrderedById` (страницы по 50, потолок 100 непустых страниц, слаг `[a-z0-9_]{1,64}`) в один файл `franchise-<slug>.shiki` со статусами `written`, `unchanged` и `missing`. Поле `censored` (`boolean | null`) записывается в конверт; файл хранится вне `manifest.json` и не зависит от проекции папки. Архив (`client.snapshots.archive()` и опция `archive` прогона) включает файлы франшиз после файлов тайтлов, по возрастанию слага.

Неизвестное строковое имя проекции в `manifest.json` и файлах `<id>.shiki` теперь классифицируется как `unsupported` (`manifest_unsupported`), а не `corrupt`, чтобы не перезаписывать файлы будущих проекций. Файлы и манифесты `0.2.0` читаются как раньше; расхождения с SPEC зафиксированы в `DECISIONS.md` (D-0042).

Потолок размера 64 МиБ теперь охраняет и запись — данные сверх предела отклоняются с `format_limit`, а пагинация франшизы останавливается досрочно, как только собранные страницы превышают потолок; перед записью файл франшизы классифицируется повторно. Метки времени при чтении с диска обязаны иметь каноническую форму ISO 8601 UTC (`YYYY-MM-DDTHH:mm:ss.sssZ`), иначе файл считается повреждённым (`corrupt`).
