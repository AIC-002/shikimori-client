# GraphQL-клиент

Справочник по `ShikimoriClient` (стадия 3a): создание и опции, документы и типизация
результата, `request()` / `requestRaw()`, опции вызова, авторизация через `AuthProvider`,
`errorPolicy`, ретраи, таймауты и дедлайн, `close()`, наблюдаемость. Написан по коду
`src/client.ts`, `src/types.ts`, `src/auth/provider.ts`, `src/graphql/typed-document.ts`,
`src/graphql/document.ts`, `src/transport/attempt.ts`, `src/transport/response.ts`,
`src/transport/retry.ts`, `src/scheduler/scheduler.ts`, `src/observability.ts`; примеры и
числа сверены с контрактными тестами `test/contract/client.test.ts`, юнит-тестами
`test/unit/client-validation.test.ts`, `test/unit/client-close.test.ts`,
`test/unit/events.test.ts`, `test/unit/document.test.ts` и типовыми
`test/types/documents.types.ts`.

Классы ошибок — [errors.md](./errors.md); лимиты планировщика (бюджеты, пейсинг, пауза
при 429) — [rate-limiting.md](./rate-limiting.md); helper'ы `paginate()` / `byIds()` и
скаляры-списки — [helpers.md](./helpers.md).

Границы: `ShikimoriAuth`, `ShikimoriOAuth`, PKCE, хранение токенов, свойство
`client.oauth` и события `auth_refresh_*` / `reauth_required` / `oauth_call` — стадия 4
([oauth.md](./oauth.md)); встроенные операции и обёртки —
[operations.md](./operations.md); кодогенерация в проекте потребителя —
[codegen.md](./codegen.md); прогон снапшотов — свойство `client.snapshots`
([snapshots.md](./snapshots.md)). Авторизация ниже — только через интерфейс `AuthProvider`.

## Создание клиента

```ts
import { ShikimoriClient } from 'shikimori-client';

const client = new ShikimoriClient({ userAgent: 'my-app/1.0' });
```

### Опции

| Опция               | По умолчанию                                                                 | Смысл                                                                                                                                                                                                                                                                                |
| ------------------- | ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `userAgent`         | — (обязателен)                                                               | Непустая строка (обрезается); идёт в заголовок `user-agent`. Проверяется усечённое значение: символы вне набора undici (HTAB, U+0020–U+007E, U+0080–U+00FF) — синхронный `ShikimoriArgumentError`. Значение с префиксом `Mozilla/` не отклоняется, но даёт однократный `logger.warn` |
| `baseUrl`           | `'https://shikimori.io'`                                                     | http(s)-URL; префикс пути разрешён (см. «baseUrl»)                                                                                                                                                                                                                                   |
| `graphqlEndpoint`   | `'/api/v3/titles/graphql'`                                                   | Путь эндпоинта; должен начинаться с `/` (допустим `/api/graphql`)                                                                                                                                                                                                                    |
| `auth`              | —                                                                            | `AuthProvider`; см. «Авторизация»                                                                                                                                                                                                                                                    |
| `fetch`             | глобальный `fetch`                                                           | Инъекция: тесты, прокси, обёртки                                                                                                                                                                                                                                                     |
| `scheduler`         | —                                                                            | Общий `ShikimoriScheduler`; тогда `rateLimit` игнорируется                                                                                                                                                                                                                           |
| `rateLimit`         | значения по умолчанию планировщика                                           | Опции собственного планировщика клиента (см. [rate-limiting.md](./rate-limiting.md))                                                                                                                                                                                                 |
| `allowInsecureHttp` | `false`                                                                      | Opt-in для `http:` вне loopback                                                                                                                                                                                                                                                      |
| `timeoutMs`         | `30_000`                                                                     | На попытку                                                                                                                                                                                                                                                                           |
| `retries`           | `3`                                                                          | Повторы после первой попытки                                                                                                                                                                                                                                                         |
| `backoff`           | `initialMs: 500`, `multiplier: 2`, `maxDelayMs: 8_000`, `jitter: 'additive'` | Задержки повторов (см. «Backoff»)                                                                                                                                                                                                                                                    |
| `logger`            | `noopLogger`                                                                 | Молчаливый логгер                                                                                                                                                                                                                                                                    |
| `onEvent`           | —                                                                            | Типизированные события; см. «Наблюдаемость»                                                                                                                                                                                                                                          |
| `unrefTimers`       | `false`                                                                      | Планировщику клиента и сну backoff: не держать процесс таймерами пробуждения; таймауты попыток и дедлайн — всегда `unref` (см. «Ретраи, таймауты, дедлайн»)                                                                                                                          |
| `random`            | `Math.random`                                                                | Источник случайности backoff (для тестов)                                                                                                                                                                                                                                            |

### Валидация

Конструктор — единственное место синхронного выброса: все нарушения —
`ShikimoriArgumentError` (`code: 'invalid_argument'`) прямо при создании:

- `userAgent` — не строка, пустой/из одних пробелов либо (по усечённому значению) с
  символами вне набора undici — HTAB, U+0020–U+007E, U+0080–U+00FF;
- `baseUrl` — не разбирается как URL, схема не `http:`/`https:`, либо `http:` вне loopback
  (`localhost`, `127.0.0.1`, `::1`) без `allowInsecureHttp: true`;
- `graphqlEndpoint` — не строка либо не начинается с `/`;
- `timeoutMs` — не конечное число или ≤ 0; `retries` — не целое или < 0;
- `backoff` — `initialMs` / `multiplier` / `maxDelayMs` не конечные или ≤ 0, `jitter` не
  среди `'additive' | 'full' | 'none'`;
- `fetch` задан и не функция;
- `rateLimit` — проверяет конструктор планировщика (см. [rate-limiting.md](./rate-limiting.md)).

Объект опций замораживается мелко (`Object.freeze(options)`; вложенные `backoff` /
`rateLimit` — нет). Аргументы вызовов (`request()` / `requestRaw()`) валидируются
асинхронно — rejected promise с `ShikimoriArgumentError`.

### baseUrl

`baseUrl` — свойство с геттером и сеттером. Нормализация одинакова в конструкторе, в
сеттере и в `RequestOptions.baseUrl`: origin + path, завершающие `/` отбрасываются,
префикс пути сохраняется. URL запроса — `baseUrl + graphqlEndpoint`.

```ts
client.baseUrl = 'https://mirror.example.com/base/'; // → 'https://mirror.example.com/base'
client.baseUrl = 'ftp://mirror.example.com'; // ShikimoriArgumentError
```

Значение читается при старте вызова: смена сеттером не влияет на уже начатый вызов.
`http:` для loopback-хостов (`localhost`, `127.0.0.1`, `::1` — обе формы IPv6) разрешён
без opt-in и без предупреждения; для остальных хостов требуется `allowInsecureHttp: true`,
заданный при конструировании, иначе — `ShikimoriArgumentError`. Opt-in сопровождается
однократным `logger.warn` за жизнь клиента.

## Планировщик

`client.scheduler` — `ShikimoriScheduler`, через который проходит каждый старт HTTP-запроса.
Без опции `scheduler` клиент создаёт свой из `rateLimit`; с опцией — использует переданный
(тогда `rateLimit` игнорируется) и не закрывает его в своём `close()` — это делает владелец.
Бюджет лимитов общий на IP, поэтому один планировщик можно разделить между несколькими
клиентами; механика — [rate-limiting.md](./rate-limiting.md).

## client.oauth

`client.oauth` — привязанный к клиенту `ShikimoriOAuth` (свойство только для чтения,
создаётся в конструкторе): тот же планировщик, `fetch` и `userAgent`; `baseUrl` читается на
каждом вызове — смена сеттером видна следующему OAuth-вызову; события `oauth_call` и
`rate_limited` (при 429) идут через приёмник клиента. OAuth-вызовы по `http:` вне loopback
отклоняются всегда — даже когда сам клиент работает по `allowInsecureHttp`. Поток
авторизации, `ShikimoriAuth` и безопасность — [oauth.md](./oauth.md).

## client.snapshots

`client.snapshots` — привязанная к клиенту подгруппа снапшотов (свойство только для
чтения, создаётся в конструкторе): `anime(ids, options)` выгружает тайтлы в папку — по
файлу `<id>.shiki` на тайтл и манифест с контрольными суммами;
`franchise(slug, options)` выгружает всех участников франшизы в один файл
`franchise-<slug>.shiki` (вне манифеста); `archive(dir, options?)` упаковывает готовую
папку в архив `.tar.gz` — без запросов к серверу, папка не меняется. Запросы `anime()` и
`franchise()` идут через самого клиента — тот же планировщик и лимиты, ретраи, события
`request_*`; записи на диск в остальном клиенте нет. Поведение прогона, файл франшизы,
архив, форматы файлов и ошибки — [snapshots.md](./snapshots.md).

```ts
const result = await client.snapshots.anime([1, 5114], {
  dir: 'snapshots/anime', // создаётся рекурсивно
  projection: 'details',
});
result.counts; // { written: 2, unchanged: 0, failed: 0, missing: 0, skipped: 0 }
```

## Документы

Документ — union `TypedDocument<TResult, TVariables>` из трёх форм:

- `string` — результат типизируется как `Record<string, unknown>`;
- строкоподобный объект (`TypedDocumentLike`): `defineDocument()` или `TypedDocumentString`
  из `@graphql-codegen` (совместим структурно, по `__apiType`; кодогенерация потребителя —
  [codegen.md](./codegen.md), встроенные документы — [operations.md](./operations.md));
- `DocumentNode` из пакета `graphql` (`TypedDocumentNodeLike`).

### defineDocument

`defineDocument<TResult, TVariables>()` типизирует строковый документ без кодогенерации.
Это утверждение, а не проверка: соответствие строки заявленным типам не контролируется.

```ts
import { defineDocument } from 'shikimori-client';

interface AnimesResult {
  animes: { id: string; name: string }[];
}
interface AnimesVariables {
  ids: string;
  limit?: number | undefined;
}

const animesDoc = defineDocument<AnimesResult, AnimesVariables>(
  'query Animes($ids: String!) { animes(ids: $ids) { id name } }',
);

const data: AnimesResult = await client.request(animesDoc, { ids: '5114' });
```

Для документов без переменных второй генерик по умолчанию `Record<string, never>` — такой
документ вызывается без аргумента переменных.

### DocumentNode и пакет graphql

`DocumentNode` печатается через ленивый `import('graphql')` в момент вызова. Если
опциональный peer `graphql` (`^16 || ^17`) не установлен — `ShikimoriDependencyError`
(`code: 'dependency_missing'`) до любого I/O. Строковые документы и `defineDocument` пакет
не требуют: поведение одинаково при установленном и отсутствующем `graphql`.

```ts
import { parse } from 'graphql'; // опциональный peer

const node = parse('query NodeQ { animes { id } }');
await client.request(node);
```

### Сканер и выбор операции

Тип и имя операции в строковом документе (и в напечатанном `DocumentNode`) определяет
мини-сканер, без полного GraphQL-парсера: ключевые слова внутри строк, комментариев `#` и
блочных литералов `"""…"""` операциями не считаются; фрагменты пропускаются; анонимная
форма `{ … }` — `query` без имени.

- одна операция — выбирается она; её имя (если есть) идёт в `operationName` тела запроса;
- несколько операций — обязателен `RequestOptions.operationName`; без него —
  `ShikimoriArgumentError`;
- `operationName` не указывает на существующую операцию — `ShikimoriArgumentError`;
- выбранная операция — `subscription` — `ShikimoriArgumentError` (клиент только для чтения);
- пустой документ (в том числе из одних пробелов) — `ShikimoriArgumentError`.

Все эти ошибки аргументов приходят как rejected promise (API-4) до любого сетевого I/O.

Тело запроса — `JSON.stringify({ query, variables, operationName })`; `undefined`-поля
опускаются: без переменных поля `variables` в теле нет. Найденный сканером `mutation`
отключает ретраи (см. «Ретраи, таймауты, дедлайн»).

## request() и requestRaw()

Запрос — POST на `baseUrl + graphqlEndpoint` с `redirect: 'manual'`: 3xx не прослеживаются
(ошибка `unexpected_redirect`).

```ts
// типизированный документ с переменными: Promise<AnimesResult>
const result = await client.request(animesDoc, { ids: '5114' });

// типизированный документ без переменных
const noVars = defineDocument<{ genres: { id: string }[] }>('query Genres { genres { id } }');
const genres = await client.request(noVars);

// строковый документ: Promise<Record<string, unknown>>
const named = await client.request(
  'query Named($ids: String!) { animes(ids: $ids) { id } }',
  { ids: '5114' },
  { operationName: 'Named', headers: { 'x-custom': 'custom-value' } },
);
```

Стиль результата — выброс: на транспортную или GraphQL-ошибку бросается типизированный
подкласс `ShikimoriError` (все классы и их поля — [errors.md](./errors.md)).

Строковая перегрузка объявлена первой (D-0020): `string` входит в объединение
`TypedDocument`, и при ином порядке универсальная перегрузка затенила бы её — неаннотированный
строковый вызов выводился бы как `unknown`, а не `Record<string, unknown>`. Тип зафиксирован
типовым тестом.

Поверх `request()` построены helper'ы `paginate()` и `byIds()` —
[helpers.md](./helpers.md).

### requestRaw()

`requestRaw()` возвращает ответ «как есть» — `RawResponse<TResult>`; на GraphQL-ошибках не
бросает и от `errorPolicy` не зависит (опцию можно передать — она игнорируется):

| Поле       | Тип                                   | Смысл                                  |
| ---------- | ------------------------------------- | -------------------------------------- |
| `data`     | `TResult \| null`                     | `data` GraphQL-ответа, `null` если нет |
| `errors`   | `readonly GraphQLErrorItem[] \| null` | Массив `errors` или `null`             |
| `status`   | `number`                              | HTTP-статус ответа                     |
| `headers`  | `Headers`                             | Заголовки ответа                       |
| `attempts` | `number`                              | Число потраченных попыток              |

```ts
const raw = await client.requestRaw('{ a }', {}, { errorPolicy: 'none' });
// raw.data — частичные данные; raw.errors — одна ошибка; raw.attempts === 1
```

Аргумент переменных обязателен (для документа без переменных передайте `{}`); для
строкового документа результат — `RawResponse<unknown>`, при желании уточняется генериками
`requestRaw<TResult, TVariables>(…)`.

### errorPolicy

Политика GraphQL-ошибок `request()`:

- `'none'` (по умолчанию) — любая GraphQL-ошибка бросает `ShikimoriGraphQLError`; при
  частичных данных исполненная часть лежит в `.data`;
- `'all'` — `request()` возвращает `data`, если оно не `null`, иначе бросает ту же ошибку.

```ts
const data = await client.request('{ a }', {}, { errorPolicy: 'all' }); // частичные данные как результат
```

## Опции вызова

| Опция           | По умолчанию      | Смысл                                                                                                                                                                                                                                                                                                                                                 |
| --------------- | ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `signal`        | —                 | Прерывание вызывающим: в очереди — ноль стартов; в полёте `signal.reason` пробрасывается как есть, без обёртки и ретрая                                                                                                                                                                                                                               |
| `priority`      | `'interactive'`   | `'user' > 'interactive' > 'background'`                                                                                                                                                                                                                                                                                                               |
| `baseUrl`       | `baseUrl` клиента | Переопределение на один запрос; та же нормализация и валидация                                                                                                                                                                                                                                                                                        |
| `timeoutMs`     | из клиента        | На попытку                                                                                                                                                                                                                                                                                                                                            |
| `retries`       | из клиента        | Повторы после первой попытки                                                                                                                                                                                                                                                                                                                          |
| `deadlineMs`    | —                 | Лимит на весь вызов; см. «Дедлайн вызова»                                                                                                                                                                                                                                                                                                             |
| `errorPolicy`   | `'none'`          | См. «errorPolicy»                                                                                                                                                                                                                                                                                                                                     |
| `auth`          | `'auto'`          | `'required'` — `ShikimoriAuthError` до I/O, если токена нет; см. «Авторизация»                                                                                                                                                                                                                                                                        |
| `headers`       | —                 | Доп. заголовки запроса. `user-agent` и `authorization` переопределить нельзя (без учёта регистра); имя — HTTP-token (RFC 9110 `tchar`), значение — набор undici (HTAB, U+0020–U+007E, U+0080–U+00FF; TAB разрешён), `headers` не объектом — всё это `ShikimoriArgumentError` до I/O; остальные (`accept`, `content-type`, свои) перекрывают дефолтные |
| `operationName` | —                 | Выбор операции в многооперационном документе; также идёт в тело запроса                                                                                                                                                                                                                                                                               |

Невалидные `timeoutMs` / `retries` / `deadlineMs` / `headers` / `baseUrl` — rejected
promise с `ShikimoriArgumentError`.

## Авторизация

Источник токена — интерфейс `AuthProvider`:

```ts
interface AuthProvider {
  getAccessToken(options?: { signal?: AbortSignal }): Promise<string | null>; // null — анонимно
  readonly currentAccessToken: string | null; // без I/O
  refresh?(options?: { signal?: AbortSignal }): Promise<string>; // не больше одного раза на запрос после 401
}
```

Готовая реализация — `StaticAuthProvider`: токен без обновления, подходит для ключей API и
тестов.

```ts
import { StaticAuthProvider } from 'shikimori-client';

const client = new ShikimoriClient({
  userAgent: 'my-app/1.0',
  auth: new StaticAuthProvider('<access token>'),
});
```

`client.auth` — устанавливаемое поле: провайдера можно задать или заменить и после
конструирования. Клиент вызывает `getAccessToken()` и `refresh()` без аргументов —
параметр `signal` интерфейса рассчитан на собственные реализации провайдера (например,
проактивный refresh внутри `getAccessToken`).

Порядок в цикле запроса:

1. Токен запрашивается до занятия слота планировщика: собственный refresh провайдера
   внутри `getAccessToken` занимает свой слот `user`, и токен свеж на момент старта.
2. `token === null` — запрос анонимный, заголовок `Authorization` не ставится.
3. `auth: 'required'` без провайдера или токена — `ShikimoriAuthError`
   (`reauthRequired: true`) до любого I/O.
4. Токен с недопустимым форматом (не `b64token` RFC 6750 — например, с CR/LF из чужого
   хранилища — или длиннее 8192 символов) отклоняется до любого I/O: `ShikimoriAuthError`
   (`reauthRequired: true`), без `cause` — значение не попадает ни в заголовок, ни в
   диагностику отказа.

Готовый OAuth-провайдер — `ShikimoriAuth` (подпуть `shikimori-client/oauth`): состояния,
single-flight refresh, хранилище токенов — [oauth.md](./oauth.md).

### 401 и обновление токена

Ответ 401 повторяется без расхода бюджета `retries`; таких повторов не больше двух на
вызов (итого не больше `retries + 3` попыток). 401 окончателен (`ShikimoriAuthError`), если:

- провайдера нет;
- запрос был анонимным (`token === null`);
- у провайдера нет метода `refresh`;
- два повтора после 401 уже израсходованы.

Иначе:

- `token !== auth.currentAccessToken` — токен уже ротирован параллельным запросом: повтор
  без вызова `refresh`;
- иначе `await auth.refresh()`; его ошибки пробрасываются как есть, без ретрая; затем повтор.

На окончательном 401 `reauthRequired` равен `true`, если провайдер выставил статус
`reauth_required` (поле `ShikimoriAuth`, стадия 4; прочие провайдеры проверяются
структурно и обычно его не имеют).

## Ретраи, таймауты, дедлайн

### Что ретраится

| Исход                                                            | Ошибка                                       | Ретрай                                  |
| ---------------------------------------------------------------- | -------------------------------------------- | --------------------------------------- |
| `fetch` отверг (соединение, DNS, TLS), обрыв тела при чтении     | `ShikimoriNetworkError`                      | да, с backoff                           |
| Таймаут попытки (заголовки или тело)                             | `ShikimoriTimeoutError`                      | да, с backoff                           |
| HTTP 5xx, включая HTML-заглушки Cloudflare                       | `ShikimoriServerError`                       | да, с backoff                           |
| HTTP 429                                                         | `ShikimoriRateLimitError`                    | да, после глобальной паузы планировщика |
| HTTP 503 + `Retry-After`                                         | —                                            | глобальная пауза, затем как обычный 5xx |
| HTTP 401 при провайдере с `refresh`                              | —                                            | refresh + повтор, бюджет не расходуется |
| GraphQL-ошибки (валидация, коэрсация, резолвер, глубина, бюджет) | `ShikimoriGraphQLError`                      | нет                                     |
| HTTP 4xx кроме 401/429 (включая 403 `forbidden`)                 | `ShikimoriHttpError`                         | нет                                     |
| HTTP 3xx (не проследован)                                        | `ShikimoriHttpError` / `unexpected_redirect` | нет                                     |
| 2xx с телом не-JSON                                              | `ShikimoriInvalidResponseError`              | нет                                     |
| Прерывание вызывающим                                            | `signal.reason` как есть                     | нет                                     |
| Документ-мутация (5xx, сеть, 429)                                | тот же класс, `attempts: 1`                  | нет                                     |

`retries` — число повторов после первой попытки: с дефолтом `retries: 3` — до 4 попыток,
у ошибки `attempts: 4`. Повторы после 401 этот бюджет не расходуют (см. «Авторизация»).

Мутация не ретраится: на 5xx, сетевой ошибке и 429 ошибка бросается немедленно. При этом
429 на мутацию всё равно ставит глобальную паузу планировщика — для остальных запросов.

Любой полученный ответ, кроме 429, сбрасывает счётчик подряд идущих 429 планировщика;
транспортная ошибка (ответа не было) — не сбрасывает.

### Таймаут попытки

`timeoutMs` ограничивает каждую попытку: и ожидание заголовков, и чтение тела — под одним
сигналом. Реализован отменяемым таймером (`AbortSignal.timeout` не используется — его
нельзя снять). Ошибка — `ShikimoriTimeoutError` (`retryable: true`). Таймер таймаута —
всегда `unref`: попытка без ответа не держит event loop (D-0020).

### Дедлайн вызова

`deadlineMs` ограничивает весь вызов: очередь планировщика, его паузу, backoff и полёт. По
истечении — `ShikimoriTimeoutError` независимо от состояния. Таймер дедлайна — тоже всегда
`unref` (D-0020):

```ts
await client.request('{ a }', {}, { deadlineMs: 100 }); // ShikimoriTimeoutError
```

### Backoff

Задержка повтора с нумерованным с нуля индексом `n`:
`min(initialMs × multiplier^n + jitter, maxDelayMs)`, где jitter:

- `'additive'` (по умолчанию) — к базе прибавляется `U[0, base)`;
- `'full'` — вся задержка равномерна на `U[0, base)`;
- `'none'` — без случайности.

Дефолты `500 / 2 / 8_000`: с `retries: 3` суммарное ожидание — не больше 7 с. Источник
случайности — опция `random` клиента. Сон backoff — таймер прогресса запроса: по умолчанию
держит event loop (`ref`), при `unrefTimers: true` — `unref` (D-0020).

### 429 и Retry-After

`Retry-After` разбирается в «сырую» задержку: целые секунды → × 1000, HTTP-date →
date − now; невалидное значение и прошедшая дата при разборе отбрасываются, `0` планировщик
трактует как отсутствие значения — во всех этих случаях действует fallback-эскалация.
Дальше действует планировщик: запас 500 мс и потолок `maxPauseMs` добавляет только он
(см. [rate-limiting.md](./rate-limiting.md)). Пауза — глобальная для всего планировщика;
повтор идёт без backoff — `acquire()` сам ждёт конца паузы.

Без ретрая — `ShikimoriRateLimitError`, у которого `retryAfterMs` равен требуемой паузе
(`requestedMs` — с запасом 500 мс, до обрезки потолком), — если:

- требуемая пауза выше `maxPauseMs`;
- документ — мутация;
- бюджет `retries` исчерпан.

Без заголовка — fallback-эскалация планировщика:
`pauseMs × pauseEscalation^(consecutive − 1)` (по умолчанию 10 с → 20 с → 40 с, потолок 60 с).

503 с `Retry-After` ставит ту же глобальную паузу, затем ответ обрабатывается как обычный
5xx; пауза, обрезанная потолком, — `ShikimoriServerError` с `retryAfterMs` без ретрая.

### Ошибки чтения тела

Обрыв соединения при чтении тела (reset, обрыв сокета посреди тела) — `ShikimoriNetworkError`
(ретраится); синтаксическая ошибка `JSON.parse` на полностью прочитанном теле —
`ShikimoriInvalidResponseError` (не ретраится).

Нюанс усечённого gzip (D-0020): undici в Node 24 при целом HTTP-фрейминге молча дочитывает
усечённый gzip до частичного текста, и попытка классифицируется по итогу разбора — то есть
как `invalid_response`, без ретрая. Как обрыв чтения (`network_error`, ретрай) усечённый
gzip проявляется вместе с обрывом сокета; реальное усечение соединения рвёт и фрейминг.

## close() и Symbol.asyncDispose

```ts
await client.close(closeOptions?: { abortInFlight?: boolean }): Promise<void>;
```

- `close()` переводит клиент в состояние «закрыт»: новые `request()` / `requestRaw()`
  отклоняются `ShikimoriClientClosedError`;
- запросы клиента в очереди планировщика, в его паузе и в backoff отклоняются той же
  ошибкой (через внутренний сигнал);
- начатые HTTP-попытки не прерываются, кроме `abortInFlight: true` — тогда их причина тоже
  `ShikimoriClientClosedError`;
- начатый прогон снапшотов (`anime()` или `franchise()`) отклоняется
  `ShikimoriClientClosedError` после текущего запроса: `anime()` перед отклонением
  дозаписывает манифест папки по факту, `franchise()` файл на диск не пишет
  ([snapshots.md](./snapshots.md), «Как идёт прогон» и «Снапшот франшизы»);
- возвращаемый promise завершается, когда все вызовы клиента закончились;
- закрывается только собственный планировщик клиента; инжектированный не трогается;
- `[Symbol.asyncDispose]()` вызывает `close()` — клиент пригоден для `await using`.

```ts
await client.close(); // начатые попытки дорабатывают
await client.close({ abortInFlight: true }); // начатые попытки прерываются тоже
```

## Наблюдаемость

### logger

Клиент пишет предупреждения однократно и одну ошибку:

| Уровень | Когда                                                                                  | Поля               |
| ------- | -------------------------------------------------------------------------------------- | ------------------ |
| `warn`  | `http:`-baseUrl вне loopback при `allowInsecureHttp: true` — один раз за жизнь клиента | `baseUrl` (origin) |
| `warn`  | `userAgent` начинается с `Mozilla/` — один раз при конструировании                     | `userAgent`        |
| `error` | Слушатель `onEvent` бросил исключение — на каждом таком событии                        | `error` (message)  |

Поля проходят через шлюз редактирования `redactFields` (см.
[errors.md](./errors.md), «Редактирование логов»). Отсутствующие методы логгера — no-op;
по умолчанию — `noopLogger`.

### События (onEvent)

Клиент эмитит пять типов событий; `callId` (`'c1'`, `'c2'`, …) связывает события одного
вызова:

| `type`           | Когда                                   | Поля                                                                                                                               |
| ---------------- | --------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| `request_queued` | Вызов прошёл валидацию, встал в очередь | `callId`, `operationName?`, `priority`                                                                                             |
| `request_start`  | Слот старта получен, начинается fetch   | `callId`, `attempt` (с 1), `operationName?`, `priority`, `waitedMs` (ожидание в очереди), `auth` (`'anonymous' \| 'token'`)        |
| `request_end`    | Попытка закончилась                     | `callId`, `attempt`, `status` (`0` — ответа не было), `durationMs`, `outcome`, `code?`, `backendHint?`                             |
| `request_retry`  | Назначен повтор                         | `callId`, `attempt`, `delayMs`, `code`, `strategy`                                                                                 |
| `rate_limited`   | 429 или 503 с `Retry-After`             | `pauseMs` (фактическая пауза), `requestedMs` (до обрезки потолком), `source`, `consecutive`, `retryAfterMs?` (сырое, из заголовка) |

`outcome`: `'ok'` — 2xx с данными; `'graphql_error'` — в ответе GraphQL-ошибки;
`'retryable'` — попытка кончилась ретраебельным исходом (сеть, таймаут, 5xx, 429, 401 с
обновлением); `'fatal'` — окончательный провал, включая прерывание (`status: 0`).

`code` в `request_end` / `request_retry` — код ошибки библиотеки (`ShikimoriErrorCode`), не
HTTP-статус. `backendHint` — `'django' | 'native' | null` из cookie `ab_test`; диагностика,
не контракт.

`strategy` в `request_retry`: `'backoff'` — после 5xx/сети/таймаута (`delayMs` — задержка
backoff); `'rate_limit_pause'` — после 429 (`delayMs` — фактическая пауза планировщика);
`'auth_refresh'` — повтор после 401 (`delayMs: 0`).

События `auth_refresh_start`, `auth_refresh_end` и `reauth_required` клиент не эмитит — их
источник `ShikimoriAuth`; `oauth_call` и `rate_limited` при 429 проходят через приёмник
клиента, когда вызов идёт через `client.oauth` ([oauth.md](./oauth.md), «Маршрут событий»).

Исключение в слушателе `onEvent` не роняет запрос: оно уходит в `logger.error`, события
продолжаются. Типовая последовательность при одном ретрае (из тестов):

```
request_queued → request_start → request_end (retryable) → request_retry → request_start → request_end (ok)
```

```ts
const events: ShikimoriEvent[] = [];
const client = new ShikimoriClient({
  userAgent: 'my-app/1.0',
  onEvent: (event) => events.push(event),
});
```

### Секреты

В событиях нет токенов, кодов авторизации и query string: таких полей в объединении нет
вообще; `request_start.auth` сообщает только факт — `'anonymous' | 'token'`. Тот же шлюз
`redactFields` покрывает поля `logger`.

## Поведение без установленного graphql

| Форма документа                                               | Без пакета `graphql`                                                    |
| ------------------------------------------------------------- | ----------------------------------------------------------------------- |
| `string`, `defineDocument()`, `TypedDocumentString` (codegen) | Работает: текст читается напрямую или через `toString()`                |
| `DocumentNode`                                                | `ShikimoriDependencyError` (`code: 'dependency_missing'`) до любого I/O |

`graphql` — опциональный peer (`^16 || ^17`): нужен только для печати `DocumentNode` и для
собственного `parse` потребителя.
