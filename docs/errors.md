# Ошибки и наблюдаемость

Справочник по типизированным ошибкам, помощнику `systemErrorCode`, событиям и логгеру
`shikimori-client`. Написан по коду `src/errors.ts`, `src/observability.ts`,
`src/internal/redact.ts`, `src/types.ts`, публичного входа `src/index.ts`; семантика
бросков сверена с реализацией цикла запроса (`src/client.ts`, `src/transport/`).

Границы: определены классы ошибок, их контракты, `systemErrorCode` и типы событий/логгера.
Бросающие модули: планировщик (стадия 2, см. [rate-limiting.md](./rate-limiting.md)) —
`ShikimoriArgumentError` при невалидных опциях конструктора и `ShikimoriClientClosedError`
после `close()`; клиент и транспортный цикл (стадия 3a, см. [client.md](./client.md)) —
транспортные ошибки, `ShikimoriGraphQLError`, `ShikimoriAuthError`, `ShikimoriDependencyError`
(печать `DocumentNode` без пакета `graphql`); прерывание вызывающим пробрасывается как есть
(`signal.reason`). Клиент эмиттит пять транспортных типов событий (см. «События и логгер»);
OAuth и авторизация (стадия 4, см. [oauth.md](./oauth.md)) — `ShikimoriOAuthError` (вызовы
`ShikimoriOAuth` и `ShikimoriAuth`) и остальные четыре типа событий: `auth_refresh_*` и
`reauth_required` эмиттит `ShikimoriAuth`, `oauth_call` — `ShikimoriOAuth` (он же публикует
`rate_limited` при 429).

## Назначение

Каждый вызов клиента завершается либо данными (`await` вернул результат), либо брошенным
подклассом `ShikimoriError`. Ошибки не распознаются по тексту `message`: у каждого класса
фиксированные `code` (тип `ShikimoriErrorCode`) и `retryable`; `name` совпадает с именем
класса (проставляется через `new.target.name`); `instanceof` работает на всех уровнях
иерархии.

## Иерархия классов

```
Error
└─ ShikimoriError                     (abstract; базовые поля и код)
   ├─ ShikimoriArgumentError
   ├─ ShikimoriDependencyError
   ├─ ShikimoriClientClosedError
   ├─ ShikimoriTransportError         (abstract; общий предок транспортных ошибок)
   │  ├─ ShikimoriNetworkError
   │  └─ ShikimoriTimeoutError
   ├─ ShikimoriRateLimitError
   ├─ ShikimoriServerError
   ├─ ShikimoriHttpError
   ├─ ShikimoriInvalidResponseError
   ├─ ShikimoriAuthError
   ├─ ShikimoriGraphQLError
   ├─ ShikimoriOAuthError
   └─ ShikimoriSnapshotError
```

У `ShikimoriTransportError` нет собственного кода: код задают его подклассы. `cause` —
обычное поле `Error` (передаётся через опции конструктора); у транспортных ошибок
`ShikimoriTransportContext` требует `cause` — это ошибка, отвергнувшая запрос (отвергнувший
`fetch`).

## Таблица классов

| Класс                           | `name`                          | `code`                | `retryable` | Специфичные поля                                        | `message`                         |
| ------------------------------- | ------------------------------- | --------------------- | ----------- | ------------------------------------------------------- | --------------------------------- |
| `ShikimoriArgumentError`        | `ShikimoriArgumentError`        | `invalid_argument`    | `false`     | —                                                       | `Invalid argument`                |
| `ShikimoriDependencyError`      | `ShikimoriDependencyError`      | `dependency_missing`  | `false`     | —                                                       | `Required dependency is missing`  |
| `ShikimoriClientClosedError`    | `ShikimoriClientClosedError`    | `client_closed`       | `false`     | —                                                       | `Client is closed`                |
| `ShikimoriNetworkError`         | `ShikimoriNetworkError`         | `network_error`       | `true`      | обязателен `cause`                                      | `Network request failed`          |
| `ShikimoriTimeoutError`         | `ShikimoriTimeoutError`         | `timeout`             | `true`      | обязателен `cause`                                      | `Request timed out`               |
| `ShikimoriRateLimitError`       | `ShikimoriRateLimitError`       | `rate_limited`        | `true`      | —                                                       | `Rate limit exceeded`             |
| `ShikimoriServerError`          | `ShikimoriServerError`          | `server_error`        | `true`      | —                                                       | `Server error`                    |
| `ShikimoriHttpError`            | `ShikimoriHttpError`            | `http_error`          | `false`     | —                                                       | `Unexpected HTTP response status` |
| `ShikimoriHttpError`            | `ShikimoriHttpError`            | `forbidden`           | `false`     | —                                                       | `Request forbidden`               |
| `ShikimoriHttpError`            | `ShikimoriHttpError`            | `unexpected_redirect` | `false`     | —                                                       | `Unexpected redirect`             |
| `ShikimoriInvalidResponseError` | `ShikimoriInvalidResponseError` | `invalid_response`    | `false`     | —                                                       | `Invalid response body`           |
| `ShikimoriAuthError`            | `ShikimoriAuthError`            | `unauthorized`        | `false`     | `reauthRequired: boolean`                               | `Authorization required`          |
| `ShikimoriGraphQLError`         | `ShikimoriGraphQLError`         | `graphql_error`       | `false`     | `phase`, `errors`, `data`, `hint`                       | `GraphQL operation failed`        |
| `ShikimoriOAuthError`           | `ShikimoriOAuthError`           | `oauth_error`         | `false`     | `kind`, `temporary`, `oauthError?`, `errorDescription?` | `OAuth request failed`            |
| `ShikimoriSnapshotError`        | `ShikimoriSnapshotError`        | `snapshot_error`      | по `kind`   | `kind`, `path?`, `operation?`                           | `Snapshot operation failed`       |

`retryable` фиксирован классом (а не остатком бюджета повторов): `true` только у
`network_error`, `timeout`, `rate_limited`, `server_error`. Решение о повторе принимает
клиент или вызывающий.

`ShikimoriHttpError` принимает необязательный статический `message`-подсказку (D-0019):
для `forbidden` — `Request forbidden (check the userAgent option)`; для `http_error` на
статусах 404 и 405 — `Unexpected HTTP response status (check baseUrl and graphqlEndpoint)`.
Для прочих статусов действует базовое сообщение из таблицы. Тело ответа в сообщение не
попадает (ERR-1).

`ShikimoriArgumentError` тоже бывает с текстом-подсказкой: необязательный статический
`message` — второй аргумент конструктора (по умолчанию `Invalid argument`). Так страж
переменных документа helper'ов сообщает, какой переменной не хватает: например,
`paginate document must use the $limit variable` ([helpers.md](./helpers.md), «Страж
переменных документа»). Значения аргументов в текст сообщения не попадают (ERR-1).
Без подсказки бросается проверка пользовательских заголовков вызова: `headers` не объектом
(`null`, массив, строка — потребитель без типов), защищённое имя (`user-agent`,
`authorization`), имя вне HTTP-token (RFC 9110 `tchar`) или значение вне набора, который
принимает undici (HTAB, U+0020–U+007E, U+0080–U+00FF — TAB разрешён), отклоняются
rejected promise до любого I/O ([client.md](./client.md), «Опции вызова»). `userAgent`
со значением вне того же набора — синхронный `ShikimoriArgumentError` в конструкторах
`ShikimoriClient` и `ShikimoriOAuth` (проверяется усечённое значение).

`retryable` у `ShikimoriSnapshotError` — единственное значение в таблице, зависящее от
данных: `true` при `kind: 'io'`, у остальных родов `false`. Рода `kind`
(`SnapshotErrorKind`) операций со снапшотами ([snapshots.md](./snapshots.md)):

- `io` — ошибка файловой системы; в `operation` — файловая операция, на которой
  сорвалось выполнение (`mkdir`, `readdir`, `read`, `write`, `rename`, `archive`), в
  `path` — абсолютный путь;
- `manifest_corrupt` — файл форматов снапшотов битый или чужой: `manifest.json`
  (включая нестроковое поле `projection` и неканонические метки времени `generatedAt` /
  `fetchedAt`), образец без манифеста либо существующий файл франшизы
  `franchise-<slug>.shiki` (чужой формат, битый JSON, неверная форма полей, в том числе
  неканоническая метка `fetchedAt`, или чужой слаг — отказ до запросов либо повторно
  перед записью, файл не трогается);
- `manifest_unsupported` — версия формата или имя проекции (неизвестная строка не из
  `ANIME_PROJECTIONS`) не поддерживаются: в `manifest.json`, образце без манифеста,
  существующем файле `<id>.shiki` либо файле франшизы `franchise-<slug>.shiki` (для файла
  франшизы — отказ до запросов либо повторно перед записью; файл и папка не
  перезаписываются);
- `projection_mismatch` — проекция прогона не совпадает с проекцией папки;
- `archive_limit` — превышен лимит формата архива: имя записи длиннее 100 октетов или
  размер записи сверх 8 ГиБ − 1;
- `format_limit` — превышены ограничения формата файла ([snapshots.md](./snapshots.md),
  «Лимиты формата»):
  - при сериализации ответа сервера — глубина вложенности канонического JSON сверх 64
    уровней (`path` и `operation` не заданы — файловой операции ещё не было);
  - при чтении существующего валидного файла франшизы `franchise-<slug>.shiki` — глубина
    вложенности сверх 64 уровней заранее, до первого запроса (ноль запросов, файл не
    трогается), либо повторно перед записью, если такой файл появился во время пагинации
    (`operation: 'read'`, `path` — путь файла, в `cause` — внутренний
    `ShikimoriSnapshotError` `format_limit`);
  - при чтении существующего файла снапшота, манифеста или файла франшизы — размер сверх
    64 МиБ (`operation: 'read'`, `path` — путь файла, в `cause` — ошибка с кодом
    `ERR_SNAPSHOT_FILE_TOO_LARGE`);
  - перед записью на диск — сериализованные данные сверх 64 МиБ (`operation: 'write'`,
    `path` — путь цели): для тайтла `<id>.shiki` в `anime()` этот id завершается со
    статусом `failed`, файл не пишется, соседи по чанку обрабатываются; для
    `manifest.json` в `anime()` действует общая политика ошибок записи манифеста (в
    штатном финале `ShikimoriSnapshotError` пробрасывается как есть, без обёртки в `io`,
    промис отклоняется, файлы тайтлов целы, манифест не пишется и архив не собирается;
    при дозаписи на пути отмены или закрытия клиента сбой проглатывается, чтобы не
    затенить исходную причину); для файла франшизы в `franchise()` промис отклоняется без
    записи файла — как при досрочной остановке пагинации (когда сумма байтов собранных
    страниц превысила 64 МиБ), так и при финальной проверке сериализованного текста перед
    записью.
    Во всех случаях `retryable: false`.

Чтение файла снапшота, манифеста или файла франшизы идёт с проверкой по дескриптору до
чтения содержимого: каталог или другой не-обычный файл на пути даёт `io` / `read` с
ошибкой-первопричиной с кодом `ERR_SNAPSHOT_NOT_REGULAR_FILE`, файл сверх потолка
размера — `format_limit` / `read` с кодом `ERR_SNAPSHOT_FILE_TOO_LARGE`. Эти два кода
библиотека кладёт в `cause` сама (а при превышении глубины существующего файла франшизы в
`cause` лежит внутренний `ShikimoriSnapshotError` без системного кода); остальные `cause`
снапшотных ошибок — исходные ошибки Node и среды (`ENOENT`, `EEXIST`, `EPERM`, …). Код
достаётся из цепочки `systemErrorCode`; чтение по символьной ссылке идёт по цели —
отдельного рода для ссылок нет.

При архивации папки (`client.snapshots.archive()` и опция `archive` прогона —
[snapshots.md](./snapshots.md), «Архив») `io` приходит с `operation: 'archive'`
(сбой создания, записи или закрытия временного файла архива), `'read'` (файл исчез
между листингом и чтением) или `'rename'` (исчерпание повторов переименования);
несуществующая папка — `'readdir'`. `retryable: true` — у всех `io`; `archive_limit`
не ретраебелен.

`path` и `operation` необязательны: `undefined`, когда файловой операции ещё не было
или род сбоя не файловый.

### Коды

`ShikimoriErrorCode` — 15 значений: `invalid_argument`, `dependency_missing`,
`client_closed`, `network_error`, `timeout`, `rate_limited`, `server_error`, `http_error`,
`forbidden`, `unexpected_redirect`, `invalid_response`, `unauthorized`, `graphql_error`,
`oauth_error`, `snapshot_error`. Каждой строке таблицы выше соответствует ровно один
класс, набор кодов покрыт снапшот-тестом (`test/unit/errors.test.ts`).

`OAuthErrorKind` — 12 значений: `reauth_required`, `invalid_grant`, `invalid_client`,
`rejected`, `access_denied`, `state_mismatch`, `rate_limited`, `server_error`,
`network_error`, `timeout`, `invalid_response`, `unexpected_status`. Используется в поле
`ShikimoriOAuthError.kind` и в событиях `auth_refresh_end` / `oauth_call`.

`SnapshotErrorKind` — 6 значений: `io`, `manifest_unsupported`, `manifest_corrupt`,
`projection_mismatch`, `archive_limit`, `format_limit`. Используется в поле
`ShikimoriSnapshotError.kind`; `retryable` равен `true` только при `io`.

`SnapshotOperation` — 6 значений: `mkdir`, `readdir`, `read`, `write`, `rename`,
`archive`. Используется в поле `ShikimoriSnapshotError.operation`.

`ShikimoriErrorCode`, `OAuthErrorKind`, `SnapshotErrorKind` и `SnapshotOperation`
экспортируются из пакетного входа; тождество union-типов полям `code` и `kind` проверяет
типовой тест `test/types/exports.types.ts`.

### Конструкторы

Большинство классов принимают необязательный контекст (по умолчанию `{}`); обязательные
части:

- `new ShikimoriNetworkError(context)` и `new ShikimoriTimeoutError(context)` — контекст
  обязателен и должен содержать `cause`;
- `new ShikimoriHttpError({ code, ...context })` — `code`:
  `'http_error' | 'forbidden' | 'unexpected_redirect'`; от него зависит `message`;
- `new ShikimoriAuthError({ reauthRequired, ...context })`;
- `new ShikimoriGraphQLError({ phase, errors, data, hint, ...context })`;
- `new ShikimoriOAuthError({ kind, temporary, oauthError?, errorDescription?, ...context })`;
- `new ShikimoriSnapshotError({ kind, path?, operation?, ...context })` — `kind` — род
  сбоя; `path` и `operation` необязательны.

У `ShikimoriArgumentError` обе части необязательны: контекст и второй аргумент — статический
`message`-подсказка (см. примечание после таблицы выше).

## Контекстные поля ShikimoriError

| Поле           | Тип                                         | Что содержит                                                      |
| -------------- | ------------------------------------------- | ----------------------------------------------------------------- |
| `url`          | `string \| undefined`                       | origin + path запроса, без query string (контракт)                |
| `attempts`     | `number \| undefined`                       | число потраченных попыток                                         |
| `status`       | `number \| undefined`                       | HTTP-статус ответа                                                |
| `requestId`    | `string \| undefined`                       | `X-Request-Id` из ответа, если пришёл                             |
| `backendHint`  | `'django' \| 'native' \| null \| undefined` | реализация бэкенда из cookies `ab_test`; диагностика, не контракт |
| `retryAfterMs` | `number \| undefined`                       | пауза из `Retry-After` в миллисекундах                            |
| `cause`        | `unknown` (наследуется от `Error`)          | исходная ошибка; обязателен у транспортных классов                |

## systemErrorCode

```ts
function systemErrorCode(error: unknown): string | undefined;
```

Возвращает первый строковый `code` по цепочке `cause`, начиная с самой переданной ошибки;
обход защищён от циклов (`WeakSet`). Узлы-`ShikimoriError` пропускаются: их `code` — код
библиотеки, а не системы, поэтому поиск продолжается по их `cause`.

- Системная ошибка со строковым `code` (`ECONNRESET`, `UND_ERR_SOCKET`, …) — возвращается
  этот код; побеждает первый строковый `code` в цепочке.
- Ошибка библиотеки с системной первопричиной — код из цепочки `cause`, а не собственный
  код библиотеки: `systemErrorCode(new ShikimoriNetworkError({ cause }))` вернёт, например,
  `'UND_ERR_SOCKET'`.
- Ошибка библиотеки без системного кода в цепочке (`cause` отсутствует или не несёт
  строкового `code`) — `undefined`.
- Обычный `Error` без `code` и без `cause` — `undefined`.
- `undefined`, `null`, строки, числа и прочие не-объекты — `undefined`.
- Циклическая цепочка `cause` — `undefined`.

```ts
systemErrorCode(systemErr); // 'ECONNRESET' — строковый code самой ошибки
systemErrorCode(new ShikimoriNetworkError({ cause: timeoutErr })); // 'UND_ERR_SOCKET'
systemErrorCode(new ShikimoriNetworkError({ cause: new Error('no code') })); // undefined
systemErrorCode(new ShikimoriArgumentError()); // undefined
systemErrorCode(new Error('plain')); // undefined
systemErrorCode(undefined); // undefined
```

## Как различать ситуации

Два механизма: `instanceof` для классов со специфичными полями и `switch (err.code)` для
разбора остального. Примеры ниже — обработка реальных выбросов цикла запроса
(см. [client.md](./client.md)).

GraphQL-ошибка с частичными данными — `ShikimoriGraphQLError`: фаза (`phase`) определяется
по наличию ключа `data`; при частичном успехе в `data` лежит выполненная часть выборки, в
`errors` — список `GraphQLErrorItem`; без `data` в ответе поле равно `null`:

```ts
import { ShikimoriGraphQLError } from 'shikimori-client';

try {
  const data = await client.request(document, variables);
} catch (err) {
  if (err instanceof ShikimoriGraphQLError) {
    // err.errors: readonly GraphQLErrorItem[] — { message, path?, locations?, extensions? }
    // err.phase: 'request' | 'execution'; err.hint: 'depth_exceeded' | 'result_budget_exceeded' | null
    if (err.data !== null) {
      // Частичные данные: err.data содержит то, что успело выполниться.
    }
  }
}
```

Бюджетная ошибка с `hint: 'result_budget_exceeded'` у батчей по id перехватывается
`byIds` — адаптивным делением чанка ([helpers.md](./helpers.md), «Адаптивное деление»;
встроенные обёртки — [operations.md](./operations.md)); наружу она доходит, только когда
чанк уже атомарный или деление отключено.

401, который не удалось закрыть обновлением токена (или приватный вызов без токена), —
`ShikimoriAuthError`; `reauthRequired: true` означает, что нужна повторная авторизация
пользователя:

```ts
import { ShikimoriAuthError } from 'shikimori-client';

if (err instanceof ShikimoriAuthError && err.reauthRequired) {
  // Повторная авторизация; повтор запроса с тем же токеном не поможет.
}
```

Ошибка вызова OAuth — `ShikimoriOAuthError`: `kind` (`OAuthErrorKind`) — род сбоя,
`temporary` — может ли повтор иметь смысл (`true` у `rate_limited`, `server_error`,
`network_error`, `timeout`), `oauthError` — серверный код (`invalid_grant`, …),
`errorDescription` — серверный текст (без символов категорий Unicode `Cc`/`Cf`/`Zl`/`Zp`,
до 512 code points, с затёртыми секретами вызова; правила фильтрации и затирания —
[oauth.md](./oauth.md), «Ответ сервера → ShikimoriOAuthError»). Полная таблица
«ответ сервера → `kind`/`temporary`» и маршрут ошибок авторизации — в
[oauth.md](./oauth.md):

```ts
import { ShikimoriOAuthError } from 'shikimori-client';

try {
  await auth.refresh();
} catch (err) {
  if (err instanceof ShikimoriOAuthError) {
    if (err.kind === 'reauth_required') {
      // Grant кончился: нужна новая авторизация пользователя.
    } else if (err.temporary) {
      // Временный сбой; automatic повторы OAuth не делает — решает вызывающий.
    }
  }
}
```

Для остальных случаев — `switch` по `code`; `ShikimoriErrorCode` — экспортируемый union
всех кодов библиотеки, поэтому разбор с аннотацией проверяется компилятором на полноту:

```ts
import { ShikimoriError, systemErrorCode } from 'shikimori-client';
import type { ShikimoriErrorCode } from 'shikimori-client';

if (err instanceof ShikimoriError) {
  const code: ShikimoriErrorCode = err.code;
  switch (code) {
    case 'rate_limited':
      // пауза err.retryAfterMs, если задана
      break;
    case 'network_error':
    case 'timeout':
      // причина — в err.cause; системный код — systemErrorCode(err)
      break;
    default: {
      // исчерпывающий разбор: здесь code — never; при добавлении кода в union
      // компилятор потребует новую ветку
      const exhaust: never = code;
      void exhaust;
    }
  }
}
```

## Секреты в ошибках

Ошибки несут только фактологию запроса — поля из таблицы «Контекстные поля» выше. Гарантии:

- `message` — статическая строка класса: не содержит тело ответа, токены, статусы, query
  string (закреплено тестами: значение query и статус не попадают в текст).
- `url` — по контракту только origin + path, без query string. Конструктор переданное
  значение не обрезает: форму гарантирует библиотека при формировании контекста.
- Гарантии распространяются на поля, которые библиотека кладёт сама. `cause` — исходная
  ошибка среды (`fetch`, Node), библиотека её не формирует и содержимое не контролирует.

Чего в полях ошибок никогда не будет: тела ответа, токенов, кодов авторизации,
верификаторов, query string.

## Редактирование логов (внутренний механизм)

Функции `redactFields` и `redactHeaders` живут в `src/internal/redact.ts` и **не
экспортируются из публичного входа `src/index.ts`** — потребителю они недоступны; это
шлюз, через который значения попадают в логи и события (OBS-2): клиент, `ShikimoriAuth`
и `ShikimoriOAuth` прогоняют через него все поля логов и событий.

`redactFields(value)` возвращает копию с затёртыми секретными ключами:

- ключ нормализуется (нижний регистр, удаление `_` и `-`) и сверяется с фиксированным
  набором: `authorization`, `proxy-authorization`, `cookie`, `set-cookie`, `token`,
  `access-token`, `refresh-token`, `client-secret`, `code-verifier`, `code-challenge`,
  `state`, `password`, `api-key`, `secret` — покрывает snake/camel/kebab-формы;
  совпавшее значение заменяется на `'[REDACTED]'`;
- поле `code` в наборе не состоит — код ошибки остаётся читаемым;
- рекурсия внутрь простых объектов и массивов; глубина ограничена 10 уровнями, дальше —
  `'[Truncated]'`; циклы заменяются на `'[Circular]'`;
- `Date` превращается в ISO-строку; прочие не-простые объекты (`Map`, `Set`, экземпляры
  классов) заменяются маркером `'[Object]'`, функции — `'[Function]'`: секрет внутри
  экземпляра не должен утекать через ссылку; объект без прототипа считается простым;
- вход не мутируется; примитивы проходят как есть.

`redactHeaders(headers)` принимает `Headers` и возвращает только allowlist:
`content-type`, `content-length`, `retry-after`, `x-request-id`, `cf-ray`, `server`,
`date`. Всё прочее отбрасывается, включая `Authorization`, `Cookie`, `Set-Cookie`.

## События и логгер

Типы объявлены в `src/observability.ts` и экспортируются публично; у всех девяти типов
есть эмиттеры. Клиент (стадия 3a) эмиттит пять транспортных: `request_queued`,
`request_start`, `request_end`, `request_retry`, `rate_limited` — в том числе
`rate_limited` для 503 с `Retry-After` (D-0019); когда и с какими полями — в
[client.md](./client.md), «Наблюдаемость». В `request_end` `status: 0` означает, что
ответа не было (сетевой сбой, таймаут, прерывание). Авторизация (стадия 4,
[oauth.md](./oauth.md)): `auth_refresh_start`, `auth_refresh_end` (`ok`, `kind?`) и
`reauth_required` эмиттит `ShikimoriAuth` через свои `onEvent`/`logger`; `oauth_call`
(`grant`, `ok`, `durationMs`, `status?`, `kind?`) — `ShikimoriOAuth`, для привязанного
`client.oauth` — через приёмник клиента (D-0023). `rate_limited` при 429 публикует и
`ShikimoriOAuth` — с `retryAfterMs`, когда он известен; пауза планировщику ставится
и когда тело ответа сверх лимита (D-0027).

`ShikimoriLogger` — четыре необязательных метода `debug` / `info` / `warn` / `error`
(`(message: string, fields?: ShikimoriLogFields) => void`); отсутствующий метод — no-op.
`ShikimoriLogFields` — `Readonly<Record<string, unknown>>`; значения полей проходят шлюз
редактирования (см. раздел выше). `noopLogger` — логгер по умолчанию, все уровни молчат;
определён в `src/observability.ts` и экспортируется из публичного входа `src/index.ts`.

`ShikimoriEvent` — union только для чтения:

| `type`               | Поля                                                                                                                                  |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `request_queued`     | `callId`, `operationName?`, `priority` (`'user' \| 'interactive' \| 'background'`)                                                    |
| `request_start`      | `callId`, `attempt`, `operationName?`, `priority`, `waitedMs`, `auth` (`'anonymous' \| 'token'`)                                      |
| `request_end`        | `callId`, `attempt`, `status`, `durationMs`, `outcome` (`'ok' \| 'graphql_error' \| 'retryable' \| 'fatal'`), `code?`, `backendHint?` |
| `request_retry`      | `callId`, `attempt`, `delayMs`, `code`, `strategy` (`'backoff' \| 'rate_limit_pause' \| 'auth_refresh'`)                              |
| `rate_limited`       | `pauseMs`, `requestedMs`, `source` (`'retry_after' \| 'fallback'`), `consecutive`, `retryAfterMs?`                                    |
| `auth_refresh_start` | —                                                                                                                                     |
| `auth_refresh_end`   | `ok`, `kind?` (`OAuthErrorKind`)                                                                                                      |
| `reauth_required`    | —                                                                                                                                     |
| `oauth_call`         | `grant` (`'authorization_code' \| 'refresh_token' \| 'revoke'`), `status?`, `ok`, `durationMs`, `kind?`                               |

Секреты в события не попадают: полей для токенов, кодов авторизации и query string в
объединении нет; `code` в `request_end` / `request_retry` — код ошибки библиотеки
(`ShikimoriErrorCode`), не HTTP-статус и не секрет.

## Публичный экспорт

Из `src/index.ts` (пакетный вход):

- значения: константа `version`, классы ошибок `ShikimoriError`, `ShikimoriTransportError`,
  `ShikimoriArgumentError`, `ShikimoriDependencyError`, `ShikimoriClientClosedError`,
  `ShikimoriNetworkError`, `ShikimoriTimeoutError`, `ShikimoriRateLimitError`,
  `ShikimoriServerError`, `ShikimoriHttpError`, `ShikimoriInvalidResponseError`,
  `ShikimoriAuthError`, `ShikimoriGraphQLError`, `ShikimoriOAuthError`,
  `ShikimoriSnapshotError`, функции `systemErrorCode` и `defineDocument`,
  `StaticAuthProvider`, клиент `ShikimoriClient`, логгер `noopLogger`, планировщик
  `ShikimoriScheduler`;
- типы: `AuthProvider`, `DocumentTypeDecoration`, `TypedDocument`, `TypedDocumentLike`,
  `TypedDocumentNodeLike`, `OAuthErrorKind`, `ShikimoriErrorCode`, `ShikimoriEvent`,
  `ShikimoriLogFields`, `ShikimoriLogger`, `SnapshotErrorKind`, `SnapshotOperation`,
  `AuthRequirement`, `BackoffOptions`, `ByIdsResult`, `ErrorPolicy`, `GraphQLErrorItem`,
  `Priority`, `RateLimitOptions`, `RawResponse`, `RequestOptions`,
  `ShikimoriClientOptions`.

Не входит в публичный вход: `redactFields`, `redactHeaders`, `REDACTED`, контекстные
интерфейсы ошибок, шов таймеров (`src/internal/`), нормализация документов
(`src/graphql/document.ts`) и транспортные модули (`src/transport/`: конфигурация повторов
и лимитов, `parseRetryAfter`, `fallbackPause`, `computeBackoffDelay`).

Классы авторизации в основном входе не экспортируются — они живут в подпуте
`shikimori-client/oauth` (D-0023): `ShikimoriOAuth`, `ShikimoriAuth`, `MemoryTokenStore`,
`SHIKIMORI_SCOPES` и их типы; из авторизационного мира основной вход экспортирует только
`AuthProvider`, `StaticAuthProvider` и классы ошибок. Подробнее —
[oauth.md](./oauth.md), «Импорт».

Константы и типы снапшотов вынесены в подпут `shikimori-client/snapshots`
([snapshots.md](./snapshots.md), «Импорт»); из снапшотного мира основной вход
экспортирует только `ShikimoriSnapshotError`, `SnapshotErrorKind` и `SnapshotOperation`.
