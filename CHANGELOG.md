# shikimori-client

## 0.2.0

### Minor Changes

- 709fe30: Новая подгруппа `client.snapshots` и подпуть `shikimori-client/snapshots`: экспорт
  снапшотов аниме в файлы. `snapshots.anime(ids, options)` скачивает данные встроенными
  операциями `AnimeByIds`/`AnimeDetails` (опции `dir`, `projection`, `archive`, `signal`,
  `onProgress`) и пишет по файлу `<id>.shiki` на тайтл — детерминированный JSON-конверт с
  отсортированными ключами; в конце прогона — `manifest.json` с sha256. Запись
  атомарная, повторный прогон пропускает неизменившееся (`unchanged`), результат —
  статус на каждый id (`written`/`unchanged`/`failed`/`missing`/`skipped`), одна
  ошибка не обрывает прогон; после трёх неудачных чанков подряд — ранняя остановка.
  Опция `archive: true | <путь>` и метод `snapshots.archive(dir, { path, signal })`
  собирают папку в детерминированный `.tar.gz` (ustar + gzip, пишется вручную:
  встроенного стабильного ZIP на Node 24 нет). Новый класс ошибки
  `ShikimoriSnapshotError` (код `snapshot_error`). Пакет впервые пишет на диск —
  запись живёт только в `src/snapshots/**`, ядро клиента остаётся без побочных
  эффектов. Расхождение с SPEC §2.3 зафиксировано в DECISIONS.md (D-0041).

## 0.1.0

### Minor Changes

- Первый релиз: GraphQL-клиент для Shikimori на Node.js — только чтение, ESM, без
  runtime-зависимостей. Планировщик лимитов с паузой при 429, ретраи и таймауты,
  типизированные ошибки, типизированные документы и пагинация, 11 встроенных
  операций, OAuth 2.0 с PKCE, снимок SDL и типы схемы. Установка — тарболл из
  GitHub Release.
