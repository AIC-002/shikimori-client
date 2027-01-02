# shikimori-client — спецификация GraphQL-клиента для API Шикимори

| | |
|---|---|
| Версия документа | 0.4.1 — расширена: проекция `characters` и файл франшизы в подгруппе снапшотов |
| Дата | 2027-01-02 |
| Статус | Одобрена 2026-12-30. Реализация начинается после независимого обзора; изменения — через журнал (приложение D). 0.4.0 внесена по поручению владельца 2027-01-02 (изменения по D-0041); 0.4.1 внесена 2027-01-02 (изменения по D-0042) |
| Пакет | `shikimori-client` (имя свободно в npm на 2026-12-30) |
| Платформа | Node.js 24 (Maintenance LTS) и 26 (Active LTS); TypeScript 6.0.x |
| Область | Чтение через GraphQL: `POST /api/v3/titles/graphql` + эндпоинты OAuth 2.0, нужные для авторизации; помимо GraphQL — опциональная подгруппа экспорта снапшотов на локальный диск (`client.snapshots`, подпуть `./snapshots`); ядро клиента остаётся «только чтение» и без побочных эффектов |

**Пометки о происхождении фактов** (действуют по всему документу):

- `[проба]` — наблюдено живым запросом к `https://shikimori.io` 2026-12-30;
- `[проба 2026-12-31]` — наблюдено живым запросом при живой проверке L1–L5 2026-12-31 (клиент из тарболла, UA `shikimori-client-live-check`);
- `[эксперимент]` — проверено локально: Node 24.21.0, TS 6.0.3, `@graphql-codegen/cli` 8.0.1, `@graphql-codegen/client-preset` 7.0.1;
- `[доки]` — цитата из официальной документации Shikimori (`/developers`, `/oauth`);
- `[исходники]` — из архивного Rails-репозитория `shikimori/shikimori` (последний коммит 2025-02-02; актуальность для продакшена не гарантируется);
- `[SDL]` — из опубликованной схемы `/api/doc/graphql/schema.graphql`;
- `[потребитель]` — из практики проекта `anime-media-center` (документ `docs/reality-checks/shikimori-api.md`, код текущего клиента);
- `[предположение]` — не подтверждено.

Нормативные слова: **должен** (обязательно), **не должен** (запрещено), **может** (опционально), **рекомендуется**.

## Содержание

1. [Резюме](#1-резюме)
2. [Назначение и границы](#2-назначение-и-границы)
3. [Факты об API Шикимори: baseline для проектирования](#3-факты-об-api-шикимори-baseline-для-проектирования)
4. [Правила проекта: современный Node.js-клиент](#4-правила-проекта-современный-nodejs-клиент)
5. [Архитектура клиента и требования](#5-архитектура-клиента-и-требования)
6. [Матрица тестирования и критерии приёмки](#6-матрица-тестирования-и-критерии-приёмки)
7. [План реализации по стадиям](#7-план-реализации-по-стадиям)
8. [Риски и меры](#8-риски-и-меры)
9. [Принятые решения и отклонённые альтернативы](#9-принятые-решения-и-отклонённые-альтернативы)
10. [Открытые вопросы владельцу](#10-открытые-вопросы-владельцу)
11. [Приложения](#11-приложения)

---

## 1. Резюме

Строится npm-библиотека `shikimori-client` — типизированный GraphQL-клиент для Шикимори на Node.js 24/26 и TypeScript. Библиотека **без обязательных runtime-зависимостей**, ESM-only, с типизированными документами из кодогенерации по зафиксированному снимку схемы.

Помимо чтения, пакет содержит опциональную подгруппу `client.snapshots` (подпуть `./snapshots`) — экспорт снапшотов аниме на локальный диск: файлы `<id>.shiki`, манифест `manifest.json` и архив `.tar.gz`. Это единственное место пакета с записью; ядро клиента остаётся «только чтение» и без побочных эффектов.

Десять решений, которые определяют проект:

1. **Только чтение через GraphQL.** Схема Шикимори содержит 9 полей `Query`, а `Mutation` — заглушка генератора (`testField`); подписок нет `[SDL]`. Запись списков (`user_rates`) в GraphQL недоступна — см. [§2](#2-назначение-и-границы).
2. **Ноль обязательных runtime-зависимостей.** Транспорт — встроенный `fetch`; `graphql` — опциональный peer только для печати `DocumentNode` через ленивый `import()`.
3. **ESM-only + `require(esm)`.** CJS-потребитель на Node ≥ 24 (например, NestJS-backend потребителя) импортирует пакет статическим `import` без ошибок типов и без dual-сборки `[эксперимент]`.
4. **Бюджет лимитов общий на IP — один планировщик на все запросы.** Каждый старт HTTP-запроса — включая OAuth и повторы — проходит через очередь с приоритетами и двумя скользящими окнами (5 rps / 90 rpm с запасом); ответ 429 ставит глобальную паузу.
5. **Только таймеры, без чтения часов.** Планировщик и backoff живут на `setTimeout`/`clearTimeout`, поэтому шаг системных часов назад не замораживает запросы, а тесты детерминированы через `mock.timers`.
6. **Типизированные ошибки вместо выдуманных данных.** Анонимный ответ (`userRates: []`, `currentUser: null`) неотличим от пустого результата, поэтому приватные операции требуют токен до любого I/O.
7. **Мягкий разбор ответов, классификация по устойчивым признакам.** За эндпоинтом в A/B стоят две реализации бэкенда с разными телами `errors` `[проба]`; клиент опирается только на HTTP-статус и наличие ключа `data`.
8. **OAuth 2.0 + PKCE S256 и single-flight refresh.** Refresh-токен ротируется; для конфиденциальных клиентов документировано окно восстановления 30 с `[доки]`.
9. **Снимок SDL — источник истины.** Живой эндпоинт не используется ни при сборке, ни при импорте. Конфиг кодогенерации проверен на реальном codegen `[эксперимент]`.
10. **Правила проекта фиксируются сразу:** Node 24/26, только стабильные API платформы, `erasableSyntaxOnly`, `node:test`, ESLint + Prettier, CI-матрица 24 × 26, гигиена цепочки поставок.

---

## 2. Назначение и границы

### 2.1 Цель

Дать потребителям на Node.js (первый из них — backend проекта `anime-media-center`: NestJS 11, CJS-пакеты на TS `module: nodenext`, Node ≥ 24) единый, надёжный и типизированный способ:

- читать каталог Шикимори (аниме, манга, персонажи, люди, жанры, конкурсы, пользователи) через GraphQL;
- читать данные, требующие авторизации (текущий пользователь, его список `userRates`, `userRate` на тайтле);
- проходить OAuth 2.0 (публичный и конфиденциальный клиент), хранить и обновлять токены;
- укладываться в лимиты API и переживать нестабильность сети/зеркал без ручного написания ретраев.

### 2.2 В области

| Область | Комментарий |
|---|---|
| GraphQL-запросы к `POST {base}/api/v3/titles/graphql` | Единственный документированный GraphQL-эндпоинт `[доки]` |
| Легаси-алиас `POST {base}/api/graphql` | Та же схема `[проба]`; поддерживается через опцию `graphqlEndpoint` |
| OAuth 2.0: `/oauth/authorize`, `/oauth/token`, `/oauth/revoke` | Обязательная часть авторизации GraphQL; REST-методы не входят |
| Типизированные документы, встроенный набор операций, helper'ы пагинации и батчей | Через кодогенерацию по снимку SDL |
| Планировщик лимитов, ретраи, таймауты, типизированные ошибки, наблюдаемость | Ядро клиента |
| Опциональная подгруппа экспорта снапшотов на локальный диск (`client.snapshots`) | Файлы `<id>.shiki`, `manifest.json`, архив `.tar.gz`; запись — только по явному вызову потребителя (§5.14) |

### 2.3 Вне области

| Что | Почему | Что вместо |
|---|---|---|
| REST API (`/api/v2/*`, `/api/v3/titles/*`) | Требование «только GraphQL» | Потребитель вызывает REST сам отдельным клиентом |
| **Запись списков пользователя (`user_rates`)** | В GraphQL нет мутаций; запись есть только в REST `/api/v2/user_rates` | Решение Q1: строго GraphQL, только чтение; запись остаётся в потребителе |
| Кэширование ответов, дедупликация in-flight запросов | Сервер отдаёт `Cache-Control: private, no-store` `[проба]`; кэш — политика потребителя. Явный экспорт снапшотов по вызову потребителя (§5.14) — инструмент, а не кэш: правило не отменяет | Точка расширения: инъекция `fetch` |
| Subscriptions | На сервере их нет `[SDL][проба]` | — |
| Батч запросов (JSON-массив) | Сервер отвечает `Invalid GraphQL payload` `[проба]` | — |
| Persisted queries | Не документировано | — |
| Координация лимитов между процессами | Требует внешнего хранилища | Документировать: планировщик по умолчанию один на клиента и может быть общим для нескольких клиентов и base URL; серверный лимит — на IP, поэтому при работе с несколькими base URL (например, v3 и легаси-алиас) нужно передавать один и тот же планировщик |
| Deno, Bun, браузеры, Node < 24 | Требование «Node 24, 26» | — |
| Условные запросы (`ETag`/`If-None-Match`/304) | Не документировано, в GraphQL не наблюдается | Не полагаться |

### 2.4 Допущения о потребителе

- Потребитель работает на Node ≥ 24 и TypeScript ≥ 5.8 с `module`/`moduleResolution: nodenext` (проверено на TS 6.0.3 `[эксперимент]`).
- Потребитель сам решает, где хранить токены (у `anime-media-center` — зашифрованная запись в PostgreSQL); библиотека даёт только интерфейс `TokenStore` и in-memory реализацию.

---

## 3. Факты об API Шикимори: baseline для проектирования

Этот раздел — зафиксированная картина на 2026-12-30. На неё опираются все проектные решения; при изменении фактов обновляется сначала этот раздел.

### 3.1 Домены и инфраструктура

| Факт | Источник |
|---|---|
| Канонический домен — `https://shikimori.io`; `shikimori.one` отдаёт 301 на `.io`; `shikimori.me` — 522. Домен `.one` заблокирован РКН в сети заказчика (с 01.2026) | `[потребитель]`, официальный анонс на форуме (04.2026) |
| Перед API — Cloudflare (`Server: cloudflare`) | `[проба]` |
| v3 обслуживает Django-приложение (`csrf-param: csrfmiddlewaretoken`); за эндпоинтом идёт A/B двух реализаций — cookie `ab_test=django` или `ab_test=native`, `ab_profile=django` | `[проба]` |
| Две реализации дают **разные тела `errors`** (см. 3.4) | `[проба]` |
| Публичного changelog API нет. Rails-репозиторий архивирован 2025-02-02; исходники Django/native закрыты | `[исходники]` |

### 3.2 Эндпоинты

| Эндпоинт | Метод | Назначение | Источник |
|---|---|---|---|
| `/api/v3/titles/graphql` | `POST` | GraphQL каталога (документирован). `GET` → `405`, `Allow: POST, OPTIONS` | `[доки][проба]` |
| `/api/graphql` | `POST` | Легаси-алиас: идентичная схема (проверено интроспекцией). Отдаёт `X-Request-Id`. В доках не упомянут, deprecation не объявлен | `[проба][исходники]` |
| `/api/doc/graphql` | `GET` | GraphiQL-редактор | `[доки]` |
| `/api/doc/graphql/schema.graphql` | `GET` | Публикуемая SDL (1151 строк; `text/plain`) | `[проба]` |
| `/oauth/authorize`, `/oauth/token`, `/oauth/revoke` | `GET` / `POST` / `POST` | OAuth 2.0 (сервер — Doorkeeper) | `[доки][проба]` |

Тело GraphQL-запроса: `{"query": "...", "variables": {...}?, "operationName": "..."?}`. JSON-массив (батч) → HTTP 200 `{"errors":[{"message":"Invalid GraphQL payload"}]}` `[проба]`. Интроспекция включена `[проба]` — в runtime на неё полагаться нельзя.

### 3.3 Заголовки запроса и ответа

**Запрос.** Обязателен `User-Agent`: без него Cloudflare отвечает `403`, тело `error code: 1010` (plain text) `[проба]`. Правило документации: «Передавайте название приложения в заголовке User-Agent каждого запроса. Не маскируйте клиент под браузер или чужое приложение» `[доки]`. Для особых приложений бывают персональные лимиты по UA (Anime 365: 15 rps / 270 rpm) `[исходники]`.

**Ответ v3** `[проба]`:

```
HTTP/1.1 200 OK
Content-Type: application/json
Content-Encoding: gzip            (если клиент запросил сжатие)
Cache-Control: private, no-store
Vary: Cookie, Authorization, Accept-Language, DDG-Connecting-Country, origin, CF-IPCountry
Set-Cookie: ab_test=django; Path=/; Max-Age=31536000; SameSite=Lax
Set-Cookie: ab_profile=django; Path=/; Max-Age=7776000; SameSite=Lax
Server: cloudflare
```

В ответах 200 **нет** заголовков `X-RateLimit-*` и `Retry-After`; `X-Request-Id` приходит только на легаси-алиасе `[проба]`. Клиент не должен хранить cookies (fetch в Node их не хранит).

### 3.4 Формы GraphQL-ответов и ошибок

GraphQL-ошибки всегда приходят с HTTP 200 (кроме 401). Формы различаются между реализациями бэкенда `[проба]`:

| Ситуация | Тело | Признаки |
|---|---|---|
| Успех | `{"data":{...}}` | есть `data`, нет `errors` |
| Валидация: неизвестное поле (реализация A) | `{"errors":[{"message":"Cannot query field 'nonexistent' on type 'Anime'.","locations":[{"line":1,"column":35}]}]}` | нет `data`, нет `path`, нет `extensions` |
| Валидация: неизвестное поле (реализация B) | `{"errors":[{"message":"Field 'topics' doesn't exist on type 'Query'","locations":[…],"path":["query","topics"],"extensions":{"code":"undefinedField","typeName":"Query","fieldName":"topics"}}]}` | есть `path` и `extensions` |
| Коэрсация аргумента (`limit: 0`) | `{"errors":[{"message":"PositiveInt must be a positive integer","locations":[…]}]}` | нет `data` |
| Коэрсация переменной | `{"errors":[{"message":"Variable '$n' has invalid value: PositiveInt must be a positive integer","locations":[…]}]}` | нет `data` |
| Ошибка резолвера (`ids: "abc,0,999999999"`) | `{"data":null,"errors":[{"message":"Invalid IDs","locations":[…],"path":["animes"]}]}` | `data: null` + `path` |
| **Превышение глубины** | `{"errors":[{"message":"Query depth exceeds 5"}]}` | без `locations`, без `data` |
| **Бюджет результата** | `{"data":null,"errors":[{"message":"Query result budget exceeded","locations":[…],"path":["animes",26,"videos",2,"kind"]}]}` | `data: null`, `path` указывает на элемент, на котором исчерпался бюджет |
| Невалидный JSON / батч | `{"errors":[{"message":"Invalid GraphQL payload"}]}` | — |
| **Невалидный или просроченный токен** | HTTP **401**, `{"errors":[{"message":"Unauthorized"}]}` | на **любом** запросе, даже публичном; без `WWW-Authenticate` |
| Нет токена (аноним) | HTTP 200: `currentUser: null`, `userRates: []`, `userRate: null` | приватные поля молча «пустые» |

Стабильных `extensions.code` нет: одна реализация их не отдаёт вовсе. Документация: «Проверяйте поле errors даже при HTTP 200. Ответ может содержать только часть данных» `[доки]`.

Старый REST (Rails) на невалидный токен отвечал иначе — `{"error":"invalid_token","error_description":"The access token is invalid","state":"unauthorized"}` `[доки, старое руководство]`; для v3 GraphQL эта форма не наблюдается `[проба]`.

### 3.5 Лимиты

| Лимит | Значение | Источник |
|---|---|---|
| Частота | «До 5 запросов в секунду и до 90 в минуту. Соблюдайте оба ограничения. Кешируйте повторные запросы и учитывайте общий трафик с одного IP» | `[доки]` |
| Ответ 429 | «При ответе 429 приостановите запросы на срок из заголовка Retry-After. Если заголовка нет, постепенно увеличивайте интервал между попытками» | `[доки]` |
| Ключ лимита | IP (`X-Forwarded-For` → `X-Real-IP` → `Remote-Addr`); в Rails `Retry-After` не настраивался | `[исходники]` |
| **Глубина запроса** | ≤ 5 уровней полей (корневые поля = уровень 1). 5 уровней проходят, 6 — `Query depth exceeds 5` | `[проба]` |
| **Бюджет результата** | Широкий документ (~45 полей со списками): `limit` ≤ 25 проходит, при `limit: 50` падает на 27-м элементе. Карточная проекция (10 полей) × 50 — проходит. «Тяжёлые» детали × 10 — проходят | `[проба]` |
| **Легаси-алиас `/api/graphql`** | Глубина — то же правило и тот же подсчёт: 6 уровней отклоняются с `Query has depth of 6, which exceeds max depth of 5` (текст отличен от v3). «Тяжёлые» детали × 10 проходят. Оформление ошибок — «реализация B» (`path`, `extensions.code`). Ошибка бюджета на алиасе не пробовалась | `[проба 2026-12-31]` |
| `limit` | Максимум 50 (`contests` — 10); значение по умолчанию **2**; `limit` больше максимума молча обрезается (51 → 50, contests 11 → 10) | `[SDL][проба]` |
| Латентность | ~0,3 с на запрос из сети заказчика; на «зеркале» бывали connect timeout в ~20 % попыток | `[проба][потребитель]` |

Формула бюджета результата неизвестна `[предположение]`; 7 одновременных запросов 429 не дали `[проба]`.

### 3.6 Семантика каталога

| Факт | Источник |
|---|---|
| `ids` — строка через запятую; отсутствующие/удалённые id молча пропускаются; **порядок результата = порядок запрошенных id** | `[проба]` |
| `userRates(userId:)` любого пользователя читается анонимно; фильтры `status`, `targetType`, `order` работают | `[проба]` |
| `currentUser`, `userRates` без `userId`, `userRate` на тайтле — данные текущего пользователя; без токена молча пустые | `[SDL][проба]` |
| `censored` по умолчанию скрывает `rx`/`r_plus` («Set to `false` to allow hentai, yaoi and yuri») | `[SDL][потребитель]` |
| `relationText` приходит на русском независимо от `Accept-Language` (проверено ru/en/ja) | `[проба]` |
| `Related.relationEn`/`relationRu` — `@deprecated` («will be deleted after 2025-01-01»), но пока резолвятся | `[SDL][проба]` |
| `score` — рейтинг Шикимори (`Float`, может быть `null`), `malScore` — рейтинг MAL; раньше `score` содержал оценку MAL | `[доки][SDL]` |
| `ID` сериализуется строкой (`"5114"`) | `[проба]` |
| `PositiveInt` принимает JSON-число (`50`), отвергает дробное (`50.5`); enum и input-объект через переменные работают | `[проба]` |
| Enum с заглавными значениями: `GenreEntryTypeEnum {Anime, Manga}`, `UserRateTargetTypeEnum {Anime, Manga}`; остальные — snake_case | `[SDL][проба]` |
| Скаляры-списки («List of values separated by comma. Add `!` before value to apply negative filter»): `AnimeKindString`, `AnimeStatusString`, `DurationString`, `MangaKindString`, `MangaStatusString`, `MylistString`, `OriginString`, `RatingString`, `SeasonString` | `[SDL]` |
| Остальные скаляры: `PositiveInt`, `ISO8601Date`, `ISO8601DateTime` | `[SDL]` |
| Всего: 25 объектных типов, 21 enum, 12 кастомных скаляров, 1 input (`UserRateOrderInputType { field, order }`) | `[SDL][проба]` |

### 3.7 Корневые поля Query `[SDL]`

| Поле | Аргументы | Возвращает | Авторизация |
|---|---|---|---|
| `animes` | `page=1`, `limit=2` (≤50), `order=ranked`, `kind`, `status`, `season`, `score`, `malScore`, `duration`, `rating`, `origin`, `genre`, `studio`, `franchise`, `censored`, `mylist`, `ids`, `excludeIds`, `search` | `[Anime!]!` | нет |
| `mangas` | как `animes` + `publisher`, без `duration`/`rating`/`studio` | `[Manga!]!` | нет |
| `characters` | `page`, `limit`, `ids: String`, `search` | `[Character!]!` | нет |
| `people` | `page`, `limit`, `ids: [ID!]`, `search`, `isSeyu`, `isProducer`, `isMangaka` | `[Person!]!` | нет |
| `contests` | `page`, `limit` (≤10), `ids: [ID!]` | `[Contest!]!` | нет |
| `genres` | `entryType: GenreEntryTypeEnum!` | `[Genre!]!` | нет |
| `users` | `page`, `limit`, `ids: [ID!]`, `search` | `[User!]!` | нет |
| `currentUser` | — | `User` | **требуется** |
| `userRates` | `page`, `limit`, `userId` (по умолчанию текущий), `targetType`, `status`, `order` | `[UserRate!]!` | без `userId` — **требуется** |

`Mutation { testField: String! }` — заглушка («An example field added by the generator»). Подписок нет.

### 3.8 OAuth 2.0

| Факт | Источник |
|---|---|
| Руководство: `https://shikimori.io/oauth`; сервер — Doorkeeper (`WWW-Authenticate: Bearer realm="Doorkeeper", …`) | `[доки][проба]` |
| Authorize: `GET /oauth/authorize?response_type=code&client_id&redirect_uri&scope&state&code_challenge&code_challenge_method=S256`; без сессии — 302 на страницу входа | `[доки][проба]` |
| Token: `POST /oauth/token`, тело `application/x-www-form-urlencoded` (Rails разбирает и JSON, но формой пользоваться обязательно). `grant_type=authorization_code`: `client_id`, `redirect_uri`, `code`, `code_verifier`, `client_secret` (для конфиденциального). `grant_type=refresh_token`: `client_id`, `refresh_token` (+ `client_secret`) | `[доки][проба]` |
| `redirect_uri` **обязателен** при обмене кода (`Missing required parameter: redirect_uri.`) | `[проба]` |
| Успех: `{"access_token","token_type":"Bearer","expires_in":86400,"scope","created_at",["refresh_token"]}` — поля `expires_at` нет | `[проба][исходники]` |
| Сроки: access — 1 день; код авторизации — 30 мин; срок жизни refresh не документирован | `[проба][исходники][предположение]` |
| Ошибки: HTTP 400 `{"error":"…","error_description":"…"}` + заголовок `WWW-Authenticate`; `invalid_client` → 401. Наблюдались `invalid_request`, `invalid_grant`, `unsupported_grant_type` | `[проба][доки]` |
| Revoke: `POST /oauth/revoke`, `token` + аутентификация клиента → `200 {}`; токен после этого даёт 401 | `[проба][доки]` |
| «Публичный клиент обязан использовать PKCE S256. Конфиденциальному тоже рекомендуем PKCE, но ему дополнительно нужен client_secret.» `plain` в руководстве не упоминается | `[доки]` |
| Ротация refresh: «Выполняйте по одному запросу на обновление и сохраняйте новый токен доступа вместе с токеном обновления.» Для конфиденциального клиента при потерянном ответе: «в течение 30 секунд повторить запрос с тем же секретом клиента и тем же набором прав» — «Сервер вернёт ту же пару токенов и оставшееся время её действия», «до первого использования нового токена доступа или до отзыва пары». Публичный клиент, потерявший пару, проходит авторизацию заново | `[доки]` |
| `state`: «При возврате сравните state с сохранённым значением»; «При каждом входе создавайте новые state и code_verifier» | `[доки]` |
| Redirect URI публичного клиента: HTTPS, loopback-адрес или «собственная схема на основе домена в обратном порядке» (`https://app.example/callback`, `http://127.0.0.1:8500/login`, `org.example.app:/oauth`). Совпадение с зарегистрированным — точное | `[доки]` |
| Тип клиента (публичный/конфиденциальный) фиксируется при создании приложения; регистрация доступна аккаунту старше 24 ч | `[доки]` |
| Scope через пробел: `user_rates`, `comments`, `topics` — самостоятельно; `email`, `messages`, `content`, `clubs`, `friends`, `ignores` — по запросу | `[доки]` |
| `grant_type=client_credentials` работает для конфиденциального клиента, но не документирован; полученный токен для GraphQL **анонимный** (`currentUser: null`). Не полагаться | `[проба]` |
| `grant_type=password` → `unsupported_grant_type` | `[проба]` |
| OOB-режим (`urn:ietf:wg:oauth:2.0:oob`, ручной ввод кода) в актуальном руководстве не описан; живой запрос с ним отклонён — `400 {"error":"invalid_request"}` | `[проба 2026-12-31][доки]` |
| У приложения владельца зарегистрирована только custom scheme `animemediacenter://oauth/shikimori`; `http://localhost:5173/…` авторизацию не проходит (`invalid_request`). Без сессии `/oauth/authorize` на любой запрос отвечает `401` — проверить регистрацию адреса без входа нельзя | `[проба 2026-12-31]` |
| Обмен кода и refresh: `POST /oauth/token` → `200` с полями `access_token`, `expires_in`, `token_type`, `scope`, `refresh_token`, `created_at`; refresh возвращает **новый** `refresh_token` (ротация). `POST /oauth/revoke` → `200 {}`. Ложный код → `400 invalid_grant`, форма с `code_verifier` и ключи принимаются | `[проба 2026-12-31]` |

### 3.9 Неизвестное

1. Форма ответа 429 в продакшене (наличие `Retry-After`, `X-RateLimit-*`, тело) — не поймана; в Rails `Retry-After` не настраивался.
2. Формула «result budget».
3. Срок жизни refresh-токена; принимается ли `code_challenge_method=plain`. Ротация refresh-токена подтверждена `[проба 2026-12-31]`.
4. OOB-режим: живой запрос с `urn:ietf:wg:oauth:2.0:oob` отклонён `[проба 2026-12-31]`; вопрос снят.
5. CORS/OPTIONS для v3; отдельные лимиты для OAuth-эндпоинтов.
6. Действуют ли лимиты глубины/бюджета на легаси-алиасе одинаково с v3 — **глубина: да**, «тяжёлые» детали × 10 проходят так же `[проба 2026-12-31]`; остаётся неизвестным, приходит ли на алиасе `Query result budget exceeded` и с теми ли порогами.

---

## 4. Правила проекта: современный Node.js-клиент

Правила обязательны для всего кода в репозитории и проверяются инструментами (§4.6, §4.9). Отклонение требует записи в `DECISIONS.md` с обоснованием.

### 4.1 Платформа

| Правило | Значение |
|---|---|
| Поддерживаемые версии | Node.js **24** «Krypton» (Maintenance LTS, EOL 2028-04-30) и **26** «Lithium» (Active LTS, EOL 2029-04-30). `engines.node: ">=24.0.0"`. Node 22 и ниже не поддерживаются |
| Типы платформы | `@types/node` с мажором **минимальной** поддерживаемой версии (`^24`), чтобы код не использовал API, отсутствующие в 24 |
| Стабильность API | В runtime-коде — только API со статусом **Stable**. Release Candidate — только с комментарием-обоснованием и записью в `DECISIONS.md`; Experimental — запрещено. Проверяется `eslint-plugin-n` (`n/no-unsupported-features/node-builtins` и `n/no-unsupported-features/es-syntax`; отдельного правила `…/nodejs` в eslint-plugin-n 18 нет), порог версий — `engines.node` пакета |
| Флаги запуска | Без `--experimental-*` в скриптах запуска и тестов. Исключение — покрытие (`§4.7`) |
| Встроенные средства вместо зависимостей | `fetch`, `AbortSignal` (`timeout`, `any`), `structuredClone`, `node:crypto`, `node:timers/promises`, `node:test`, `node:assert/strict`; для подгруппы снапшотов (§5.14) — Stable `node:fs/promises`, `node:zlib` (`crc32`, `createDeflateRaw`, `constants`), `node:stream/promises` (`pipeline`). Запись на диск — только в `src/snapshots/**`; `node:fs` импортирует единственный модуль `src/snapshots/fs.ts`. Запрещены `axios`, `node-fetch`, `cross-fetch`, полифиллы, `lodash` |
| Отличия 24 ↔ 26 | undici 7.x в 24 (7.29.1 в 24.21.0) ↔ 8.x в 26 (8.14.1 в 26.15.1) `[эксперимент]`; по примечаниям к релизу undici 8.0 в нём включён HTTP/2 по умолчанию `[исходники]` — полагаться на это нельзя; `--experimental-transform-types` удалён в 26; corepack не входит в дистрибутив Node ≥ 25. Код не должен зависеть от внутренностей undici |
| Локальная разработка | Допустима на Node 24; зелёная сборка на 26 обязательна в CI до начала функциональной работы (стадия 0) |

### 4.2 Формат пакета

| Правило | Значение |
|---|---|
| Модульная система | **ESM-only**: `"type": "module"`. Dual-сборка ESM+CJS запрещена (двойная загрузка, расхождение состояния, класс ошибок типизации) |
| CJS-потребители | Достигается `require(esm)` Node ≥ 22.12: пакет **не должен** содержать top-level `await` (иначе `ERR_REQUIRE_ASYNC_MODULE` `[эксперимент]`). Совместимость закреплена smoke-тестом: CJS/NodeNext-проект на TS 6.0 типизирует и выполняет `import`/`require` пакета `[эксперимент]` |
| `exports` | Условие `types` — первым, `default` — последним; вложенные пути только через карту. Проверяется `publint` и `@arethetypeswrong/cli` |
| Подпути | `.` (ядро), `./operations` (типизированные операции), `./schema` (типы схемы и метаданные снимка), `./snapshots` (типы и константы экспорта снапшотов), `./shikimori.schema.graphql` (файл SDL), `./package.json` |
| Импорты в исходниках | Только `node:`-префикс для встроенных модулей; относительные импорты в `src/**` — с расширением **`.ts`**: при сборке `rewriteRelativeImportExtensions` переписывает их в `.js`, поэтому в `dist/` всегда `.js`, а `node --test` грузит исходники напрямую (Node не резолвит `.js` в `.ts` при type stripping `[эксперимент]`). Без `import.meta` в runtime-коде (детерминированные пути и нейтральность к сборщикам потребителя; на `require(esm)` он не влияет `[эксперимент]` — единственное препятствие для `require` — top-level `await`) |
| Экспорт | Только именованные экспорты; `export default` запрещён (надёжный `require(esm)` и именованный импорт) |
| Содержимое тарболла | `files: ["dist", "schema"]`; `sideEffects: false`; без тестов, исходников, конфигов |
| Сборка | `tsc` → `dist/` (ESM `.js` + `.d.ts` + source maps). Без бандлера (esbuild/tsup не нужны). Публиковать «сырые» `.ts` запрещено: Node не загружает TypeScript из `node_modules` |

Карта `exports` (нормативно):

```json
{
  ".": { "types": "./dist/index.d.ts", "import": "./dist/index.js", "default": "./dist/index.js" },
  "./oauth": { "types": "./dist/public/oauth.d.ts", "import": "./dist/public/oauth.js", "default": "./dist/public/oauth.js" },
  "./operations": { "types": "./dist/public/operations.d.ts", "import": "./dist/public/operations.js", "default": "./dist/public/operations.js" },
  "./schema": { "types": "./dist/public/schema.d.ts", "import": "./dist/public/schema.js", "default": "./dist/public/schema.js" },
  "./snapshots": { "types": "./dist/public/snapshots.d.ts", "import": "./dist/public/snapshots.js", "default": "./dist/public/snapshots.js" },
  "./shikimori.schema.graphql": "./schema/shikimori.schema.graphql",
  "./package.json": "./package.json"
}
```

### 4.3 TypeScript

Флаги (нормативно; проверены на выводе кодогенерации `[эксперимент]`):

```json
{
  "compilerOptions": {
    "target": "ES2024",
    "lib": ["ES2024"],
    "module": "nodenext",
    "moduleResolution": "nodenext",
    "moduleDetection": "force",
    "types": ["node"],
    "strict": true,
    "noUncheckedIndexedAccess": true,
    "exactOptionalPropertyTypes": true,
    "noImplicitOverride": true,
    "noImplicitReturns": true,
    "noFallthroughCasesInSwitch": true,
    "noUnusedLocals": true,
    "noUnusedParameters": true,
    "verbatimModuleSyntax": true,
    "isolatedModules": true,
    "isolatedDeclarations": true,
    "erasableSyntaxOnly": true,
    "allowImportingTsExtensions": true,
    "rewriteRelativeImportExtensions": true,
    "declaration": true,
    "declarationMap": true,
    "sourceMap": true,
    "inlineSources": true,
    "skipLibCheck": false
  }
}
```

Стилистические правила:

- Только стираемый синтаксис (`erasableSyntaxOnly`): **без** `enum`, `namespace`, parameter properties, `import x = require()`, декораторов. Вместо `enum` — объект `as const` + union типов; вместо parameter properties — обычное присваивание в конструкторе.
- `import type` / `export type` для типов (обеспечивается `verbatimModuleSyntax`).
- У каждой экспортируемой функции и метода — явный тип возвращаемого значения (требование `isolatedDeclarations`).
- Входные данные — `readonly`; опции — объекты (без позиционных флагов); неизвестные данные — `unknown` с проверкой формы на границе (JSON → типизированная структура).
- Публичные типы не используют типы новее `lib.es2024`, чтобы потребителю не требовался более новый `lib`.
- Ошибки — подклассы `Error` с полем `cause`; выбрасывать не-`Error` запрещено.
- Публичные async-методы **не бросают синхронно**: любая ошибка валидации аргументов — rejected promise.
- Комментарии в коде — только там, где код не может донести ограничение извне (особенность протокола/сервера, бизнес-правило), 1–2 строки; без истории изменений и пересказа того, что делает код. Публичный API — с TSDoc, описывающим контракт («что», а не «как»).
- Без указателей на внутренние документы в комментариях кода — разделы SPEC, записи `DECISIONS.md`, номера требований и стадии (`§…`, `D-00xx`, `API-N`, «стадия N»): комментарии `src/**` уходят в публикуемый `dist`, у потребителя этих документов нет. Страж — `test/unit/code-comments.test.ts` (область: `src/**` без `generated`, `scripts/**`, `codegen.ts`, `eslint.config.js`). В тестах ссылки на разделы допускаются: тесты не отгружаются, а связь «раздел → проверка» нужна при правках спеки.
- Язык: идентификаторы, имена файлов, `Error.message` — английский; документация, комментарии, TSDoc и сообщения коммитов — русский (как в репозитории потребителя). См. [Q6](#10-открытые-вопросы-владельцу).

### 4.4 Политика зависимостей

| Категория | Разрешено |
|---|---|
| `dependencies` | **Пусто.** Ноль обязательных runtime-зависимостей — инвариант, проверяется тестом `P1` (содержимое тарболла не импортирует внешние пакеты) |
| `peerDependencies` | `graphql: "^16.0.0 || ^17.0.0"`, `optional: true` — только для печати `DocumentNode`, через ленивый `import()`; публикуемые `.d.ts` не ссылаются на `graphql` |
| `devDependencies` | Только инструменты сборки/качества из таблицы ниже. Каждая новая зависимость обосновывается в плане стадии и одобряется владельцем |

Версии сверены в реестре 2026-12-30 (`npm view`):

| Пакет | Версия | Роль |
|---|---|---|
| `typescript` | `~6.0.3` | Компилятор. **Закреплён на 6.0.x**: `typescript-eslint` требует `typescript >=4.8.4 <6.1.0` |
| `@types/node` | `^24.19.5` | Типы платформы (мажор = минимальная Node) |
| `graphql` | `^17.2.0` | Кодогенерация и dev-проверки документов (не в runtime) |
| `@graphql-codegen/cli` | `^8.0.1` | Кодогенерация |
| `@graphql-codegen/client-preset` | `^7.0.1` | Пресет типизированных документов |
| `@graphql-codegen/typescript` | `^7.0.3` | Полные типы схемы снимка — второй вывод кодогенерации для подпути `./schema` (одобрено владельцем 2026-12-30, D-0028; пакет уже есть в дереве транзитивно) |
| `eslint` | `^10.17.0` | Линтер (flat config) |
| `@eslint/js` | `^10.0.1` | Базовые правила |
| `typescript-eslint` | `^8.79.0` | Правила TS (type-checked) |
| `eslint-plugin-n` | `^18.6.0` | Правила Node: поддержка фич по версии, `node:`-префикс |
| `eslint-plugin-import-x` | `^4.20.5` | Разрешение импортов, циклы, экспорт |
| `eslint-config-prettier` | `^10.2.0` | Отключение конфликтующих стилевых правил |
| `prettier` | `^3.10.3` | Форматирование |
| `publint` | `^0.3.25` | Корректность `package.json`/`exports` |
| `@arethetypeswrong/cli` | `^0.18.6` | Корректность типизации тарболла |
| `knip` | `^6.59.0` | Мёртвый код, неиспользуемые экспорты и зависимости |
| `@changesets/cli` | `^3.2.0` | Версионирование и changelog |
| `lefthook` | `^2.3.3` | Git-хуки |

Версионирование — caret; точные версии фиксирует lockfile. Обновления — по расписанию (Renovate/Dependabot), с ревью.

### 4.5 Менеджер пакетов и цепочка поставок

| Правило | Значение |
|---|---|
| Менеджер | pnpm 12 (`"packageManager": "pnpm@12.31.0"`). Corepack в Node ≥ 25 не входит — в README описана установка pnpm напрямую |
| Lockfile | Обязателен, коммитится; CI ставит с `--frozen-lockfile` |
| Скрипты установки | Только явный список в `pnpm-workspace.yaml` (`allowBuilds`); всё остальное запрещено (`strictDepBuilds`) |
| Возраст пакетов | `minimumReleaseAge` — не меньше 1440 минут (24 ч), значение по умолчанию pnpm 12; понижение запрещено |
| Прочее | `trustPolicy: no-downgrade`; `blockExoticSubdeps` (по умолчанию); источники git/tarball — только прямые зависимости и с обоснованием |
| Аудит | `pnpm audit` в CI — как предупреждение, блокирует только `critical` |

### 4.6 Линтинг и форматирование

- ESLint 10 (flat config): `@eslint/js` recommended; `typescript-eslint` `recommendedTypeChecked`; `eslint-plugin-n`; `eslint-plugin-import-x`; `eslint-config-prettier`.
- Обязательные правила (кроме recommended):
  - `n/no-unsupported-features/node-builtins` и `n/no-unsupported-features/es-syntax` (правило `…/nodejs` в eslint-plugin-n 18 разделено на два), строгий режим по умолчанию (экспериментальные фичи запрещены); порог версий — `engines.node` пакета (`>=24.0.0`);
  - `n/prefer-node-protocol`, `n/no-missing-import`, `n/no-unpublished-import`, `n/no-unpublished-require`;
  - `n/no-process-env` — для `src/**` (окружение читается только потребителем и скриптами);
  - `import-x/no-unresolved`, `import-x/export`, `import-x/no-cycle` (ошибка для `src/**`);
  - `@typescript-eslint/consistent-type-imports`; `@typescript-eslint/no-unused-vars` с `argsIgnorePattern: "^_"`;
  - `no-restricted-syntax` — запрет `enum`, `namespace`, parameter properties (дубль `erasableSyntaxOnly`);
  - `@typescript-eslint/no-explicit-any` — ошибка всюду, кроме `src/generated/**`.
- `src/generated/**` исключён из ESLint и Prettier; `dist/**`, `coverage/**`, `node_modules/**` — тоже.
- Prettier 3 (единообразно с репозиторием потребителя): `{ "printWidth": 100, "singleQuote": true, "trailingComma": "all" }` — для `*.ts`, `*.json`, `*.md`, `*.yaml`, `*.graphql`.
- `.editorconfig` и `.gitattributes` (`* text=auto eol=lf`) обязательны — в команде Windows и Unix.

### 4.7 Тестирование

| Правило | Значение |
|---|---|
| Раннер | Встроенный `node:test` + `node:assert/strict`. Файлы `*.test.ts` запускаются нативно (type stripping стабилен с 24.12; `node --test` находит их сам `[эксперимент]`). Vitest/msw/jest запрещены |
| Слои | `test/unit` (чистая логика, `mock.timers`), `test/contract` (локальный `node:http`-сервер — сценарный дубль Шикимори; реальный `fetch`), `test/types` (`tsc --noEmit` с ассертами присваивания), `test/smoke` (упаковка: тарболл → временные ESM- и CJS-проекты), `test/fixtures` (тела ответов; без токенов) |
| Сеть | В unit/contract/smoke — никакой внешней сети. Живые тесты — только по `SHIKIMORI_LIVE=1`, вручную, не более 3 запросов, никогда в PR-CI |
| Время | Детерминированность через `mock.timers.enable({ apis: ['setTimeout', 'clearTimeout'] })`; реальных ожиданий нет. Поэтому планировщик и backoff не должны читать часы |
| Фикстуры | Тела обеих реализаций бэкенда (из §3.4) воспроизводятся буквально |
| Покрытие | Пороги для `src/**` (кроме `src/generated/**`): строки ≥ 90 %, ветви ≥ 85 %, функции ≥ 90 %. Инструмент — встроенный отчётчик Node (`--experimental-test-coverage`, единственный разрешённый экспериментальный флаг, только в dev-скриптах) + скрипт проверки порогов по lcov; если он не даёт построчные данные для `.ts` — на стадии 0 разрешена замена на `c8` |
| Гейт | Каждая стадия завершается зелёными targeted-тестами и полным прогоном (`verifier`) |

### 4.8 Кодогенерация

| Правило | Значение |
|---|---|
| Источник схемы | Снимок `schema/shikimori.schema.graphql`, коммитится в репозиторий. Живой эндпоинт **не является** входом кодогенерации |
| Вывод | `src/generated/**` коммитится; правится только генератором. В потребителе никакой кодогенерации при установке |
| Инструменты | `@graphql-codegen/cli` 8 + `@graphql-codegen/client-preset` 7, режим `documentMode: "string"` — документы становятся `TypedDocumentString` без AST в runtime |
| Размещение опций | `scalars`, `documentMode`, `useTypeImports` — **только на уровне plugin config** (`config` у `generates` или верхний). В `presetConfig` они молча игнорируются `[эксперимент]` |
| Пост-обработка | После генерации скрипт `scripts/post-codegen.mjs`: (1) в относительных импортах ставит `.js` (в `from './x'` и `import('./x')`); (2) заменяет импорт `DocumentTypeDecoration` из `@graphql-typed-document-node/core` на локальный тип — публикуемые `.d.ts` не ссылаются на внешние пакеты; (3) удаляет `gql.ts` (overloads для `graphql()` в TS — не нужен, документы лежат в `.graphql`) и переписывает `index.ts` в `export * from './graphql.js'`. Проверено: после (1) вывод компилируется со всеми флагами §4.3, включая `isolatedDeclarations` и `skipLibCheck: false` `[эксперимент]` |
| Контроль | `pnpm codegen:check` в CI — повторная генерация (в память, без записи в репозиторий) и побайтовое сравнение с `src/generated/**` (D-0028; встроенный `--check` CLI непригоден после пост-обработки) |
| Обновление снимка | `pnpm schema:fetch` (руками; нужны `SHIKIMORI_LIVE=1` и `SHIKIMORI_USER_AGENT` — D-0028) → `pnpm codegen` → PR с diff SDL и кода. Чек-лист PR: новые `@deprecated`, удалённые поля, изменения enum, максимумы `limit`, новые скаляры |
| Стражи снимка | Тест «скаляры» (S1): набор **кастомных** скаляров SDL (12) равен набору ключей `SHIKIMORI_SCALARS` без встроенного `ID`. `SHIKIMORI_SCALARS` — та же карта, что в конфиге кодогенерации (13 ключей: 12 кастомных + `ID`), публикуется из `./schema` для кодогенерации потребителя. Dev-тест документов (`graphql` как devDependency): встроенные документы не выбирают `@deprecated`-поля, глубина ≤ 5, имена операций уникальны |

Рабочий конфиг (проверен `[эксперимент]`; типизируется как `CodegenConfig`):

```ts
import type { CodegenConfig } from '@graphql-codegen/cli';

const config: CodegenConfig = {
  schema: 'schema/shikimori.schema.graphql',
  documents: 'src/operations/*.graphql',
  config: {
    scalars: {
      ID: { input: 'string', output: 'string' },
      PositiveInt: { input: 'number', output: 'number' },
      ISO8601Date: 'string',
      ISO8601DateTime: 'string',
      AnimeKindString: 'string',
      AnimeStatusString: 'string',
      DurationString: 'string',
      MangaKindString: 'string',
      MangaStatusString: 'string',
      MylistString: 'string',
      OriginString: 'string',
      RatingString: 'string',
      SeasonString: 'string',
    },
    documentMode: 'string',
    useTypeImports: true,
  },
  generates: {
    'src/generated/': {
      preset: 'client',
      presetConfig: { gqlTagName: 'graphql', fragmentMasking: false },
    },
  },
};
export default config;
```

Маппинг скаляров: `ID` → `string`; `PositiveInt` → `number` (проверено живьём `[проба]`); даты — `string` (без разбора в `Date`); все скаляры-списки — `string`.

### 4.9 Репозиторий, CI, релиз

| Правило | Значение |
|---|---|
| Скрипты `package.json` | `lint`, `format:check`, `typecheck`, `test`, `test:coverage`, `codegen`, `codegen:check`, `schema:fetch`, `schema:check`, `build`, `pack:check`, `knip`, `release:check` (стражи релиза и заметки), `check` (всё локально перед push), `verify` (полный гейт) |
| Хуки (lefthook) | `pre-commit`: `lint`, `typecheck`; `pre-push`: `verify`. Обход `--no-verify` запрещён договорённостью |
| CI | Матрица `os: [ubuntu-latest, windows-latest] × node: [24, 26]`: `pnpm install --frozen-lockfile` → `audit` (блокирует `critical`, остальное — предупреждение) → `lint` → `format:check` → `typecheck` → `test` → `test:coverage` → `build` → `codegen:check` → `knip` → `pack:check`. Отдельно (ubuntu): `pack-smoke` — тарболл ставится во временные ESM- и CJS-проекты, запрос обслуживается локальным дублём |
| Расписание | Еженедельно `schema:check` (живой SDL против снимка); при отличии — issue/PR |
| Коммиты | Conventional Commits (`feat:`, `fix:`, `docs:`, …) |
| Версионирование | SemVer. Обновление снимка схемы, меняющее типы результата, — **minor** с разделом «Изменения схемы» в changelog; удаление API библиотеки — **major**. До 1.0 — `0.x` |
| Changelog | Changesets; `CHANGELOG.md` ведётся автоматически |
| Релиз | Публикация в npm не производится; `"private": true` остаётся стражем от случайной `npm publish`. Релиз — GitHub Release с тегом `v<версия>`, создаётся только воркфлоу `.github/workflows/release.yml` (`workflow_dispatch` с `main`, environment `release` с обязательным одобрением): стражи (запуск с `main`; тег версии ещё не существует; версия `package.json` совпадает с разделом `CHANGELOG.md`) → `pnpm verify` → `pnpm pack` → `SHA256SUMS` → attestation сборки (`actions/attest`, проверка — `gh attestation verify`) → тег и релиз с ассетами `shikimori-client-<версия>.tgz` и `SHA256SUMS`; заметки — раздел версии из `CHANGELOG.md`. `npm publish` (вручную и из CI), ручные теги `v*` и релизы, замена ассетов запрещены |
| Целостность | `SHA256SUMS` и attestation; замена ассета обнаруживается тем, что подменённый файл не проходит `gh attestation verify` |
| Документация | `README.md` (быстрый старт, OAuth, лимиты, ошибки, кодогенерация потребителя), `docs/` (errors, oauth, rate-limiting, codegen, schema-updates, testing), `SECURITY.md`, `CONTRIBUTING.md`, `AGENTS.md` (правила этого раздела — для людей и агентов), `DECISIONS.md` (записи об отклонениях от правил) |

### 4.10 Безопасность

| Правило | Значение |
|---|---|
| Секреты | Токены, `client_secret`, код авторизации, `code_verifier`, `state` не попадают в логи, события, `Error.message`/`toString()`, URL. Единый шлюз редактирования `internal/redact.ts`; тест утверждает отсутствие любого значения из «красной зоны» во всех исходящих сообщениях |
| Транспорт | HTTPS обязателен; `http:` разрешён только для loopback (тесты). `http:` вне loopback отклоняется в конструкторе (`invalid_argument`), пока явно не задано `allowInsecureHttp: true`; при явном opt-in — предупреждение один раз (токен пойдёт по открытому каналу) |
| Redirects | `redirect: 'manual'` — заголовок `Authorization` не должен уходить по перенаправлению; непрошедший 3xx — ошибка |
| OAuth | PKCE S256 всегда (`node:crypto`: верификатор 43 символа, challenge = base64url(sha256)); `state` — 128 бит, сравнение `timingSafeEqual`; `redirect_uri` передаётся байт-в-байт |
| UA | Обязательная опция `userAgent` без значения по умолчанию; UA, начинающийся с `Mozilla/` — предупреждение |
| Цепочка поставок | §4.5 |

---

## 5. Архитектура клиента и требования

Требования имеют идентификаторы (`API-n`, `SCH-n`, `ERR-n`, …); матрица тестов (§6) ссылается на них. Неподтверждённые допущения, от которых зависит дизайн, помечены `A#` и закрываются воротами соответствующей стадии.

| # | Допущение | Чем закрывается |
|---|---|---|
| A1 | Снимок SDL с `/api/doc/graphql/schema.graphql` совпадает с интроспекцией эндпоинта | L2 (живой SDL == снимок) — **закрыто** 2026-12-31: еженедельная сверка в CI дала код 0 |
| A2 | Лимиты глубины/бюджета на легаси-алиасе такие же, как на v3 | L5 — **закрыто по глубине** и по «тяжёлым» × 10 `[проба 2026-12-31]`; ошибка бюджета на алиасе не пробовалась |
| A3 | OOB-режим (`urn:ietf:wg:oauth:2.0:oob`) принимается сервером | L4 + Q8 — **закрыто отрицательно** 2026-12-31: `/oauth/authorize` с OOB → `400 invalid_request`, руководство такой адрес не описывает. Путь `completeAuthorization(pending, { code })` остаётся в API, в документации помечен как отклоняемый Shikimori |

Закрытые ранее допущения (теперь факты `[эксперимент]`): ESM-only пакет импортируется из CJS/NodeNext-проекта на TS 6.0 без TS1479; `require()` возвращает именованные экспорты; вывод `client-preset` совместим с флагами §4.3 после пост-обработки §4.8; `redirect: 'manual'` в Node fetch возвращает реальный 3xx; `headers.getSetCookie()` существует; `PositiveInt` принимается JSON-числом.

### 5.1 Принципы

1. **Бюджет лимитов общий на IP — один планировщик на все запросы.** Каждый старт HTTP-запроса — GraphQL, OAuth, повторы — проходит через планировщик, а 429 останавливает все старты. По умолчанию клиент создаёт собственный планировщик; чтобы несколько клиентов или base URL делили бюджет, потребитель передаёт один планировщик опцией `scheduler`.
2. **Только таймеры, без чтения часов, в планировании.** Шаг системных часов назад (бывает на десктопах потребителя) не должен замораживать запросы. Часы читаются лишь там, где без них нельзя: `client.ts` передаёт `now` параметром в разбор HTTP-date из `Retry-After` и считает длительности для событий; `auth` использует их для `expiresAt` и окна восстановления refresh. В планировщик и в чистые функции backoff время не читается никогда.
3. **Громкие типизированные ошибки, никаких выдуманных данных.** Анонимный ответ неотличим от пустого → приватные операции требуют токен до I/O.
4. **Ретраи только для доказуемо идемпотентного и безопасного.** Чтение: сетевые ошибки, таймауты, 5xx, 429. Никогда: GraphQL-ошибки, прерывание вызывающим, обмен кода, refresh (кроме документированного окна восстановления).
5. **Мягкий разбор ответов; классификация по устойчивым признакам.** Только HTTP-статус и наличие ключа `data`; не по тексту сообщения и не по `extensions.code`. Единственное исключение — распознавание «Query result budget exceeded» для адаптивного деления в `byIds` (§5.9), с фикстурным тестом.
6. **Ноль runtime-зависимостей; секрет не покидает процесс** иначе как в заголовке `Authorization` или теле запроса токена. Один шлюз редактирования для логов и событий.
7. **Снимок SDL — источник истины; живой эндпоинт не трогается** при сборке и импорте. Живые проверки — опциональные, лимитированные.
8. **Решения потребителя — опции, а не форки.** UA, таймаут 30 с, пейсинг 1 rps, 3 ретрая, backoff 500·2ⁿ + jitter, пауза 10 с при 429, приоритеты, инъекция `fetch`, `unref`-таймеры, сменяемый `baseUrl`.

### 5.2 Документы

```ts
// src/graphql/typed-document.ts

/** Декорация типов, которую @graphql-codegen добавляет к типизированным документам. */
export interface DocumentTypeDecoration<TResult = unknown, TVariables = unknown> {
  readonly __apiType?: ((variables: TVariables) => TResult) | undefined;
}

/** Структурный тип для TypedDocumentString из @graphql-codegen (класс — наследник String). */
export interface TypedDocumentLike<TResult = unknown, TVariables = unknown>
  extends DocumentTypeDecoration<TResult, TVariables> {
  toString(): string;
}

/** Структурный тип для DocumentNode / TypedDocumentNode из graphql. Для печати нужен peer-пакет graphql. */
export interface TypedDocumentNodeLike<TResult = unknown, TVariables = unknown>
  extends DocumentTypeDecoration<TResult, TVariables> {
  readonly kind: 'Document';
}

export type TypedDocument<TResult = unknown, TVariables = unknown> =
  | string
  | TypedDocumentLike<TResult, TVariables>
  | TypedDocumentNodeLike<TResult, TVariables>;

/** Типизировать строковый документ без кодогенерации. Утверждение, а не проверка. */
export function defineDocument<TResult, TVariables extends object = Record<string, never>>(
  source: string,
): TypedDocumentLike<TResult, TVariables>;
```

| ID | Требование |
|---|---|
| DOC-1 | `request()` принимает `string`, любой объект с `toString()` и `__apiType` (совместим с `TypedDocumentString` из `client-preset`) и `DocumentNode`. Типы результата и переменных выводятся из `__apiType` `[эксперимент]` |
| DOC-2 | `DocumentNode` печатается через ленивый `import('graphql')`; если пакет не установлен — `ShikimoriDependencyError` (`dependency_missing`). Публикуемые `.d.ts` не импортируют `graphql` |
| DOC-3 | Для строковых документов мини-сканер (без парсера) определяет тип и имя каждой операции: пропускает пробелы, комментарии `#`, строковые и блочные литералы; выбирает `operationName ?? первая`. `subscription` → `ShikimoriArgumentError`; `mutation` отключает ретраи |
| DOC-4 | Поведение идентично при установленном и отсутствующем `graphql` |
| DOC-5 | Запрос отправляется как `JSON.stringify({ query, variables?, operationName? })`; `undefined`-переменные опускаются |

### 5.3 Опции

```ts
export type Priority = 'user' | 'interactive' | 'background';
export type ErrorPolicy = 'none' | 'all';            // 'none' — бросает при любой GraphQL-ошибке
export type AuthRequirement = 'auto' | 'required';   // 'required' — ошибка до I/O без токена

export interface BackoffOptions {
  initialMs?: number;        // 500
  multiplier?: number;       // 2
  maxDelayMs?: number;       // 8_000
  jitter?: 'additive' | 'full' | 'none';   // 'additive'
}

export interface RateLimitOptions {
  requestsPerSecond?: number;   // 5
  requestsPerMinute?: number;   // 90
  headroom?: number;            // 0.2 → бюджеты floor(limit × (1 − headroom)) = 4 и 72
  minIntervalMs?: number;       // 1_000 — минимальный интервал между стартами
  pauseMs?: number;             // 10_000 — пауза при 429 без Retry-After
  pauseEscalation?: number;     // 2 — множитель за каждый подряд идущий 429
  maxPauseMs?: number;          // 60_000
}

export interface ShikimoriClientOptions {
  userAgent: string;                       // обязателен, непустой
  baseUrl?: string;                        // 'https://shikimori.io'; http(s); префикс пути разрешён
  graphqlEndpoint?: string;                // '/api/v3/titles/graphql'; допустим '/api/graphql'
  auth?: AuthProvider;
  fetch?: typeof globalThis.fetch;         // инъекция (тесты, прокси, обёртки)
  scheduler?: ShikimoriScheduler;          // общий на несколько клиентов и base URL; при задании rateLimit клиента игнорируется
  rateLimit?: RateLimitOptions;            // для собственного планировщика клиента
  allowInsecureHttp?: boolean;             // false: http:-baseUrl вне loopback отклоняется (§4.10)
  timeoutMs?: number;                      // 30_000, на попытку
  retries?: number;                        // 3, после первой попытки
  backoff?: BackoffOptions;
  logger?: ShikimoriLogger;                // по умолчанию — молчаливый
  onEvent?: (event: ShikimoriEvent) => void;
  unrefTimers?: boolean;                   // false; true — для долгоживущих процессов (§5.7)
  random?: () => number;                   // источник jitter, по умолчанию Math.random
}

export interface RequestOptions {
  signal?: AbortSignal;
  priority?: Priority;                     // 'interactive'
  baseUrl?: string;                        // переопределение на один запрос (зеркало может смениться)
  timeoutMs?: number;
  retries?: number;
  deadlineMs?: number;                     // весь вызов: очередь, паузы, backoff, попытки; по истечении — ShikimoriTimeoutError
  errorPolicy?: ErrorPolicy;               // 'none'
  auth?: AuthRequirement;                  // 'auto'
  headers?: Readonly<Record<string, string>>;   // не может переопределить user-agent и authorization
  operationName?: string;
}
```

| ID | Требование |
|---|---|
| API-1 | Опции валидируются в конструкторе и замораживаются (`Object.freeze`); невалидные (пустой UA, отрицательный таймаут, не-URL, `http:` вне loopback без `allowInsecureHttp`) — выброс `ShikimoriArgumentError` (`invalid_argument`) при конструировании (это единственное синхронное место). Аргументы вызовов (`settings.limit` ≤ 50 и > 0, `chunkSize` > 0) валидируются асинхронно — rejected promise |
| API-2 | `baseUrl` — свойство с сеттером: нормализуется (без завершающего `/`, сохраняет префикс пути); та же валидация схемы, что в API-1 |
| API-3 | `auth` — устанавливаемое поле (разрывает цикл «провайдер ↔ oauth»: `client.oauth` существует без провайдера) |
| API-4 | Все публичные async-методы возвращают rejected promise вместо синхронного выброса |

### 5.4 Клиент

```ts
export class ShikimoriClient {
  constructor(options: ShikimoriClientOptions);
  readonly oauth: ShikimoriOAuth;          // привязан: тот же baseUrl, планировщик, fetch, UA
  readonly scheduler: ShikimoriScheduler;
  auth: AuthProvider | undefined;
  get baseUrl(): string;
  set baseUrl(url: string);

  request<TResult, TVariables extends object>(
    document: TypedDocument<TResult, TVariables>,
    variables: TVariables,
    options?: RequestOptions,
  ): Promise<TResult>;
  request<TResult>(
    document: TypedDocument<TResult, Record<string, never>>,
    options?: RequestOptions,
  ): Promise<TResult>;
  request(document: string, variables?: object, options?: RequestOptions): Promise<Record<string, unknown>>;

  /** Ответ «как есть»: не бросает на GraphQL-ошибках. */
  requestRaw<TResult, TVariables extends object>(
    document: TypedDocument<TResult, TVariables>,
    variables: TVariables,
    options?: RequestOptions,
  ): Promise<RawResponse<TResult>>;

  paginate<TResult, TVariables extends object, TItem>(
    document: TypedDocument<TResult, TVariables>,
    variables: TVariables,
    settings: PaginateSettings<TResult, TVariables, TItem>,
  ): AsyncIterable<TItem[]>;

  byIds<TResult, TVariables extends object, TItem>(
    document: TypedDocument<TResult, TVariables>,
    ids: readonly (string | number)[],
    settings: ByIdsSettings<TResult, TVariables, TItem>,
  ): Promise<ByIdsResult<TItem>>;

  close(options?: { abortInFlight?: boolean }): Promise<void>;
  [Symbol.asyncDispose](): Promise<void>;
}

export interface RawResponse<TResult> {
  data: TResult | null;
  errors: readonly GraphQLErrorItem[] | null;
  status: number;
  headers: Headers;
  attempts: number;
}

export interface GraphQLErrorItem {
  message: string;
  path?: readonly (string | number)[];
  locations?: readonly { line: number; column: number }[];
  extensions?: Readonly<Record<string, unknown>>;
}

export interface ByIdsResult<TItem> {
  items: TItem[];          // в порядке запрошенных id
  missing: string[];       // запрошено, но не получено (в порядке запроса)
  invalid: string[];       // нецифровые id — не отправлялись
}
```

Стиль результата — **выброс** типизированных ошибок: `await` сразу даёт данные, `instanceof` и стабильный `code` обслуживают оба стиля (в т. ч. обёртку потребителя в `{ ok, code }`).

### 5.5 Модули

```
F:\shikimori-client\
├─ package.json, tsconfig.json, tsconfig.build.json, eslint.config.js, .prettierrc, knip.json, lefthook.yml
├─ codegen.ts, pnpm-workspace.yaml
├─ schema/shikimori.schema.graphql        — снимок SDL (коммитится, публикуется)
├─ scripts/                               — post-codegen.mjs, fetch-schema.mjs, check-schema.mjs,
│                                           check-coverage.mjs, pack-smoke.mjs
├─ src/
│  ├─ index.ts                            — публичный баррел "."
│  ├─ types.ts                            — опции, RequestContext, RawResponse
│  ├─ client.ts                           — ShikimoriClient: цикл запроса, baseUrl, close()
│  ├─ version.ts                          — литерал версии
│  ├─ errors.ts                           — иерархия ошибок, ShikimoriErrorCode, systemErrorCode()
│  ├─ observability.ts                    — ShikimoriLogger, ShikimoriEvent, noopLogger
│  ├─ internal/redact.ts                  — единственный шлюз редактирования
│  ├─ internal/timers.ts                  — «шов» таймеров: setTimeout/clearTimeout/sleep
│  ├─ scheduler/scheduler.ts              — ShikimoriScheduler (инъекция Timers — внутренняя)
│  ├─ transport/attempt.ts                — одна HTTP-попытка: заголовки, redirect:'manual', таймаут
│  ├─ transport/retry.ts                  — backoff, разбор Retry-After, бюджет ретраев
│  ├─ transport/response.ts               — статус + тело → Outcome (чистая функция)
│  ├─ graphql/document.ts                 — нормализация документа, мини-сканер операций
│  ├─ graphql/typed-document.ts           — типы §5.2, defineDocument
│  ├─ graphql/errors.ts                   — нормализация GraphQLErrorItem, фаза ошибки
│  ├─ oauth/client.ts                     — ShikimoriOAuth: token/revoke
│  ├─ oauth/authorize.ts                  — URL авторизации, разбор колбэка
│  ├─ oauth/pkce.ts                       — node:crypto: верификатор, challenge, state
│  ├─ oauth/errors.ts                     — ответ → ShikimoriOAuthError.kind
│  ├─ auth/provider.ts                    — AuthProvider, StaticAuthProvider
│  ├─ auth/token-store.ts                 — TokenSet, TokenStore, MemoryTokenStore
│  ├─ auth/oauth-auth.ts                  — ShikimoriAuth: single-flight, хранение, состояние
│  ├─ helpers/paginate.ts, helpers/by-ids.ts, helpers/scalars.ts
│  ├─ operations/*.graphql                — исходники встроенных операций
│  ├─ generated/                          — вывод кодогенерации (коммитится, не правится)
│  ├─ snapshots/                          — экспорт снапшотов (§5.14): format.ts, ids.ts,
│  │                                        manifest.ts, run.ts, franchise.ts, client.ts; fs.ts — порт
│  │                                        файловой системы, единственный импортёр node:fs;
│  │                                        archive/ — ручная упаковка .tar.gz (ustar + gzip)
│  └─ public/oauth.ts                    — подпуть "./oauth" (авторизация импортируется явно)
│     public/operations.ts, public/schema.ts   — подпути "./operations", "./schema"
│     public/snapshots.ts                      — подпуть "./snapshots" (типы и константы форматов)
└─ test/{unit,contract,types,smoke,fixtures}/
```

Направление зависимостей — строго вниз; листья `errors`, `observability`, `graphql/typed-document`, `internal/timers`. Публичны только `index.ts`, `public/*` и файл SDL; остальное достижимо внутри `dist` без записи в `exports`. Циклы запрещены (`import-x/no-cycle`).

### 5.6 Цикл запроса

```
скан документа → { kind, name, query };   subscription → ArgumentError
auth:'required' и (провайдера нет или токена нет) → ShikimoriAuthError(reauthRequired)     // до любого I/O
internal = AbortController; внутренний сигнал = AbortSignal.any([internal.signal, сигнал вызывающего])
если задан deadlineMs → таймер дедлайна (шов таймеров): при срабатывании
   internal.abort(new ShikimoriTimeoutError(...)) — независимо от состояния (очередь, пауза, backoff, полёт)
attempt = 0; authRetries = 0
цикл:
  token = auth ? await auth.getAccessToken() : null   // может сам обновить токен, в своём слоте 'user'
     под 'required': token = null → ShikimoriAuthError(reauthRequired), без I/O
  await scheduler.acquire(priority, внутренний сигнал)     // client_closed / timeout / reason вызывающего
  попробовать   res = await attempt(token, внутренний сигнал); outcome = classify(res)
  поймать e     внутренний сигнал прерван ? пробросить e.reason как есть : outcome = classifyThrow(e)
  ответ получен и его статус не 429 → scheduler.noteResponseOk()   // сброс счётчика подряд идущих 429;
                                                                   // транспортная ошибка (ответа нет) счётчик не сбрасывает
  исход:
    ok             → вернуть данные; при errorPolicy 'all' и data ≠ null — тоже вернуть данные
    unauthorized   → у провайдера нет refresh, или authRetries ≥ 2, или запрос был анонимным → ShikimoriAuthError
                     token ≠ auth.currentAccessToken → токен уже ротирован параллельным запросом:
                         повтор без refresh, authRetries++
                     иначе await auth.refresh() (ошибки пробрасываются как есть, не ретраятся); authRetries++; continue
    rate_limited   → { pauseMs, requestedMs } = scheduler.noteRateLimited(retryAfterMs)   // глобальная пауза
                     requestedMs > maxPauseMs или attempt ≥ retries → ShikimoriRateLimitError(retryAfterMs = requestedMs)
                     attempt++; continue            // без backoff: acquire() сам ждёт конца паузы
    retryable      → attempt ≥ retries → выброс последней ошибки; sleep(backoff(attempt), внутренний сигнал); attempt++; continue
    fatal          → выброс
```

| ID | Требование |
|---|---|
| API-5 | Повторы после 401 не расходуют бюджет ретраев; таких повторов не более двух на запрос (любая комбинация путей «токен уже ротирован» и «refresh»), всего попыток ≤ `retries + 3`. `getAccessToken()` выполняется **до** `acquire()`, чтобы обновление токена заняло свой слот `user`, а токен был свежим на момент старта |
| API-6 | 401 окончателен (`ShikimoriAuthError`, `reauthRequired = auth?.status === 'reauth_required'`), если: провайдера нет; у провайдера нет метода `refresh`; лимит повторов по 401 исчерпан |
| API-7 | `errorPolicy`: `'none'` — любая GraphQL-ошибка бросает `ShikimoriGraphQLError` (с `.data`, если оно было); `'all'` — `request()` возвращает `data`, если `data ≠ null`, иначе бросает ту же ошибку. `requestRaw()` от политики не зависит и всегда возвращает `{ data, errors }` |
| API-8 | `close()` переводит клиент в состояние «закрыт»: новые вызовы отклоняются `ShikimoriClientClosedError`; запросы этого клиента в очереди планировщика и в backoff-паузе отклоняются той же ошибкой (через внутренний сигнал); начатые HTTP-попытки не прерываются, если не задано `abortInFlight: true` (тогда прерываются с `reason = ShikimoriClientClosedError`). Возвращаемый `Promise` завершается, когда все начатые HTTP-попытки закончились. `[Symbol.asyncDispose]` вызывает `close()` |
| API-9 | Прерывание вызывающим (`AbortSignal`) — в очереди, в паузе или в полёте — пробрасывается **как есть** (`signal.reason`), не оборачивается и не ретраится; в очереди приводит к нулю стартов |
| API-10 | `client.close()` закрывает планировщик **только если клиент создал его сам**. Инжектированный опцией `scheduler` планировщик клиент не трогает — его закрывает владелец явным `scheduler.close()`. При заданном `scheduler` опция `rateLimit` клиента игнорируется: лимиты — свойство планировщика |
| API-11 | `scheduler.acquire()` после `scheduler.close()` отклоняется `ShikimoriClientClosedError`; уже ждущие получают ту же ошибку |

### 5.7 Планировщик

```ts
export class ShikimoriScheduler {
  constructor(options?: RateLimitOptions & { unrefTimers?: boolean });
  acquire(priority?: Priority, signal?: AbortSignal): Promise<void>;
  /** Глобальная пауза; не укорачивает активную паузу. */
  noteRateLimited(retryAfterMs?: number): {
    pauseMs: number;        // фактическая пауза (не больше maxPauseMs)
    requestedMs: number;    // требуемая пауза до обрезки потолком
    source: 'retry_after' | 'fallback';
    consecutive: number;    // подряд идущих 429 с последнего не-429 ответа
  };
  /** Любой исход, кроме 429: сбрасывает счётчик подряд идущих 429. */
  noteResponseOk(): void;
  readonly size: number;           // ждущих в очереди
  close(): void;                   // отклоняет ждущих, очищает таймеры; действует на все клиенты планировщика
}
```

Алгоритм — **только таймеры, без чтения часов**:

- Три FIFO-очереди (`user` > `interactive` > `background`), строгий приоритет. Один планировщик можно раздать нескольким клиентам и base URL — бюджет лимитов на IP общий.
- Состояние: `spacingTimer` (минимальный интервал между стартами), **набор** активных таймеров паузы `pauseTimers`, счётчики `inSecond`, `inMinute`.
- Пауза без часов: `noteRateLimited` добавляет в `pauseTimers` таймер на вычисленную длительность; планировщик «на паузе», пока набор не пуст. Повторный вызов во время паузы добавляет ещё один таймер — пауза закончится, когда сработают все, что в точности означает «не короче оставшегося и не короче `ms`»: ответ на уже летящий запрос не может укоротить предписанную сервером паузу.
- Окна: на каждый старт заводятся два таймера истечения (1000 мс и 60 000 мс), каждый уменьшает своё окно при срабатывании. Оба окна — **скользящие**, «скачок» 2×N на границе минуты невозможен.
- `pump()` — единственная точка решения. Вызывается синхронно из `acquire()` и из колбэка каждого таймера (пауза, интервал, истечения); отдельного «таймера пробуждения» нет. Стоит защита от повторного входа (`pumping`).
- Старт разрешён, когда одновременно: `pauseTimers` пуст, нет `spacingTimer`, `inSecond < budgetSecond`, `inMinute < budgetMinute`. Бюджеты = `floor(limit × (1 − headroom))` → 4 rps и 72 rpm по умолчанию.
- Пока разрешено и очередь непуста: снять старшего по приоритету, увеличить оба счётчика, завести таймеры истечения и `spacingTimer`, резолвить.
- Счётчик подряд идущих 429 живёт **в планировщике**: пауза глобальная — и счётчик глобальный. `noteRateLimited` увеличивает его, `noteResponseOk` сбрасывает. Длительность: при наличии `retryAfterMs` — оно плюс 500 мс запаса (`source: 'retry_after'`; `retryAfterMs` — «сырая» задержка из разбора `Retry-After` по RTY-3: запас добавляет только планировщик и ровно один раз), иначе `pauseMs × pauseEscalation^(consecutive − 1)` (`source: 'fallback'`); фактическая пауза обрезается потолком `maxPauseMs`. Если `requestedMs > maxPauseMs`, вызывающий запрос завершается ошибкой, не дожидаясь паузы (§5.8).

Ссылки на таймеры:

- всегда `unref` — таймеры истечения окон и таймауты попыток (это учёт);
- таймеры, от которых зависит прогресс ждущих (`spacingTimer`, таймеры паузы), держат `ref`, пока в очереди есть хоть один ждущий и не задан `unrefTimers: true`; когда очередь пустеет или задан `unrefTimers`, они переводятся в `unref` (`timer.unref()`), при появлении ждущего — обратно в `ref`. С `unref` при ждущих сценарий «скрипт ждёт поставленный в очередь запрос при пустом event loop» завершился бы до ответа; с безусловным `ref` процесс висел бы до 60 с после последнего запроса. Потребитель ставит `true`.

| ID | Требование |
|---|---|
| SCH-1 | Старты не ближе `minIntervalMs` друг к другу; при `minIntervalMs: 0` — не больше `budgetSecond` в скользящую секунду и `budgetMinute` в скользящую минуту |
| SCH-2 | Внутри уровня — FIFO; старший уровень всегда впереди |
| SCH-3 | Пауза блокирует все старты (GraphQL, ретраи, OAuth, все клиенты планировщика); повторный вызов во время паузы не укорачивает её |
| SCH-4 | Прерывание в очереди удаляет ждущего: ноль стартов, `reason` пробрасывается |
| SCH-5 | `scheduler.close()` отклоняет ждущих `ShikimoriClientClosedError` и очищает все таймеры; действует на все клиенты, делящие планировщик |
| SCH-6 | Под `src/scheduler/**` нет чтений `Date`/`performance`; чистые функции `transport/retry.ts` (backoff, разбор `Retry-After`) получают `now` параметром; единственное чтение часов transport-цикла — в `client.ts` (grep-тест) |
| SCH-7 | Флаги `ref`/`unref` — по правилу выше; проверяется тестом с подменой таймеров |
| SCH-8 | Счётчик подряд идущих 429 — в планировщике: растёт от `noteRateLimited`, сбрасывается первым `noteResponseOk`; эскалация `pauseMs × pauseEscalation^(n − 1)` до `maxPauseMs` |
| SCH-9 | `acquire()` после `close()` отклоняется `ShikimoriClientClosedError` |

### 5.8 Ретраи и таймауты

| ID | Требование |
|---|---|
| RTY-1 | Ретраятся: сетевые ошибки (`fetch` отверг, вызывающий не прерывал), таймаут попытки, обрыв тела ответа, HTTP 5xx, HTTP 429. Не ретраятся: GraphQL-ошибки (валидация, коэрсация, резолвер, глубина, бюджет), HTTP 4xx кроме 401/429, прерывание вызывающим, документы-мутации, все вызовы OAuth |
| RTY-2 | Backoff: `min(initialMs × multiplierⁿ + U[0, initialMs × multiplierⁿ), maxDelayMs)`, n = 0..retries−1; источник случайности инъецируется. Суммарное ожидание по умолчанию ≤ 7 с |
| RTY-3 | `Retry-After`: секунды или HTTP-date (текущее время передаётся в разбор параметром `now`); разбор даёт «сырую» задержку без запаса. Пауза планировщика = `min(d, maxPauseMs)`, где `d` — требуемая пауза: валидное значение плюс 500 мс запаса (запас добавляет только планировщик, §5.7 — ровно один раз), иначе fallback-эскалация: невалидное значение, прошедшая дата или `0` (нулевая задержка не сообщает, когда снимется лимит). Если `d > maxPauseMs`, запрос завершается ошибкой с `retryAfterMs = d` (`ShikimoriRateLimitError` для 429, `ShikimoriServerError` для 5xx) — без ретрая |
| RTY-4 | 429 без `Retry-After`: пауза `pauseMs × pauseEscalation^(подряд_идущие_429 − 1)` — счётчик ведёт планировщик (SCH-8), сбрасывается первым **полученным** ответом со статусом не 429; транспортная ошибка (сетевая, таймаут — ответа не было) счётчик не сбрасывает. Если требуемая пауза больше `maxPauseMs` или бюджет ретраев исчерпан — `ShikimoriRateLimitError` с `retryAfterMs` |
| RTY-5 | Таймаут — на попытку, через `AbortController` с **отменяемым** таймером (шов таймеров), объединённым с сигналом вызывающего через `AbortSignal.any`. `AbortSignal.timeout` не используется: его нельзя отменить и замокать |
| RTY-6 | Таймаут покрывает и чтение тела (`await res.json()` под тем же сигналом); дефолтные 300 с undici никогда не наступают |
| RTY-7 | HTTP 503 с `Retry-After` → глобальная пауза по правилу RTY-3, затем обычная обработка 5xx |
| RTY-8 | `deadlineMs` (опция вызова) ограничивает всё время вызова — очередь, паузы, backoff и попытки. По истечении вызов завершается `ShikimoriTimeoutError` независимо от состояния: действует таймер дедлайна через шов таймеров, без чтения часов |
| RTY-9 | Ошибки чтения тела: обрыв соединения или потока при чтении (reset, усечённый gzip) → `ShikimoriNetworkError` (ретраится); синтаксическая ошибка JSON на полностью прочитанном теле → `ShikimoriInvalidResponseError` (не ретраится). Признак — класс ошибки: `SyntaxError` → `invalid_response`, иначе → `network_error` |

Значения по умолчанию и обоснование:

| Опция | По умолчанию | Почему |
|---|---|---|
| `timeoutMs` | 30 000 | Контракт потребителя; латентность ~0,3 с |
| `retries` | 3 | Потребитель. При 20 % connect-ошибок отказ после ретраев ≈ 0,2⁴ ≈ 0,16 % |
| `backoff` | 500·2ⁿ + U[0, 500·2ⁿ), n = 0..2, потолок 8 000 | Потребитель |
| `requestsPerSecond` / `requestsPerMinute` | 5 / 90 | Документация |
| `headroom` | 0.2 → 4 / 72 | Бюджет общий на IP; заголовков лимита в ответах нет |
| `minIntervalMs` | 1 000 | Пейсинг потребителя; 60 rpm с запасом к 90 |
| `pauseMs`, `pauseEscalation`, `maxPauseMs` | 10 000, 2, 60 000 | Потребитель — 10 с; доки — «постепенно увеличивайте интервал» |
| `priority` | запрос — `interactive`, helper'ы — `background`, OAuth и refresh — `user` | Потребитель: одиночные вызовы обычно инициированы пользователем, массовые — фоновые |
| `deadlineMs` | не задан | Синхронизации потребителя долго ждут в очереди; при необходимости вызов ограничивается `signal` |
| `errorPolicy` | `'none'` | Частичные данные могли бы молча испортить синхронизацию |
| `refreshSkewMs` | 60 000 | Access живёт 86 400 с |

### 5.9 Ошибки

```ts
export type ShikimoriErrorCode =
  | 'invalid_argument' | 'dependency_missing' | 'client_closed'
  | 'network_error' | 'timeout'
  | 'rate_limited' | 'server_error' | 'http_error' | 'forbidden' | 'unexpected_redirect'
  | 'invalid_response' | 'unauthorized' | 'graphql_error' | 'oauth_error' | 'snapshot_error';

export abstract class ShikimoriError extends Error {
  readonly code: ShikimoriErrorCode;
  readonly retryable: boolean;          // свойство класса, а не «остаток бюджета»
  readonly url?: string;                // origin + path, никогда — query string
  readonly attempts?: number;
  readonly status?: number;
  readonly requestId?: string;          // X-Request-Id, если пришёл
  readonly backendHint?: 'django' | 'native' | null;   // из Set-Cookie ab_test; диагностика, не контракт
  readonly retryAfterMs?: number;
}

export class ShikimoriArgumentError     extends ShikimoriError {}   // invalid_argument
export class ShikimoriDependencyError   extends ShikimoriError {}   // dependency_missing
export class ShikimoriClientClosedError extends ShikimoriError {}   // client_closed
export abstract class ShikimoriTransportError extends ShikimoriError {}  // cause = отвергнувший fetch
export class ShikimoriNetworkError extends ShikimoriTransportError {}   // network_error
export class ShikimoriTimeoutError extends ShikimoriTransportError {}   // timeout
export class ShikimoriRateLimitError    extends ShikimoriError {}   // rate_limited
export class ShikimoriServerError       extends ShikimoriError {}   // server_error
export class ShikimoriHttpError         extends ShikimoriError {}   // http_error | forbidden | unexpected_redirect
export class ShikimoriInvalidResponseError extends ShikimoriError {}   // invalid_response
export class ShikimoriAuthError         extends ShikimoriError { reauthRequired: boolean }   // unauthorized
export class ShikimoriGraphQLError      extends ShikimoriError {     // graphql_error
  phase: 'request' | 'execution';       // по наличию ключа data
  errors: readonly GraphQLErrorItem[];
  data: unknown;
  hint: 'depth_exceeded' | 'result_budget_exceeded' | null;
}
export class ShikimoriOAuthError extends ShikimoriError {           // oauth_error
  kind: OAuthErrorKind; temporary: boolean; oauthError?: string; errorDescription?: string;
}
export type SnapshotErrorKind =
  | 'io' | 'manifest_unsupported' | 'manifest_corrupt'
  | 'projection_mismatch' | 'archive_limit' | 'format_limit';
export class ShikimoriSnapshotError extends ShikimoriError {        // snapshot_error
  kind: SnapshotErrorKind;
  path?: string;                        // абсолютный путь; undefined, когда файловой операции не было
  operation?: 'mkdir' | 'readdir' | 'read' | 'write' | 'rename' | 'archive';
}
```

Правила: каждый класс задаёт `name` и безопасен для `instanceof`; `cause` заполняется для сетевых ошибок; helper `systemErrorCode(err)` идёт по цепочке `cause` — начиная с `cause` библиотечной ошибки, сами `ShikimoriError` пропускаются — до первого строкового `code` (например, `ECONNRESET`, `UND_ERR_CONNECT_TIMEOUT`); для ошибки без системного кода в цепочке возвращает `undefined`.

| Ситуация | Класс / `code` | Ретрай |
|---|---|---|
| `fetch` отверг, вызывающий не прерывал (ECONNREFUSED/RESET, TLS, DNS, connect timeout) | `ShikimoriNetworkError` / `network_error` | да |
| Таймаут попытки (заголовки или тело) | `ShikimoriTimeoutError` / `timeout` | да |
| Обрыв тела посреди чтения (усечённый gzip, reset) | `ShikimoriNetworkError` | да |
| 2xx, тело полностью прочитано, но это не JSON | `ShikimoriInvalidResponseError` / `invalid_response` | нет |
| Прерывание вызывающим | `signal.reason` как есть | нет |
| HTTP 429 | `ShikimoriRateLimitError` / `rate_limited`, `retryAfterMs` | да, после глобальной паузы, в бюджете |
| HTTP 503 + `Retry-After` | глобальная пауза (RTY-3), затем как 5xx; `Retry-After` больше `maxPauseMs` → `ShikimoriServerError` с `retryAfterMs` | да; нет при превышении потолка |
| HTTP 5xx, в т. ч. HTML от Cloudflare 520/522/524 | `ShikimoriServerError` / `server_error` | да |
| HTTP 403 (plain text `error code: 1010`) | `ShikimoriHttpError` / `forbidden`, подсказка проверить `userAgent` | нет |
| HTTP 401, провайдер может обновить, ещё не обновляли | refresh + один повтор (не считается) | — |
| HTTP 401 дважды или обновление невозможно | `ShikimoriAuthError` / `unauthorized`, `reauthRequired` | нет |
| HTTP 400/404/405/413/422 | `ShikimoriHttpError` / `http_error`; для 404/405 — подсказка проверить `baseUrl`/`graphqlEndpoint` | нет |
| HTTP 3xx (не проследован) | `ShikimoriHttpError` / `unexpected_redirect` | нет |
| 2xx с телом не-GraphQL (HTML, text) | `ShikimoriInvalidResponseError` / `invalid_response` | нет |
| 200, JSON без `data` и без `errors` | `ShikimoriInvalidResponseError` | нет |
| 200, только `errors` (валидация, коэрсация, `Invalid GraphQL payload`, `Query depth exceeds 5`) | `ShikimoriGraphQLError`, фаза `request` | нет |
| 200, `data: null` + `errors` (`Invalid IDs`, `Query result budget exceeded`) | `ShikimoriGraphQLError`, фаза `execution`, `hint` | нет |
| 200, частичные `data` + `errors` | `'none'`: `ShikimoriGraphQLError` с `.data`; `'all'`: данные | нет |
| Приватная операция без токена (`auth: 'required'`) | `ShikimoriAuthError` до I/O | — |
| Документ-мутация + сеть/5xx | тот же класс, `attempts = 1` | нет |
| Документ-subscription | `ShikimoriArgumentError` | нет |
| Ожидал в очереди при `close()` | `ShikimoriClientClosedError` / `client_closed` | — |
| `DocumentNode` без установленного `graphql` | `ShikimoriDependencyError` / `dependency_missing` | нет |
| Файловый сбой, чужой/неподдерживаемый манифест, несовпадение проекции, лимит формата или лимит архива в подгруппе снапшотов (§5.14) | `ShikimoriSnapshotError` / `snapshot_error`, `kind` — `io`, `manifest_unsupported`, `manifest_corrupt`, `projection_mismatch`, `archive_limit`, `format_limit`; `retryable: true` только у `io` | нет |

Фаза ошибки определяется по наличию ключа `data`, а не по `path`: одна из реализаций ставит `path` и на ошибках валидации (§3.4).

Статусы 4xx классифицируются по коду независимо от формы тела (в том числе HTML или plain text от Cloudflare и Rails): тело не разбирается и в сообщение не попадает. `invalid_response` относится только к 2xx, тело которых не интерпретируется как GraphQL-ответ.

| ID | Требование |
|---|---|
| ERR-1 | Каждая строка таблицы реализована; тексты `message` — статические, без тела ответа, токенов, кодов, верификаторов и query string |
| ERR-2 | `url` содержит только origin + path; `X-Request-Id` и `backendHint` проставляются, когда есть |
| ERR-3 | `hint` проставляется по точному совпадению сообщений `Query depth exceeds 5` / `Query result budget exceeded` (единственное разрешённое сопоставление по тексту) |
| ERR-4 | Публикуемый список кодов зафиксирован тестом; добавление кода — minor, переименование/удаление — major |

### 5.10 Авторизация и OAuth

```ts
export interface AuthProvider {
  getAccessToken(options?: { signal?: AbortSignal }): Promise<string | null>;   // null = анонимно; может обновить заранее
  readonly currentAccessToken: string | null;                                  // без I/O
  refresh?(options?: { signal?: AbortSignal }): Promise<string>;                // не больше одного раза на запрос после 401
}
export class StaticAuthProvider implements AuthProvider { constructor(token: string) }

export interface TokenSet {
  accessToken: string;
  tokenType: 'Bearer';
  scope: string;
  refreshToken?: string;
  expiresAt: number | null;             // created_at × 1000 + expires_in × 1000 (часы сервера); null, если expires_in нет
}
export interface TokenStore {
  load(): Promise<TokenSet | null>;
  save(tokens: TokenSet): Promise<void>;
  clear(): Promise<void>;
}
export class MemoryTokenStore implements TokenStore {}

export type ShikimoriScope = 'user_rates' | 'comments' | 'topics' | 'email' | 'messages' | 'content' | 'clubs' | 'friends' | 'ignores';
export const SHIKIMORI_SCOPES = { userRates: 'user_rates', comments: 'comments', topics: 'topics', email: 'email',
  messages: 'messages', content: 'content', clubs: 'clubs', friends: 'friends', ignores: 'ignores' } as const;

export interface OAuthClientCredentials { clientId: string; clientSecret?: string }   // без секрета — публичный клиент
export interface PendingAuthorization {
  url: string; state: string; codeVerifier: string; codeChallenge: string;
  redirectUri: string; scopes: readonly string[];
}

export class ShikimoriOAuth {            // только token/revoke; одна попытка на вызов
  beginAuthorization(p: { clientId: string; redirectUri: string; scopes: readonly string[] }): PendingAuthorization;
  completeAuthorization(pending: PendingAuthorization, input: { callbackUrl: string } | { code: string },
    credentials: OAuthClientCredentials, options?: { timeoutMs?: number; signal?: AbortSignal }): Promise<TokenSet>;
  exchangeCode(p: { ...credentials; code: string; redirectUri: string; codeVerifier?: string }, options?): Promise<TokenSet>;
  refreshToken(p: { ...credentials; refreshToken: string }, options?): Promise<TokenSet>;
  revoke(p: { ...credentials; token: string }, options?): Promise<void>;
}

export type AuthStatus = 'anonymous' | 'authorized' | 'reauth_required';
export class ShikimoriAuth implements AuthProvider {
  constructor(options: { oauth: ShikimoriOAuth; credentials: OAuthClientCredentials; tokenStore: TokenStore;
    refreshSkewMs?: number; refreshRecovery?: 'none' | 'confidential'; logger?; onEvent? });
  readonly status: AuthStatus;
  readonly tokens: TokenSet | null;
  beginAuthorization(p: { redirectUri: string; scopes: readonly string[] }): PendingAuthorization;
  completeAuthorization(pending: PendingAuthorization, input: { callbackUrl: string } | { code: string }): Promise<TokenSet>;
  getAccessToken(options?: { signal?: AbortSignal }): Promise<string | null>;
  refresh(options?: { signal?: AbortSignal }): Promise<string>;
  revoke(): Promise<void>;
}
```

Классы авторизации (`ShikimoriOAuth`, `ShikimoriAuth`, `TokenStore`, `MemoryTokenStore`,
`SHIKIMORI_SCOPES` и их типы) экспортируются из подпути `./oauth` (D-0023); основной
вход `.` экспортирует только `AuthProvider` и `StaticAuthProvider`, нужные для поля
`client.auth`.

Сетевые формы:

- Authorize URL: `GET {base}/oauth/authorize?client_id&redirect_uri&response_type=code&scope=<через пробел>&state&code_challenge&code_challenge_method=S256`.
- Token: `POST {base}/oauth/token`, `application/x-www-form-urlencoded`. Обмен кода: `grant_type=authorization_code`, `client_id`, `redirect_uri`, `code`, `code_verifier`, `client_secret` для конфиденциального. Refresh: `grant_type=refresh_token`, `client_id`, `refresh_token`, `client_secret` для конфиденциального. Revoke: `POST {base}/oauth/revoke`, `token` + аутентификация клиента, ожидается `200 {}`.
- `redirect_uri` передаётся байт-в-байт. PKCE отправляется всегда, включая конфиденциальных клиентов `[доки]`.
- Все вызовы: приоритет `user`, одна попытка, без ретраев, 429 ставит паузу планировщику. `timeoutMs` переопределяется на вызов (колбэк десктопа потребителя живёт 15 с).

PKCE и state (`node:crypto`): верификатор `randomBytes(32).toString('base64url')` (43 символа); challenge `base64url(sha256(verifier))`; state `randomBytes(16).toString('base64url')`, сравнение `timingSafeEqual`.

Single-flight refresh:

```
refresh():  если inFlight → вернуть inFlight
            inFlight = doRefresh().finally(() => inFlight = undefined); вернуть inFlight
doRefresh():
  rt = tokens.refreshToken, иначе бросить AuthError(reauthRequired)
  set = await oauth.refreshToken({ refreshToken: rt })          // ровно один запрос
  set.refreshToken ??= rt                                        // RFC: сервер может не вернуть новый
  tokens = set; await tokenStore.save(set)                       // сохранить ДО резолва
  вернуть set.accessToken
```

- `invalid_grant` при refresh → статус `reauth_required`, `await tokenStore.clear()`, бросок `ShikimoriAuthError { reauthRequired: true }`; все ждущие получают тот же отказ.
- Временная ошибка (сеть, таймаут, 5xx, 429) → токены не трогаются, бросок `ShikimoriOAuthError { temporary: true }`. Автоматический повтор запрещён — **кроме** окна восстановления ниже.
- `getAccessToken()`: один раз загружает хранилище (single-flight); обновляет, если `expiresAt − now < refreshSkewMs`; возвращает `null`, когда токенов нет или статус `reauth_required`, — публичные запросы в режиме `auto` продолжают работать анонимно.
- `revoke()` ждёт завершения всех операций с токенами (загрузка хранилища, обмен кода, refresh), затем отзывает токен и очищает хранилище: при наличии `refresh_token` отзывается он (RFC 7009: отзыв refresh-токена аннулирует весь grant), иначе — `access_token`; состояние → `anonymous`. `[доки RFC 7009]`, проверка — L4.
- Сериализация: все операции с токенами — загрузка хранилища, `completeAuthorization`, `refresh`, `revoke` — проходят через одну очередь внутри `ShikimoriAuth`; `completeAuthorization` сохраняет `TokenSet` в хранилище до резолва, как и refresh.
- Сигналы: общий refresh и загрузка хранилища не привязаны к сигналу одного запроса — `auth.refresh()` выполняется без сигнала вызывающего; `getAccessToken({ signal })` учитывает сигнал только для ожидающего запроса (он может уйти, refresh продолжится).

Окно восстановления (конфиденциальный клиент, `[доки]`): `refreshRecovery: 'confidential'` (по умолчанию, если есть `clientSecret`). Если запрос refresh завершился **без ответа сервера** (сеть/таймаут) и с момента его старта прошло не более 30 с — разрешён ровно один повтор того же запроса с тем же `refresh_token`. Сервер возвращает ту же пару. Для публичного клиента повтор запрещён; после ответа сервера с ошибкой — тоже.

Состояния: `anonymous → authorized` (после `completeAuthorization` или загрузки хранилища); `authorized → reauth_required` по `invalid_grant` (хранилище очищается, событие `reauth_required` один раз); `reauth_required → authorized` после новой авторизации; любое → `anonymous` по `revoke()`.

Соответствие ответов OAuth (`ShikimoriOAuthError.kind`):

| Ответ | `kind` | `temporary` |
|---|---|---|
| 400 `invalid_grant`, refresh | `reauth_required` | нет |
| 400 `invalid_grant`, обмен кода | `invalid_grant` | нет |
| 401 `invalid_client` | `invalid_client` (ошибка конфигурации) | нет |
| 400 `invalid_request` / `unsupported_grant_type` / `invalid_scope` | `rejected` | нет |
| Колбэк с `error=access_denied` | `access_denied` | нет |
| Колбэк с несовпавшим `state` | `state_mismatch` | нет |
| 429 | `rate_limited` | да |
| 5xx | `server_error` | да |
| Сеть / таймаут | `network_error` / `timeout` | да |
| 2xx с телом не той формы | `invalid_response` | нет |
| 3xx или иной статус | `unexpected_status` | нет |

`oauthError` и `errorDescription` берутся из JSON-тела, при отсутствии — из параметров заголовка `WWW-Authenticate`.

| ID | Требование |
|---|---|
| AUTH-1 | Ни один вызов `/oauth/token` не ретраится (кроме окна восстановления); число запросов на вызов ровно 1 — утверждается подсчётом в контрактных тестах |
| AUTH-2 | Параллельные 401 от N запросов дают **один** refresh; новый refresh-токен сохраняется **до** старта любого повтора |
| AUTH-3 | Временная ошибка refresh сохраняет токены; `invalid_grant` очищает хранилище и переводит в `reauth_required` |
| AUTH-4 | `auth: 'required'` без токена → `ShikimoriAuthError` до любого I/O; встроенные приватные операции имеют `auth: 'required'` по умолчанию |
| AUTH-5 | PKCE S256 и state генерируются на каждую авторизацию заново; `completeAuthorization` сверяет `state` и извлекает `code` из URL колбэка или принимает код вручную (OOB) |
| AUTH-6 | `redirect_uri` — точная строка, без нормализации |
| AUTH-7 | `TokenSet` не имеет кастомного `toJSON()` (сериализация для хранилища потребителя работает); гарантия «без секретов в выводе» распространяется на собственные пути вывода библиотеки |
| AUTH-8 | Окно восстановления: только конфиденциальный клиент, только отсутствие ответа сервера, ≤ 30 с, ровно один повтор |
| AUTH-9 | `client_credentials` не реализуется: не документирован, для GraphQL анонимен |
| AUTH-10 | Операции с токенами сериализуются одной очередью; `completeAuthorization` сохраняет `TokenSet` до резолва; `revoke()` ждёт прочих операций, отзывает пару через `refresh_token` (или `access_token`), очищает хранилище, состояние → `anonymous` |
| AUTH-11 | Сигнал вызывающего не прерывает общий refresh и загрузку хранилища; прерывается только ожидание в конкретном запросе |

### 5.11 Встроенные операции и helper'ы

Документы лежат в `src/operations/*.graphql`; подпуть `./operations` экспортирует `<Name>Document`, типы `<Name>Query` и `<Name>QueryVariables`, а также типизированные функции.

| Операция | Переменные, связанные в документе | Auth | Ограничения |
|---|---|---|---|
| `Genres` | `$entryType: GenreEntryTypeEnum!` | auto | |
| `AnimesOrderedById`, `MangasOrderedById` | `$page = 1`, `$limit = 50`, `$order = id`, все фильтры | auto | Карточная проекция (≤ 10 полей) — проходит бюджет при 50 `[проба]` |
| `AnimeByIds`, `MangaByIds` | `$ids: String!`, `$limit = 50` | auto | Карточная проекция |
| `AnimeDetails`, `MangaDetails` | `$ids: String!`, `$limit = 10` | auto | «Тяжёлые» поля; функция-обёртка режет по 10 id `[проба]` |
| `AnimeCharacters` | `$ids: String!`, `$limit = 10` | auto | Роли персонажей без описаний (глубина ровно 5; без `description`/`descriptionHtml`/`rolesRu`); обёртка режет по 10 id |
| `CharactersByIds`, `PeopleByIds` | `$ids: String!` / `$ids: [ID!]!` | auto | |
| `CurrentUser` | — | **required** | |
| `OwnUserRates` | `$userId`, `$targetType`, `$status`, `$order`, `$page = 1`, `$limit = 50` | **required** | |

Правила встроенных документов: `limit` задаётся в документе (серверный дефолт — 2); глубина ≤ 5; никакой документ не выбирает `relationEn`/`relationRu`; `userRate` встречается только в документах с `required`. Конкурсы не входят в минимум — потребитель пишет свой документ.

Helper'ы:

- **`paginate`** — `AsyncIterable` страниц; общего количества нет, поэтому остановка на «короткой» (`< limit`) или пустой странице. Страницы идут последовательно, каждая — через планировщик. Вызывающий должен использовать стабильный `order`; встроенные документы пагинации фиксируют `order = id`. Настройки: `extract`, `limit`, `startPage`, `maxPages`, `priority: 'background'`, `signal`. Защита от молчаливого обрезания: `settings.limit` — положительное число ≤ 50 (`invalid_argument` иначе); если полученная страница **длиннее** `settings.limit`, документ затребовал больше, чем задано, — `invalid_argument` вместо преждевременной остановки (сервер обрезает `limit` без ошибки).
- **`byIds`** — дедупликация id; нецифровые id попадают в `invalid` (сервер валит весь запрос на `abc`); чанки по `chunkSize` (по умолчанию 50; для «тяжёлых» деталей и ролей персонажей — 10; для документов потребителя с `contests` — не больше 10 по лимиту сервера); `missing = запрошено − получено`; результат — в порядке запрошенных id. **Адаптивное деление**: если чанк получил `Query result budget exceeded`, чанк делится пополам и обе половины выполняются заново (это новый запрос, не повтор); глубина деления ограничена размером 1; если и одиночный id даёт бюджетную ошибку — она пробрасывается.
- **Скаляры-списки** (`helpers/scalars.ts`): `listFilter(values)` (`['tv', '!movie']` → `'tv,!movie'`), `idsString(ids)`, типизированные обёртки с литеральными union'ами, скопированными из описаний скаляров в SDL: `animeKindList`, `animeStatusList`, `durationList`, `mangaKindList`, `mangaStatusList`, `mylistList`, `originList`, `ratingList`, `seasonList`.

Свои документы потребителя:

- **С кодогенерацией** (в проекте потребителя): `schema: 'node_modules/shikimori-client/schema/shikimori.schema.graphql'` (физический путь по карте `exports` §4.2; независимо от раскладки — `require.resolve('shikimori-client/shikimori.schema.graphql')`), `scalars` — `SHIKIMORI_SCALARS` из `shikimori-client/schema`, остальные настройки §4.8 (D-0028); результат — `TypedDocumentString`, который `request()` принимает структурно.
- **Без кодогенерации**: `defineDocument` или простая строка (`Promise<Record<string, unknown>>`).
- **`DocumentNode`**: печатается через ленивый `import('graphql')`.

| ID | Требование |
|---|---|
| DOC-6 | Все операции таблицы экспортируются с типами результата и переменных; `codegen:check` чист |
| DOC-7 | Функции-обёртки гарантируют `auth: 'required'` для приватных операций и размер чанка для деталей |
| DOC-8 | `paginate` останавливается на короткой/пустой странице; `maxPages` ограничивает; `settings.limit` валидируется (≤ 50, > 0); страница длиннее `settings.limit` → `invalid_argument` |
| DOC-9 | `byIds`: дедупликация, `invalid`, `missing`, порядок результата, чанкование, адаптивное деление |
| DOC-10 | Стражи снимка (§4.8) зелёные |
| DOC-11 | Скаляры-списки: `listFilter` (`['tv', '!movie']` → `'tv,!movie'`) и `idsString` формируют строки-списки сервера; литеральные union обёрток (`animeKindList` и др.) совпадают с описаниями скаляров в SDL снимка |

### 5.12 Наблюдаемость

```ts
export interface ShikimoriLogger {            // все методы опциональны; отсутствует = no-op
  debug?(message: string, fields?: ShikimoriLogFields): void;
  info?(message: string, fields?: ShikimoriLogFields): void;
  warn?(message: string, fields?: ShikimoriLogFields): void;
  error?(message: string, fields?: ShikimoriLogFields): void;
}

export type ShikimoriEvent =
  | { type: 'request_queued';    callId; operationName?; priority }
  | { type: 'request_start';     callId; attempt; operationName?; priority; waitedMs; auth: 'anonymous' | 'token' }
  | { type: 'request_end';       callId; attempt; status; durationMs; outcome: 'ok' | 'graphql_error' | 'retryable' | 'fatal'; code?; backendHint? }
  | { type: 'request_retry';     callId; attempt; delayMs; code; strategy: 'backoff' | 'rate_limit_pause' | 'auth_refresh' }
  | { type: 'rate_limited';      pauseMs; requestedMs; source: 'retry_after' | 'fallback'; consecutive; retryAfterMs? }
  | { type: 'auth_refresh_start' }
  | { type: 'auth_refresh_end';  ok; kind? }
  | { type: 'reauth_required' }
  | { type: 'oauth_call';        grant: 'authorization_code' | 'refresh_token' | 'revoke'; status?; ok; durationMs; kind? };
```

| ID | Требование |
|---|---|
| OBS-1 | `logger` — диагностика для человека, `onEvent` — типизированная телеметрия (счётчики, гистограммы); `callId` связывает их. `noopLogger` экспортируется публично — для явного «без логов» |
| OBS-2 | Красная зона: `Authorization`, `Cookie`, `Set-Cookie`, access/refresh токены, `client_secret`, код авторизации, `code_verifier`, `state`, любые query string. Заголовки проходят только по allowlist (`content-type`, `content-length`, `retry-after`, `x-request-id`, `cf-ray`, `server`, `date`); тела не логируются никогда. Значения затираются рекурсивно по **точному** имени ключа (без учёта регистра и формы записи snake/camel): `authorization`, `proxy-authorization`, `cookie`, `set-cookie`, `token`, `access_token`, `refresh_token`, `client_secret`, `code_verifier`, `code_challenge`, `state`, `password`, `api_key`, `secret`. Поле `code` (код ошибки библиотеки) не затирается; авторизационный код среди полей событий не появляется никогда. Раскрываются только простые объекты и массивы: `Date` превращается в ISO-строку, прочие не-простые объекты (экземпляры классов, `Map`, `Set`) заменяются маркером `'[Object]'` — иначе секрет внутри экземпляра обходил бы шлюз. Цикл → `'[Circular]'`; общая (не циклическая) ссылка редактируется заново при каждом появлении |
| OBS-3 | Предупреждение один раз: `http:`-baseUrl вне loopback при `allowInsecureHttp: true`; UA, начинающийся с `Mozilla/` |
| OBS-4 | Юнит-тест: ни `message`/`toString()` ошибок, ни события не содержат значений из красной зоны; при этом поле `code` событий (`request_end`, `request_retry`) остаётся читаемым |

### 5.13 Совместимость с текущим клиентом потребителя

| Константа / решение `anime-media-center` | Опция `shikimori-client` |
|---|---|
| `SHIKIMORI_USER_AGENT = AnimeMediacenter/<version>` | `userAgent` |
| `SHIKIMORI_REQUEST_TIMEOUT_MS = 30_000` | `timeoutMs` (значение по умолчанию) |
| `SHIKIMORI_MIN_INTERVAL_MS = 1_000` | `rateLimit.minIntervalMs` (по умолчанию) |
| `SHIKIMORI_RETRIES = 3`, backoff `500·2ⁿ + jitter` | `retries`, `backoff` (по умолчанию) |
| 429 → пауза всего лимитера 10 с | `rateLimit.pauseMs` (по умолчанию) |
| OAuth-вызовы без ретраев | `ShikimoriOAuth` (встроено) |
| `fetchFn` | `fetch` |
| Приоритеты `user` > `interactive` > `background` | `Priority` |
| Таймеры `unref` | `unrefTimers: true` |
| `baseUrl` аргументом вызова | `RequestOptions.baseUrl` |
| Коды сбоев `not_found`, `invalid_response`, `bad_request`, `rate_limited`, `server_error`, `network_error` | `ShikimoriError.code`: `not_found` → `http_error` (404), `bad_request` → `http_error`/`unauthorized`/`oauth_error`, `network_error` → `network_error`/`timeout`; обёртка в `{ ok, code }` остаётся на стороне потребителя |

### 5.14 Подгруппа снапшотов

Экспорт данных аниме на локальный диск — единственное место пакета с записью на диск; ядро клиента остаётся без побочных эффектов. Подгруппа привязана к клиенту фабрикой в конструкторе, как `client.oauth` (`readonly snapshots: ShikimoriSnapshots`): запросы прогона идут через самого клиента — его планировщик, лимиты, ретраи и события `request_*`; запись идёт через порт файловой системы `SnapshotFs` (`src/snapshots/fs.ts` — единственный импортёр `node:fs`; низкоуровневые операции вводятся швом `NodeFileOps`). Фабрика подгруппы принимает внутренний шов времени (`Timers`) вторым аргументом — как у `ShikimoriScheduler` (D-0025); контрактные тесты идут через него без подмены глобальных часов.

**Прогон `anime(ids, options)`.** `ids` — `Iterable | AsyncIterable` идентификаторов (число или строка цифр); источник вычитывается целиком до любых запросов и записей — валидация (положительное безопасное целое) и дедупликация по числовому значению с сохранением порядка первого вхождения; отмена во время вычитки отклоняет прогон до создания папки. Проекции — `card | details | characters` (`ANIME_PROJECTIONS` — единый источник типа `AnimeProjection`): чанки по 50 (`projection: 'card'`, документ `AnimeByIds`), по 10 (`'details'`, по умолчанию, `AnimeDetails`) и по 10 (`'characters'`, `AnimeCharacters` — роли персонажей без описаний, `data` файла — `{ id, characterRoles }` как есть) id, строго последовательно; бюджетная ошибка чанка снимается адаптивным делением `byIds` (§5.11), GraphQL-ошибка чанка из нескольких id повторяется по одному id. Исход каждого id — статус `written | unchanged | failed | missing | skipped`; после трёх чанков подряд без единого `written`/`unchanged`/`missing` прогон останавливается: остальные id получают `skipped`, результат несёт `stoppedEarly: true`. Отмена сигналом и закрытие клиента отклоняют прогон исходной причиной, но перед отклонением манифест дозаписывается по факту — записанные файлы остаются описанными, повторный прогон сводит их через `unchanged`.

**Форматы.** Файл `<id>.shiki` — конверт `{ format, formatVersion, id, projection, fetchedAt, data }` (`data` — данные GraphQL-ответа как есть) в каноническом JSON: ключи объектов рекурсивно сортируются по порядку кодовых единиц UTF-16, массивы сохраняют порядок, отступ 2, в конце файла ровно один `\n`, UTF-8 без BOM; совместимости с RFC 8785 (JCS) нет и не заявляется. Равенство снапшотов — по содержимому без `fetchedAt`: актуальный файл не переписывается (идемпотентность локальная — по содержимому своих файлов; сервер ETag не отдаёт, §2.3). Манифест `manifest.json` — в духе BagIt (RFC 8493): для каждого файла `sha256`, длина и `fetchedAt`; записи по возрастанию id. Файл нашего формата с неподдерживаемой версией или с неизвестным именем проекции (строка вне `ANIME_PROJECTIONS`) определяется как неподдерживаемый, а не битый — прогон не перезаписывает его молча (`manifest_unsupported`); нестроковое значение `projection` — битое. Метки времени (`fetchedAt`, `generatedAt`) при чтении с диска обязаны иметь каноническую форму ISO 8601 UTC (`YYYY-MM-DDTHH:mm:ss.sssZ` — ровно то, что пишет библиотека), иначе файл или манифест — битый.

**Лимиты формата:** глубина канонического JSON ≤ 64, размер читаемого файла ≤ 64 МиБ — проверка по дескриптору до чтения содержимого; превышение — `ShikimoriSnapshotError` `format_limit` (§5.9). Те же потолки действуют на выходных данных: данные, дающие файл глубже 64 уровней или больше 64 МиБ, не записываются (`format_limit`, операция `write`; для тайтла — статус `failed`), а глубина существующего файла франшизы проверяется до запросов.

**Франшиза: `franchise(slug, options)`.** Снимок `details` несёт слаг `franchise` и рёбра `related` тайтла, но `related` — не состав франшизы (у тайтла бывает 4 записи в `related` при 30+ тайтлах во франшизе). Метод выгружает всех участников франшизы встроенной операцией `AnimesOrderedById` (фильтр `franchise`, `order = id`, страницы по 50 до короткой; приоритет `'background'` по умолчанию; `censored` передаётся серверу — без него тот скрывает тайтлы для взрослых) в один файл `franchise-<slug>.shiki` — конверт `{ format: 'shikimori-franchise-snapshot', formatVersion: 1, franchise, censored, fetchedAt, data: { animes } }` в том же каноническом JSON; `censored` (`boolean | null`) — переданный фильтр, `null` — не задавался. Файл вне `manifest.json` (манифест остаётся `formatVersion: 1` без новых ключей) и не зависит от проекции папки: прогон `anime()` не читает его и не берёт образцом. Слаг — 1–64 символа `[a-z0-9_]`, иначе `invalid_argument` до любого I/O. Существующий файл классифицируется дважды — до первого запроса и непосредственно перед записью: перезаписывается только валидный файл того же формата, той же версии и того же слага (иная версия — `manifest_unsupported`; чужой формат, битый JSON, неверная форма или другой слаг — `manifest_corrupt`); равное содержимое без `fetchedAt` — `unchanged` без записи, с фактами (`fetchedAt`, `bytes`, `sha256`) из байтов на диске. Пустой ответ — `missing` без записи. Потолок — 100 непустых страниц (свыше — `invalid_argument`); сумма собранных страниц больше 64 МиБ останавливает пагинацию. До последней страницы ничего не пишется: отмена и закрытие клиента отклоняют вызов исходной причиной — файл либо цел, либо его нет.

**Архив: `archive(dir, options)` и опция `archive` прогона.** Архив `.tar.gz` — поток ustar (POSIX) в одном члене gzip, собирается вручную поверх стабильных `node:zlib` и `node:stream/promises` (§4.1); заголовки записей фиксированы (`mtime` 0, `uid`/`gid` 0, `mode` 0644), поэтому одинаковая папка даёт одинаковый архив в пределах одной версии Node — байты deflate зависят от сборки zlib, байтовое равенство между версиями Node не гарантируется. Первая запись — `manifest.json`, далее файлы снапшотов по возрастанию id, затем файлы франшиз `franchise-<slug>.shiki` по возрастанию слага; каталоги, симлинки и чужие файлы отсеиваются при листинге; пустая папка — валидный архив без записей (число записей не лимитировано). Архив аддитивен: файлы снапшотов и манифест остаются на диске; лимиты формата (имя записи ≤ 100 октетов, размер записи ≤ 8 ГиБ − 1) — `archive_limit`.

**Атомарная запись.** Каждый файл пишется во временный файл в целевой папке (флаг `wx` — чужой временный файл не перезаписывается) и заменяет цель через `rename` в пределах тома; `rename` при `EPERM`/`EBUSY`/`EACCES` повторяется с нарастающими паузами (ограничение Windows). При сбое и отмене удаляется только временный файл, созданный библиотекой; коллизия временного имени означает чужой файл на пути — он не трогается: запись файла снапшота или манифеста берёт новое имя (до трёх попыток), упаковка архива завершается ошибкой `io`.

Константы, типы и правила форматов публикуются подпутём `./snapshots` (§4.2); формат закреплён golden-фикстурами, сгенерированными независимо от библиотеки (§6).

---

## 6. Матрица тестирования и критерии приёмки

Слои: **U** — unit (`node:test`, `mock.timers`), **C** — контракт (локальный `node:http`-дубль: задержки, чанкование, обрыв сокета, усечённый gzip; воспроизводит записанные тела обеих реализаций), **T** — типы (`tsc --noEmit` с ассертами присваивания), **P** — упаковка (`pnpm pack`, publint, attw, knip, установка тарболла во временные проекты), **S** — стражи снимка, **L** — живые (опционально, `SHIKIMORI_LIVE=1`, ≤ 3 запросов на прогон, вне PR-CI).

### 6.1 Unit

| ID | Поведение | Покрывает |
|---|---|---|
| U1 | Пейсинг: старты не ближе `minIntervalMs` | SCH-1 |
| U2 | Второе окно при `minIntervalMs: 0`: не больше 4 в скользящую секунду | SCH-1 |
| U3 | Минутное окно: не больше 72 в скользящую минуту | SCH-1 |
| U4 | Строгий приоритет, FIFO внутри уровня | SCH-2 |
| U5 | Пауза (`noteRateLimited`) блокирует все старты; повторный вызов во время паузы не укорачивает её | SCH-3 |
| U6 | Прерывание в очереди: ноль стартов, `reason` проброшен | SCH-4, API-9 |
| U7 | `close()` отклоняет ждущих, очищает таймеры | SCH-5, API-8 |
| U8 | Флаги `ref`/`unref`: истечения — всегда unref; пробуждения — по опции | SCH-7 |
| U9 | Последовательность backoff с инъецированным random; потолок; режимы jitter | RTY-2 |
| U10 | `Retry-After`: секунды, HTTP-date (будущая/прошедшая/невалидная), потолок | RTY-3 |
| U11 | Счётчик подряд идущих 429 в планировщике: эскалация паузы, сброс первым полученным не-429 ответом; транспортная ошибка не сбрасывает | RTY-4, SCH-8 |
| U12 | Сканер операций: анонимная форма, фрагмент в начале, ключевые слова в строках/комментариях, несколько операций, subscription | DOC-3, DOC-4 |
| U13 | Чистая матрица классификации (статус × форма тела) | ERR-1 |
| U14 | Редактирование секретов; поле `code` событий остаётся читаемым | OBS-2, OBS-4, AUTH-7 |
| U15 | Свойства ошибок, `name`, цепочка `cause`, `systemErrorCode` | ERR-1, ERR-2 |
| U16 | PKCE: верификатор 43 символа, challenge = base64url(sha256), кодирование URL | AUTH-5 |
| U17 | Разбор колбэка: код, несовпадение `state`, `access_denied` | AUTH-5 |
| U18 | Разбор `TokenSet`; соответствие ошибок OAuth из JSON, заголовка, ни того ни другого | AUTH-1 |
| U19 | Single-flight: N ждущих → один вызов; `save` до резолва; временная ошибка сохраняет токены; `invalid_grant` очищает хранилище | AUTH-2, AUTH-3 |
| U20 | Заблаговременный refresh по skew | — |
| U21 | Окно восстановления: в пределах 30 с → один повтор; вне предела / публичный клиент / ответ сервера с ошибкой → без повтора | AUTH-8 |
| U22 | `byIds`: чанкование, дедупликация, `invalid`, `missing`, порядок, comma/list | DOC-9 |
| U23 | `byIds`: адаптивное деление при бюджетной ошибке; одиночный id с ошибкой → проброс | DOC-9, ERR-3 |
| U24 | `paginate`: короткая страница, пустая страница, `maxPages` | DOC-8 |
| U25 | Валидация конструктора | API-1 |
| U26 | Под `scheduler/**` нет чтений `Date`/`performance`; `transport/retry.ts` получает `now` параметром; единственное чтение часов transport-цикла — в `client.ts` (grep-тест) | SCH-6 |
| U27 | Публичные async-методы не бросают синхронно: невалидные аргументы → rejected promise | API-4 |
| U28 | Снимок списка `ShikimoriErrorCode` и соответствия «класс → код» | ERR-4 |
| U29 | Функции-обёртки операций: приватные — `auth: 'required'`, детали режутся по 10 id, `paginate`-документы фиксируют `order = id` | DOC-7 |
| U30 | События: последовательность `request_queued → request_start → request_end`, поля `callId`/`attempt`/`outcome`, события ретрая, `rate_limited`, refresh и `oauth_call` | OBS-1 |
| U31 | Предупреждение один раз: `http:`-baseUrl вне loopback при `allowInsecureHttp: true`; UA с `Mozilla/` | OBS-3 |
| U32 | Машина состояний `ShikimoriAuth`: `revoke()` → `anonymous` с очисткой хранилища и ожиданием прочих операций; `reauth_required` → `authorized` после новой авторизации; `getAccessToken()` → `null` в `reauth_required`, `auto`-запрос продолжает анонимно; `completeAuthorization` сохраняет до резолва | AUTH-10 |
| U33 | `close()`: клиент с собственным планировщиком закрывает его, с инжектированным — нет; `abortInFlight`; запросы в очереди и в backoff отклоняются; `acquire()` после `scheduler.close()` отклоняется | API-8, API-10, API-11, SCH-5, SCH-9 |
| U34 | Сигнал вызывающего не прерывает общий refresh и загрузку хранилища | AUTH-11 |
| U35 | Скаляры-списки: `listFilter` с `!`-негацией, `idsString`, литеральные union обёрток | DOC-11 |
| U36 | Золотые фикстуры формата, сгенерированные независимо от библиотеки: снапшот и манифест — интерпретатором Python (`test/fixtures/snapshots/`), tar — внешними `tar` (GNU из Git Bash и bsdtar Windows, `test/fixtures/archive/`); вывод библиотеки сравнивается побайтово и по захардкоженным sha256 | §5.14 |
| U37 | Порт ФС `SnapshotFs`: атомарная запись (`wx`-временник + `rename`), повторы `rename` при `EPERM`/`EBUSY`/`EACCES`, владение временными файлами (чужой не удаляется), чтение с проверкой по дескриптору до чтения содержимого — инъекция кодов ОС через шов `NodeFileOps` | §5.14 |
| U38 | Оркестратор прогона: источник id (валидация, дедупликация, вычитка, отмена до создания папки), статусы тайтлов, досрочная остановка, дозапись манифеста при отмене и `close()`, распознавание файлов (`corrupt`/`unsupported`), `projection_mismatch`, лимиты `format_limit` | §5.14 |
| U39 | Архив: поля ustar-заголовка, рамка gzip (CRC-32, ISIZE), упаковка папки на реальной ФС во временной, `archive_limit`, отмена посреди упаковки | §5.14 |
| U40 | Interop: архив библиотеки распаковывается системным `tar` с побайтовой сверкой записей; там, где `tar` нет, — пропуск, гарант формата остаётся за U36 | §5.14 |
| U41 | Проекция `characters`: чанки 10, документ `AnimeCharacters` в запросе, `unsupported` для неизвестного имени проекции в файле, образце и манифесте. Файл франшизы: allowlist слага и имена файлов, разбор/равенство/золотая фикстура конверта, страницы и потолок 100 страниц (ровно 100 полных проходят, 101-я непустая — отказ), классификация существующего файла до запросов и перед записью (в том числе файл, появившийся во время пагинации), ранняя остановка по сумме страниц, отмена между страницами и при повторной проверке, `close()`, порядок записей архива с файлами франшиз. Потолок размера на записи — граница ровно/`+1` и байты UTF-8; канонические метки времени у всех трёх парсеров | §5.11, §5.14 |

### 6.2 Контрактные

| ID | Сценарий | Покрывает |
|---|---|---|
| C1 | Форма запроса: метод, путь, заголовки (`user-agent`, `accept`, `content-type`, `authorization`), тело, `operationName` | DOC-5, API-1 |
| C2 | Успех с gzip и cookies `ab_test`; `backendHint` | ERR-2 |
| C3 | Тела ошибок валидации обеих реализаций → фаза `request`, 1 запрос | ERR-1 |
| C4 | Ошибка резолвера `data: null` → фаза `execution` | ERR-1 |
| C5 | Ошибки коэрсации (литерал и переменная) | ERR-1 |
| C6 | Тело `Invalid GraphQL payload` | ERR-1 |
| C7 | `Query depth exceeds 5` и `Query result budget exceeded` → `ShikimoriGraphQLError` с `hint`, без ретрая | ERR-1, ERR-3, RTY-1 |
| C8 | 401 → один refresh на три параллельных 401 → успех; провайдер установлен после конструирования | AUTH-2, API-5, API-3 |
| C9 | 401 дважды → `AuthError(reauthRequired)` | API-6 |
| C10 | 401 без провайдера | API-6 |
| C11 | `auth: 'required'` без токена → `AuthError`, 0 запросов | AUTH-4 |
| C12 | 403 text `error code: 1010` → `forbidden`, 1 запрос | ERR-1, RTY-1 |
| C13 | 405 (`Allow: POST, OPTIONS`), 404 `{"error":"not_found"}` | ERR-1 |
| C14 | 302 не проследован → `unexpected_redirect` | ERR-1, §4.10 |
| C15 | 429 + `Retry-After` → глобальная пауза, видимая второму запросу | RTY-3, SCH-3 |
| C16 | 429 без заголовка → fallback-пауза, эскалация, затем `RateLimitError` | RTY-4 |
| C17 | 500/502/503 HTML → ретраи → `ServerError`, `attempts = 4` | RTY-1 |
| C18 | Connection refused → ретраи → `NetworkError` | RTY-1 |
| C19 | Сокет закрыт посреди тела → ретрай | RTY-1 |
| C20 | Медленные заголовки → `TimeoutError` | RTY-5, RTY-6 |
| C21 | Медленное тело → таймаут покрывает тело | RTY-6 |
| C22 | Прерывание в полёте → `reason` как есть, 1 запрос | API-9 |
| C23 | Прерывание в очереди → 0 запросов | API-9, SCH-4 |
| C24 | Документ-мутация: без ретраев на 5xx/сеть | RTY-1, DOC-3 |
| C25 | Смена `baseUrl` посреди полёта, завершающий `/`, префикс пути | API-2 |
| C26 | Поля формы token-эндпоинта по grant'ам (только `authorization_code` и `refresh_token`); публичный (без секрета) и конфиденциальный | AUTH-1, AUTH-6, AUTH-9 |
| C27 | Ошибки OAuth 400/401/429/500/мальформированное тело/3xx; число запросов = 1 | AUTH-1 |
| C28 | Revoke → `200 {}` | AUTH-1 |
| C29 | `close()` при ожидающих и in-flight запросах | API-8 |
| C30 | `errorPolicy` none/all на частичных данных | API-7 |
| C31 | `DocumentNode` с установленным и отсутствующим `graphql` | DOC-2, DOC-4 |
| C32 | Частичный успех: `data` + `errors` с `path` по одной реализации и без — по другой | API-7, ERR-1 |
| C33 | 503 + `Retry-After` → глобальная пауза, затем ретрай как 5xx | RTY-7 |
| C34 | `deadlineMs`: истекает в очереди, на паузе, в backoff и в полёте — `TimeoutError` в каждом состоянии | RTY-8 |
| C35 | 503 с `Retry-After` больше `maxPauseMs` → `ServerError` с `retryAfterMs`, без ретрая; пауза планировщика = `maxPauseMs` | RTY-3, RTY-7 |
| C36 | Обрыв потока при чтении тела → `NetworkError`, ретрай; невалидный JSON в полностью прочитанном теле → `InvalidResponseError`, без ретрая | RTY-9 |
| C37 | 401 у провайдера без метода `refresh` → `AuthError`, 1 запрос | API-6 |
| C38 | Токен ротирован параллельным запросом: 401 → повтор без refresh; не более двух повторов по 401 на запрос | API-5, API-6 |
| C39 | `http:` вне loopback без opt-in → `invalid_argument`, 0 запросов; loopback разрешён | API-1, API-2, §4.10 |
| C40 | Прогон снапшотов против дубля: чанки через планировщик, статусы тайтлов, отмена и закрытие клиента с дозаписью манифеста, архив после прогона; одни `ManualTimers` у планировщика клиента и у фабрики снапшотов (шов `Timers`) — без подмены глобальных часов | §5.14 |
| C41 | Проекция `characters` против дубля — запрос `AnimeCharacters` и файл с ролями; франшиза против дубля: страницы через планировщик, отмена на удержанной странице, архив папки с файлом франшизы | §5.14 |

### 6.3 Типы

| ID | Проверка | Покрывает |
|---|---|---|
| T1 | Тип результата выводится из документа | DOC-1 |
| T2 | Переменные: обязательные обязательны, опциональные можно опустить | DOC-1 |
| T3 | Строка → `Record<string, unknown>` | DOC-1 |
| T4 | `TypedDocumentString` из кодогенерации потребителя присваивается и выводит типы | DOC-1 |
| T5 | `DocumentNode` / `TypedDocumentNode` принимаются | DOC-2 |
| T6 | CJS/NodeNext-проект типизирует `import` и `require()`; ESM-проект — тоже; strict-проект с `skipLibCheck: false` и без установленного `graphql` — тоже | §4.2, DOC-2 |
| T7 | Подпуть `./snapshots`: константы форматов, типы конверта, манифеста, прогона, архива и франшизы; `client.snapshots` на `ShikimoriClient`; тождество union'ов `SnapshotErrorKind`/`SnapshotOperation` полям ошибки | §4.2, §5.9, §5.14 |

### 6.4 Упаковка и стражи

| ID | Проверка | Покрывает |
|---|---|---|
| P1 | Содержимое тарболла; ни один `.js` не импортирует внешние пакеты | §4.4 |
| P2 | publint, attw, knip — чисто; в `dist` нет top-level `await` и `import.meta` | §4.2 |
| P3 | `dist/**/*.d.ts` не содержит внешних спецификаторов | DOC-2, §4.8 |
| P4 | Тарболл установлен во временные ESM- и CJS-проекты; запрос обслужен локальным дублём | §4.2 |
| P5 | Скрипты CI (`codegen:check`, `schema:check`) идемпотентны | §4.8, §4.9 |
| S1 | Кастомные скаляры снимка (12) == ключи `SHIKIMORI_SCALARS` без `ID` | DOC-10 |
| S2 | Встроенные документы: без `@deprecated`, глубина ≤ 5, имена уникальны | DOC-6, DOC-10 |

### 6.5 Живые (опционально, вручную)

| ID | Проверка | Закрывает |
|---|---|---|
| L1 | Анонимные `genres` и `animes(ids)` | — |
| L2 | Живой SDL == снимок | A1 |
| L3 | 401 с заведомо неверным токеном → `AuthError` | API-6 |
| L4 | Полный OAuth-цикл на приложении владельца: PKCE, обмен кода, refresh, revoke | AUTH-1, AUTH-5, A3 |
| L5 | Глубина/бюджет на легаси-алиасе `/api/graphql` | A2 |

### 6.6 Критерии приёмки библиотеки

1. Все строки матрицы зелёные на Node 24 и Node 26, на Linux и Windows.
2. Покрытие `src/**` (кроме `src/generated/**`) — не ниже порогов §4.7.
3. `pnpm verify` (lint, format, typecheck, test, build, codegen:check, knip, pack:check, pack-smoke) — зелёный.
4. Документация из §4.9 обновлена по мере стадий (`docs-writer` на каждой стадии, а не одним заходом в конце).
5. Гейты обзора по правилам репозитория: `reviewer` для стадий с авторизацией, конкурентностью и публичным API; `security-auditor` после стадии авторизации; `reviewer-lite` для остальных и для повторных обзоров.

---

## 7. План реализации по стадиям

Каждая стадия: целевые тесты зелёные → полный прогон (`verifier`) → обзор нужного грейда. Новая логика идёт вместе с тестами; исправление дефекта начинается с падающего теста.

### Стадия 0 — Каркас и ворота toolchain

- **Файлы:** `package.json`, `tsconfig.json`, `tsconfig.build.json`, `eslint.config.js`, `.prettierrc`, `knip.json`, `lefthook.yml`, `pnpm-workspace.yaml`, `.editorconfig`, `.gitattributes`, `.gitignore`, `src/version.ts`, пустой `src/index.ts`, CI-воркфлоу, `scripts/pack-smoke.mjs`, `test/smoke/`.
- **Сделать:** пустой ESM-пакет собирается, пакуется и устанавливается во временные ESM- и CJS-проекты (T6, P1–P4); выбирается инструмент покрытия (§4.7).
- **Готово, когда:** `pnpm install`, `build`, `test`, `lint`, `pack:check` и pack-smoke зелёные **на Node 24 и 26** в CI; итог зафиксирован в `DECISIONS.md`.
- **Документы:** `AGENTS.md` проекта (правила §4), `CONTRIBUTING.md`.

### Стадия 1 — Ошибки и примитивы наблюдаемости

- **Файлы:** `src/errors.ts`, `src/observability.ts`, `src/internal/redact.ts`, `src/internal/timers.ts`, `src/transport/retry.ts` (только разбор `Retry-After` и расчёт backoff).
- **Тесты:** U9, U10, U14, U15, U28.
- **Готово, когда:** каждый класс и код §5.9 существует с `name`; тест редактирования зелёный.

### Стадия 2 — Планировщик

- **Файлы:** `src/scheduler/scheduler.ts`.
- **Тесты:** U1–U8, U11, U26.
- **Готово, когда:** все тесты планировщика идут под `mock.timers` без реальных ожиданий; grep-тест на чтение часов зелёный.

### Стадия 3 — Транспорт и цикл запроса

- **Файлы:** `src/transport/attempt.ts`, `src/transport/response.ts`, `src/graphql/*`, `src/client.ts`, `src/types.ts`, `src/helpers/*`, `test/contract/server.mjs`, `test/fixtures/*` (тела из §3.4; без токенов).
- **Тесты:** U12, U13, U22–U25, U27, U30, U31, U33, U35, C1–C7, C10, C12–C25, C29–C36, C39, T1–T3, T5.
- **Готово, когда:** анонимный клиент работает от начала до конца против дубля; каждая не-авторизационная строка таблицы §5.9 покрыта.

### Стадия 4 — Авторизация и OAuth

- **Файлы:** `src/oauth/*`, `src/auth/*`, `src/public/oauth.ts` (подпуть `./oauth`, запись в `exports` — D-0023); связка `client.auth` и `client.oauth` в `src/client.ts`.
- **Тесты:** U16–U21, U32, U34, C8, C9, C11, C26–C28, C37, C38.
- **Готово, когда:** инварианты «ровно один запрос токена, без ретраев», «persist-before-resolve», «один refresh на N параллельных 401» утверждены подсчётом запросов; `security-auditor` пройден.
- **Живой прогон (вручную, с приложением владельца):** L3, L4.

### Стадия 5 — Кодогенерация и операции

- **Файлы:** `schema/shikimori.schema.graphql`, `codegen.ts`, `scripts/post-codegen.mjs`, `src/generated/**`, `src/operations/*.graphql`, `src/public/schema.ts`, `src/public/operations.ts`, `scripts/fetch-schema.mjs`, `scripts/check-schema.mjs`, `exports` в `package.json`.
- **Тесты:** T4, T6, P3, P5, S1, S2, U29.
- **Готово, когда:** `codegen:check` чист; документ, сгенерированный в проекте потребителя, типизируется против `request()`; все операции §5.11 экспортируются с типами.
- **Живой прогон (вручную):** L1, L2, L5.

### Стадия 6 — Документация и релиз

- **Файлы:** `README.md`, `docs/{errors,oauth,rate-limiting,codegen,schema-updates,testing}.md`, `SECURITY.md`, `CHANGELOG.md` (Changesets), шаблон PR, чек-лист релиза.
- **Готово, когда:** документация синхронна коду; полный прогон через `verifier`; `reviewer` и `security-auditor` пройдены; P1–P4 зелёные.

---

## 8. Риски и меры

| # | Риск | Мера |
|---|---|---|
| R1 | Дрифт схемы: поле исчезает (`relationEn`/`relationRu` обещали удалить после 2025-01-01), появляется новый enum | Снимок версионирован; стражи S1/S2; свои документы — запасной путь |
| R2 | Форма 429 неизвестна: `Retry-After` может отсутствовать | Классификация только по статусу; fallback-пауза с эскалацией; контрактные тесты на оба случая |
| R3 | Формула «result budget» неизвестна; документы потребителя падают на широких запросах | `hint` в ошибке; адаптивное деление в `byIds`; рекомендации по форме документов; L-пробы |
| R4 | Ротация refresh: потерянный ответ убивает привязку; два процесса с одним хранилищем включают защиту от повторного использования | Persist-before-resolve; single-flight; окно восстановления только для конфиденциальных; в документации — один владелец хранилища на пару токенов |
| R5 | Шаг часов назад на десктопе замораживает запросы | Планирование только на таймерах; `Date` — только для `expiresAt` и HTTP-date |
| R6 | `unrefTimers: true` теряет backoff/очередь на пустом event loop | Выключено по умолчанию; в документации — «только для долгоживущих процессов» |
| R7 | Блокировки Cloudflare (плохой UA, бан IP) | Понятный `forbidden` с подсказкой; никаких обходов; UA обязателен |
| R8 | Реализации бэкенда расходятся по полю (одна отвергает, другая отдаёт) | GraphQL-ошибки не ретраятся; `backendHint` и сырые `errors` на объекте ошибки |
| R9 | Несколько клиентов, base URL или процессов на одном IP | Запас 20 %; один планировщик на несколько клиентов и base URL; межпроцессная координация — вне области |
| R10 | Утечка токена через логи, ошибки, redirects, `http://` | Один шлюз редактирования; `redirect: 'manual'`; `http:` вне loopback отклоняется без явного `allowInsecureHttp`, при opt-in — предупреждение; тесты U14, C14, C39 |
| R11 | Дефолтный таймаут 30 с длиннее 15-секундного колбэка десктопа | `timeoutMs` на вызов `completeAuthorization` |
| R12 | Реализация расходится со спецификацией | Контрактные тесты — исполняемая спецификация: каждое нумерованное требование §5 имеет ID теста |
| R13 | `typescript-eslint` не поддерживает TS 7 как установленный пакет | `typescript` закреплён на 6.0.x; обновление — отдельным изменением после выхода поддержки |
| R14 | Node 26 отличается от 24 (undici 8/HTTP2, удалён `--experimental-transform-types`) | Код не зависит от внутренностей undici; только стираемый синтаксис; CI-матрица с стадии 0 |
| R15 | Лимиты глубины/бюджета не документированы и могут измениться | Тела зафиксированы фиктурами; ошибки не ретраятся; `hint` упрощает диагностику |
| R16 | Потребитель остаётся без записи списков: в GraphQL мутаций нет | Решено (Q1): библиотека строго читающая; запись `user_rates` остаётся в потребителе; REST-адаптер — возможная отдельная стадия после 6 |

---

## 9. Принятые решения и отклонённые альтернативы

| Решение | Варианты | Выбор | Почему | Цена |
|---|---|---|---|---|
| Стиль результата | выброс / `{ ok, code }` | выброс типизированных ошибок | `await` сразу даёт данные; `instanceof` + стабильный `code` обслуживают оба стиля | Потребитель оборачивает в `{ ok:false }` сам |
| Идентичность ошибки | только коды / только классы / оба | классы 1:1 с кодами | `switch (err.code)` для сериализации, `instanceof` для управления | ~13 классов держать синхронно |
| Фаза GraphQL-ошибки | по `path` / по тексту / по ключу `data` | по ключу `data` | Одна реализация ставит `path` на ошибках валидации | Будущий бэкенд с `data: null` при валидации получит метку `execution`; обе не ретраятся |
| Окна лимитов | метки времени / `performance.now` / таймеры истечения | таймеры истечения | Не боятся шага часов; детерминированы в `mock.timers` | До ~90 живых unref-таймеров |
| Пейсинг по умолчанию | 1 rps / только окна | 1 rps | Как у потребителя; бюджет общий на IP; заголовков для адаптации нет | Потолок 60 rpm |
| Очередь | строгий приоритет / взвешенная справедливость | строгий | `user`-трафик редок; просто и предсказуемо | Фон может голодать при постоянной нагрузке `user` |
| 429 | backoff на запрос / глобальная пауза | глобальная пауза | Бюджет общий на IP; «пинговать» ограничивающий сервер бессмысленно | Один 429 задерживает чужие запросы |
| Бюджет ретраев | попытки на запрос / общий token bucket / deadline | попытки (3) + опциональный `deadlineMs` | Просто; ограничивает каждый запрос | Без агрегатной защиты по многим запросам |
| Таймаут | `AbortSignal.timeout` / отменяемый контроллер | контроллер + `AbortSignal.any` | Нельзя выстрелить после завершения; мокается | ~20 строк |
| Зона таймаута | на попытку / на запрос | на попытку | Медленное зеркало быстро падает; общий срок задаёт `signal`/`deadlineMs` | Худший случай без deadline ≈ 2–3 мин |
| Тип операции | парсинг `graphql` / regex / мини-сканер | мини-сканер | Одинаковое поведение с peer-пакетом и без | Ручной лексер с тестами |
| Формат документов | строки / `DocumentNode` / оба | строки в первую очередь, `DocumentNode` через опциональный peer | Ноль зависимостей; `documentMode: "string"` проверен | Печать AST требует peer |
| Зависимость от `graphql` | жёсткая / опциональный peer / нет | опциональный peer, ленивый `import()` | Ядро без зависимостей; `graphql` нет в публикуемых типах | Ветка динамического импорта в тестах |
| Положение OAuth | отдельный класс / привязка к клиенту | `client.oauth` + отдельный класс | Тот же планировщик и живой `baseUrl`; второй лимитер на процесс не нужен | Небольшой внутренний интерфейс контекста |
| Место single-flight | в клиенте / в провайдере | в провайдере (`ShikimoriAuth`) | Он владеет токенами и хранилищем; `StaticAuthProvider` остаётся тривиальным | Контракт провайдера из трёх членов |
| Хранилище токенов | нет / интерфейс / встроенные БД-хранилища | интерфейс + memory | Потребитель хранит токены у себя | Потребитель пишет адаптер |
| Повтор refresh | никогда / один раз при сетевой ошибке | никогда, кроме документированного окна 30 с для конфиденциальных | `[доки]`; ротация с защитой от повторного использования | Потерянный ответ у публичного клиента = повторный вход |
| Анонимный доступ | всегда бросать / никогда / на операцию | `auto` по умолчанию, `required` для приватных | Публичный каталог работает без входа; приватные данные не «пустеют» молча | Документ потребителя без `required` может получить `[]` |
| Формат пакета | ESM-only через `require(esm)` / dual | ESM-only | Проверено на TS 6.0.3 и Node 24 `[эксперимент]`; одна сборка | Нет (dual — запасной вариант) |
| Точки входа | одна / подпути | `.` + `/oauth` + `/operations` + `/schema` + `/snapshots` + файл SDL | Runtime и сгенерированные типы обновляются с разным ритмом; авторизация и экспорт снапшотов — opt-in импорт с чистой границей для аудита и возможностью последующего выноса в отдельный пакет (D-0023, D-0041) | Семь записей `exports` (шесть содержательных + `./package.json`) |
| Телеметрия | логгер / события / оба | оба | Логи — людям, типизированные события — метрикам | Две поверхности |
| Сгенерированный код | коммитить / генерировать при установке | коммитить | Без кодогенерации при установке у потребителя; проверяемые diff'ы | Шум в истории при обновлении снимка |
| Набор встроенных операций | нет / полный / кураторский минимум | кураторский минимум | Каталог, детали, данные пользователя; малая поверхность устареваний | Новые нужды — через свои документы |
| `unref` по умолчанию | true / false / раздельно | раздельно (§5.7) | Безопасно для скриптов; opt-in возвращает поведение потребителя | Ещё одна опция |
| Тесты | `node:test` / vitest / msw | `node:test` + `node:http` | Инструменты платформы вместо зависимостей | Нет сетевых фейков «из коробки» |
| Раннер покрытия | встроенный / `c8` | встроенный, `c8` как запасной | Флаг разрешён только в dev-скриптах | Решение на стадии 0 |
| Запись на диск | без записи / экспорт снапшотов | экспорт снапшотов по явному вызову (`client.snapshots`) | Потребителю нужен файл на диске — один на тайтл и манифест с контрольными суммами, а не кэш ответа; запись живёт только в `src/snapshots/**` и включается использованием подгруппы | Пакет впервые пишет на диск — изолировано портом ФС и подпутём |
| Формат снапшота | RFC 8785 (JCS) / свой канонический JSON | свой канонический JSON: сортировка ключей UTF-16, отступ 2, один `\n` | Детерминизм без дополнительных зависимостей; совместимость с JCS не заявляется | Сторонняя реализация формата следует правилам SPEC, а не канону JCS |
| Формат архива | ZIP / `.tar.gz` вручную | `.tar.gz`: ustar + один член gzip поверх `node:zlib` | На Node 24 встроенного писателя ZIP нет; появившийся в 26.8 — Stability 1.0, запрещён правилом Stable API (§4.1); tar потоковый и без лимита записей | Windows 10 не открывает в Проводнике; байты deflate зависят от версии Node |
| Идемпотентность снапшотов | ETag/условные запросы / сравнение с файлом | сравнение с файлом без `fetchedAt` | Сервер ETag не отдаёт (§2.3); равенство по содержимому не переписывает актуальный файл | Повторный прогон не экономит запросы — только записи |
| Потолки формата | без потолков / по глубине и размеру | глубина 64, размер файла 64 МиБ | Подложенный файл и патологический ответ — недоверенный вход; реальные данные неглубокие | Глубокий ответ → `failed` (`format_limit`) |
| Символьные ссылки | `O_NOFOLLOW` / проход по ссылке | `O_NOFOLLOW` не вводится (решение отложено) | Библиотека доверяет папке, которую выбрал потребитель; `rename` заменяет ссылку, а не цель | Возможное усиление — отдельным решением |
| Ошибка снапшотов | общий файловый код / отдельный код | отдельный `snapshot_error` с `kind` | `retryable` различается родами; `path`/`operation` для диагностики | Ещё один класс и код (ERR-4: добавление — minor) |

---

## 10. Открытые вопросы владельцу

Все вопросы ниже закрыты 2026-12-30: владелец одобрил спецификацию и делегировал решение некритичных вопросов. Принятые решения обязательны так же, как остальной текст.

| # | Вопрос | Решение |
|---|---|---|
| Q1 | **Запись списков.** В GraphQL нет мутаций; запись `user_rates` есть только в REST `/api/v2/user_rates`. Оставить библиотеку строго читающей или добавить тонкий REST-адаптер? | **Чтение из API — строго GraphQL, только чтение; запись — только экспорт файлов снапшотов по явному вызову потребителя (§5.14).** Запись списков потребитель держит REST-вызовом сам. REST-адаптер — возможная отдельная стадия после 6, не входит в план |
| Q2 | **Имя и область публикации.** `shikimori-client` (свободно) или scoped-пакет (`@anime-media-center/shikimori-client`, свободен)? Публиковать в npm или ставить по git? | Имя **`shikimori-client`**. Пакет остаётся `"private": true`, пока владелец явно не выполнит первый релиз; публикация в npm — действие владельца через релизный workflow (§4.9). До этого — потребление по git или тарболлу. **Итог (2027-01-01, D-0039):** публикация в npm не производится; релиз — GitHub Release с тарболлом `pnpm pack`; потребление — по URL ассета |
| Q3 | **Лицензия, URL репозитория, канал отчёта об уязвимостях.** | **MIT**. Поле `repository` добавляется, когда у репозитория появится remote. Канал отчёта — private vulnerability reporting на хостинге репозитория; e-mail контакта не публикуется, пока владелец его не укажет |
| Q4 | **Пейсинг по умолчанию** — оставить 1 rps (как у потребителя) или быстрее «из коробки»? | 1 rps |
| Q5 | **Набор встроенных операций** (§5.11) достаточен? Нужны ли конкурсы? | Как в таблице; конкурсы — свои документы потребителя |
| Q6 | **Язык документации и комментариев.** Русский (как в репозитории потребителя) или английский (для публичного npm)? | Русский |
| Q7 | **Хост CI.** GitHub Actions или другой? | GitHub Actions; воркфлоу лежат в репозитории. При другом хосте — адаптация по тому же набору шагов |
| Q8 | **OOB-режим.** Подтвердить, что `urn:ietf:wg:oauth:2.0:oob` по-прежнему принимается сервером. | Поддержать в API (`completeAuthorization(pending, { code })`); в документации пометить «не описан в актуальном руководстве»; проверка — L4. **Итог L4 (2026-12-31):** отклоняется (`400 invalid_request`); в документации помечен как отклоняемый Shikimori |
| Q9 | **UA для скриптов библиотеки** (`schema:fetch`, live-тесты). | Задаётся переменной `SHIKIMORI_USER_AGENT`; в коде нет ни hardcoded UA потребителя, ни значения по умолчанию. Живые скрипты дополнительно требуют явного `SHIKIMORI_LIVE=1` и без него отказывают до любого выхода в сеть (D-0028) |
| Q10 | **SemVer для сгенерированных типов:** обновление снимка, меняющее типы результата, — minor или major? | Minor с разделом «Изменения схемы»; major — только для удаления API библиотеки |
| Q11 | **Зеркало по `http:` с токенами:** отказывать или предупреждать? | **Отклонять** (`invalid_argument`), пока явно не задано `allowInsecureHttp: true`; при явном opt-in — предупреждение один раз. Loopback разрешён безусловно |
| Q12 | **Аутентификация клиента на token-эндпоинте:** параметры тела или HTTP Basic? | Параметры тела |
| Q13 | **Записать реальный 429.** Для фикстуры нужен короткий всплеск сверх лимита с IP владельца. | **Не делать** без отдельного явного разрешения. Проектировать и тестировать на оба случая (с `Retry-After` и без) |
| Q14 | **Node 22.** Включать в `engines`? | Нет: `">=24.0.0"` |

Замечание к Q7: на машине разработки нет CI-раннера и установлен только Node 24.21. Проверка на Node 26 до появления CI выполняется переносимым дистрибутивом Node 26 (официальный архив nodejs.org с проверкой SHA-256), без установки в систему.

---

## 11. Приложения

### A. Записанные ответы (источник фикстур)

Все тела — с `https://shikimori.io/api/v3/titles/graphql`, 2026-12-30, если не указано иное.

```jsonc
// успех (POST {"query":"{ animes(ids: \"5114\", limit: 1) { id name russian url score poster { originalUrl } } }"})
{"data":{"animes":[{"id":"5114","name":"Fullmetal Alchemist: Brotherhood","russian":"Стальной алхимик: Братство",
  "url":"https://shikimori.io/animes/z5114-fullmetal-alchemist-brotherhood","score":9.01,
  "poster":{"originalUrl":"https://img.shikiimg.com/uploads/poster/animes/5114/40c4cba552dc60ebf02f8fc373b9a503.jpeg"}}]}}

// валидация (реализация A)
{"errors":[{"message":"Cannot query field 'nonexistent' on type 'Anime'.","locations":[{"line":1,"column":35}]}]}
// валидация (реализация B, легаси-алиас)
{"errors":[{"message":"Field 'topics' doesn't exist on type 'Query'","locations":[{"line":1,"column":3}],"path":["query","topics"],
  "extensions":{"code":"undefinedField","typeName":"Query","fieldName":"topics"}}]}
// коэрсация аргумента / переменной
{"errors":[{"message":"PositiveInt must be a positive integer","locations":[{"line":1,"column":30}]}]}
{"errors":[{"message":"Variable '$n' has invalid value: PositiveInt must be a positive integer","locations":[{"line":1,"column":9}]}]}
// ошибка резолвера
{"data":null,"errors":[{"message":"Invalid IDs","locations":[{"line":1,"column":3}],"path":["animes"]}]}
// глубина, бюджет, невалидный JSON / батч
{"errors":[{"message":"Query depth exceeds 5"}]}
{"data":null,"errors":[{"message":"Query result budget exceeded","locations":[{"line":1,"column":427}],"path":["animes",26,"videos",2,"kind"]}]}
{"errors":[{"message":"Invalid GraphQL payload"}]}
// аноним
{"data":{"currentUser":null}}
{"data":{"userRates":[]}}
{"data":{"animes":[{"id":"5114","userRate":null}]}}
```

```
HTTP 401 (невалидный токен)          {"errors": [{"message": "Unauthorized"}]}
HTTP 403 (без User-Agent)            error code: 1010            (text/plain; Cloudflare)
HTTP 405 (GET)                       Allow: POST, OPTIONS       (пустое тело)
HTTP 404 (не-GraphQL путь v3)        {"error": "not_found"}
```

OAuth (`/oauth/token`, form-encoded):

```jsonc
// 400
{"error":"invalid_request","error_description":"Missing required parameter: redirect_uri."}
// 400
{"error":"invalid_grant","error_description":"The provided authorization grant is invalid, expired, revoked, does not match the redirection URI used in the authorization request, or was issued to another client."}
// 400
{"error":"unsupported_grant_type","error_description":"The authorization grant type is not supported by the authorization server."}
```

```
WWW-Authenticate: Bearer realm="Doorkeeper", error="invalid_grant", error_description="…"
POST /oauth/revoke → 200 {}
```

### B. Что проверено экспериментально (2026-12-30)

| Утверждение | Как проверено |
|---|---|
| ESM-only пакет `{ types, import, default }`: CJS/NodeNext-проект на TS 6.0.3 типизирует статический `import` (без TS1479) и запускает `require()`; ESM- и strict-проекты (`skipLibCheck: false`) — тоже | Локальный эксперимент с тремя проектами-потребителями на Node 24.21.0 |
| Top-level `await` в ESM-пакете → `ERR_REQUIRE_ASYNC_MODULE` при `require()` (с любой картой `exports`) | Локальный эксперимент |
| `node --test` находит и запускает `.ts`-тесты без предупреждений (type stripping стабилен) | Локальный запуск |
| `redirect: 'manual'` → реальный статус 302 с `Location`; `headers.getSetCookie()` есть | Локальный `node:http`-сервер |
| `PositiveInt` числом в переменных, enum и input-объект в переменных | Живая проба |
| В codegen 8 `documentMode`/`scalars`/`useTypeImports` работают только на уровне plugin config; в `presetConfig` игнорируются | Четыре варианта конфига, сравнение вывода |
| `strictScalarTypes` в `presetConfig` не даёт ошибки на непокрытых скалярах (типы становятся `unknown`) | Прогон codegen с неполной картой |
| Вывод `client-preset` 7 в режиме `string`: класс `TypedDocumentString` генерируется локально, импорт `DocumentTypeDecoration` — type-only из `@graphql-typed-document-node/core` (пакет без runtime-кода) | Чтение вывода и пакета |
| После пост-обработки (расширения `.js` в `from './x'`, `import('./x')`, `export * from "./x"`) вывод компилируется со всеми флагами §4.3, включая `isolatedDeclarations` и `skipLibCheck: false` | `tsc` 6.0.3 |
| Экземпляр сгенерированного класса присваивается структурному типу `TypedDocumentLike` и выводит типы | Локальный эксперимент |
| TS 6.0 требует явный `rootDir` при emit с `include` в подкаталоге (TS5011) | При запуске эксперимента |
| Версии пакетов из §4.4 | `npm view` |

### C. Источники

- `https://shikimori.io/developers` (RU) и `https://shikimori.io/developers?locale=en` (EN) — лимиты, UA, права, условия, ошибки.
- `https://shikimori.io/oauth` — актуальное руководство OAuth 2.0 + PKCE.
- `https://shikimori.io/api/doc/graphql` (GraphiQL) и `https://shikimori.io/api/doc/graphql/schema.graphql` (SDL).
- `https://shikimori.io/api/doc/1.0.html`, `https://shikimori.io/api/doc/2.0.html` — устаревшие REST-доки.
- `github.com/shikimori/shikimori` (архив): `config/initializers/rack-attack.rb`, `config/initializers/doorkeeper.rb`, `config/routes.rb`, `app/graphql/**`, `lib/shikimori_domain.rb`.
- Node.js: docs (`typescript`, `packages`, `esm`, `test`, `module`), previous releases; `endoflife.date/nodejs`.
- TypeScript 5.8 release notes (`erasableSyntaxOnly`), typescript-eslint «dependency versions».
- The Guild: client-preset docs; `@graphql-codegen/*` 8.x typings и исходники; `@graphql-typed-document-node/core` 3.3.0.
- pnpm settings (`allowBuilds`, `minimumReleaseAge`, `trustPolicy`), npm docs (publish, provenance).
- Реестр npm (`npm view`), 2026-12-30.
- Проект `anime-media-center`: `backend/src/shikimori/*`, `docs/reality-checks/shikimori-api.md`.

### D. Журнал изменений документа

| Версия | Дата | Что |
|---|---|---|
| 0.1 | 2026-12-30 | Первая редакция: факты (живые пробы + документация + исходники), правила проекта, архитектура, матрица тестов, план стадий |
| 0.2 | 2026-12-30 | Одобрено владельцем; решения по Q1–Q14 внесены в §10 (делегированы владельцем); якорь §3 |
| 0.3 | 2026-12-30 | Правки по итогам двух независимых обзоров и повторного обзора: цикл запроса (дедлайн таймером, лимит повторов по 401, провайдер без `refresh`, сброс счётчика 429 только полученным ответом), планировщик (пауза набором таймеров, счётчик 429 в планировщике, `close()` и разделяемый планировщик), `Retry-After` с передачей `now` и потолком, различение ошибок чтения тела, сериализация операций с токенами и развязка сигналов, точечный список ключей редактирования, отказ от `http:` вне loopback без opt-in, страж скаляров, фикстура бюджетной ошибки с `data: null`; матрица тестов дополнена (U32–U34, C35–C39) |
| 0.3.1 | 2026-12-30 | Уточнение по итогам обзора стадии 2 (D-0018): запас к `Retry-After` добавляет только планировщик — разбор даёт «сырую» задержку (§5.7, RTY-3); второй параметр конструктора планировщика зафиксирован как внутренний шов; матрица дополнена требованием DOC-11 и тестом U35 (скаляры-списки стадии 3); §5.9: 4xx классифицируется по статусу независимо от тела (устранено противоречие строк таблицы); принято решение владельца D-0023 — авторизация и OAuth как подпуть `./oauth` (карта `exports`, §5.5, §9, §5.10, стадия 4) |
| 0.3.2 | 2026-12-30 | Уточнения по итогам проектирования стадии 5 (D-0028): путь к SDL для кодогенерации потребителя — `node_modules/shikimori-client/schema/shikimori.schema.graphql` по карте `exports` §4.2 (прежний путь не существовал), `scalars` — из `./schema`; `codegen:check` — повторная генерация в память и побайтовое сравнение с `src/generated/**` вместо `git diff --exit-code` (встроенный `--check` CLI непригоден после пост-обработки; §4.8) |
| 0.3.3 | 2026-12-30 | Решение владельца по составу `./schema` (D-0028): подпуть отгружает полные типы схемы снимка через второй вывод кодогенерации; в §4.4 добавлена одобренная dev-зависимость `@graphql-codegen/typescript ^7.0.2` |
| 0.3.4 | 2026-12-31 | Диапазон `@graphql-codegen/typescript` в §4.4 — `^7.0.3` (вышла 7.0.3 и прошла возрастной порог `minimumReleaseAge`; в `package.json` и lockfile — тот же диапазон, D-0028) |
| 0.3.5 | 2026-12-31 | Уточнение контракта живых скриптов снимка (§4.8, Q9): помимо `SHIKIMORI_USER_AGENT` требуется явный `SHIKIMORI_LIVE=1`, без него скрипты отказывают до любого выхода в сеть (D-0028) |
| 0.3.6 | 2026-12-31 | Уточнение правила о комментариях (§4.3, по замечанию владельца): без указателей на разделы SPEC, записи DECISIONS, номера требований и стадии — комментарии `src/**` публикуются в `dist`, у потребителя этих документов нет; страж `test/unit/code-comments.test.ts`; в тестах ссылки на разделы допускаются |
| 0.3.7 | 2026-12-31 | Итоги живой проверки L1–L5 (§3.5, §3.9, §5): легаси-алиас `/api/graphql` — то же правило глубины и тот же подсчёт, «тяжёлые» детали × 10 проходят; допущения A1 и A2 закрыты (A2 — по глубине и × 10, ошибка бюджета на алиасе не пробовалась); новая пометка `[проба 2026-12-31]` |
| 0.3.8 | 2026-12-31 | Итоги живой проверки OAuth (L4, §3.8, §3.9, §5, Q8): обмен кода с PKCE, refresh с ротацией и revoke прошли; OOB сервером отклонён (`400 invalid_request`) — допущение A3 закрыто отрицательно; у приложения владельца зарегистрирована только custom scheme; форма ответа `/oauth/token` зафиксирована |
| 0.3.9 | 2027-01-01 | §4.5: закреплённая версия pnpm — `12.31.0` (обновление по предложению Renovate после установки GitHub App; README и `CONTRIBUTING.md` синхронизированы) |
| 0.3.10 | 2027-01-01 | §4.9: релиз — GitHub Release с ассетом-тарболлом вместо публикации в npm (D-0039): запрет `npm publish`, тег и релиз только через воркфлоу `release.yml` с одобрением environment `release`, attestation сборки; скрипт `release:check`; Q2 дополнен итогом |
| 0.4.0 | 2027-01-02 | Подгруппа экспорта снапшотов `client.snapshots` (по поручению владельца 2027-01-02, изменения по D-0041): область дополнена опциональным экспортом на локальный диск — файлы `<id>.shiki`, манифест `manifest.json` (sha256) и архив `.tar.gz`; §2.3 и Q1 уточнены — экспорт по явному вызову потребителя — инструмент, а не кэш; §4.1 — стабильные `node:fs/promises`, `node:zlib`, `node:stream/promises` и правило «запись на диск — только в `src/snapshots/**`»; §4.2 — подпуть `./snapshots` в карте `exports`; §5.5 — `src/snapshots/**` и `src/public/snapshots.ts`; новый §5.14 — привязка к клиенту (фабрика, как у `oauth`), прогон `anime()` (вычитка и дедупликация источника id, чанки 50/10, статусы `written|unchanged|failed|missing|skipped`, досрочная остановка после трёх неудачных чанков, отмена и закрытие клиента с дозаписью манифеста), канонический JSON без заявки на RFC 8785, манифест в духе BagIt (RFC 8493), идемпотентность по содержимому без `fetchedAt` (сервер ETag не отдаёт), лимиты 64 уровня / 64 МиБ, архив ustar + gzip вручную (писателя ZIP в Node 24 нет, API из 26.8 — Stability 1.0), атомарная запись и порт ФС; §5.9 — код `snapshot_error` (`kind` из шести родов, `retryable` только у `io`); §9 — trade-offs (экспорт-не-кэш, канонический JSON, `.tar.gz`, идемпотентность, потолки формата, `O_NOFOLLOW` отложен, отдельный код ошибки); матрица тестирования дополнена (U36–U40, C40, T7) |
| 0.4.1 | 2027-01-02 | Проекция `characters` и файл франшизы (изменения по D-0042): §5.5 — `src/snapshots/franchise.ts`; §5.11 — 12-я встроенная операция `AnimeCharacters`, обёртка режет по 10 id; §5.14 — проекции `card | details | characters` (чанки 50/10/10, единый источник `ANIME_PROJECTIONS`), неизвестное имя проекции — `unsupported`, канонические метки времени при чтении, потолки формата на выходных данных, новый абзац «Франшиза: `franchise(slug, options)`» (файл `franchise-<slug>.shiki` вне манифеста, слаг `[a-z0-9_]{1,64}`, страницы по 50, потолок 100 страниц, двойная классификация файла), порядок записей архива с файлами франшиз; матрица тестирования дополнена (U41, C41; T7 уточнён) |

