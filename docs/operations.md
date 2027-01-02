# Встроенные операции

Справочник по подпутию `shikimori-client/operations` (стадия 5, §5.11): 12 встроенных
документов, сгенерированные типы и функции-обёртки над `request()` / `paginate()` /
`byIds()`. Написан по коду `src/public/operations.ts`, документов `src/operations/*.graphql`
и сгенерированного `src/generated/graphql.ts`; примеры и поведение сверены с
`test/contract/operations.test.ts` (DOC-7/DOC-8/DOC-9), юнит-тестами
`test/unit/operations.test.ts` (U29), `test/unit/documents.test.ts` (S2) и типовыми
`test/types/operations.types.ts` (T4).

Helper'ы, на которых построены обёртки, и их собственные настройки —
[helpers.md](./helpers.md); классы ошибок — [errors.md](./errors.md).

## Импорт: подпуть `shikimori-client/operations`

```ts
import { AnimeByIdsDocument, animesOrderedById, currentUser } from 'shikimori-client/operations';
import type { AnimeByIdsQuery, AnimeCard, UserRateItem } from 'shikimori-client/operations';
```

## Операции

| Операция            | Файл                           | Переменные документа (дефолты)                                                                                                                                                                                                                 | Auth         | Ограничение                                            |
| ------------------- | ------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------ | ------------------------------------------------------ |
| `AnimeByIds`        | `anime-by-ids.graphql`         | `$ids: String!`, `$limit = 50`                                                                                                                                                                                                                 | auto         | Карточная проекция (≤ 10 полей)                        |
| `AnimeCharacters`   | `anime-characters.graphql`     | `$ids: String!`, `$limit = 10`                                                                                                                                                                                                                 | auto         | Роли персонажей без описаний; обёртка режет по 10 id   |
| `AnimeDetails`      | `anime-details.graphql`        | `$ids: String!`, `$limit = 10`                                                                                                                                                                                                                 | auto         | «Тяжёлые» поля; обёртка режет по 10 id                 |
| `AnimesOrderedById` | `animes-ordered-by-id.graphql` | `$page = 1`, `$limit = 50`, `$order: OrderEnum = id` + фильтры каталога (`kind`, `status`, `season`, `score`, `malScore`, `duration`, `rating`, `origin`, `genre`, `studio`, `franchise`, `censored`, `mylist`, `ids`, `excludeIds`, `search`) | auto         | Карточная проекция; `order` зафиксирован               |
| `CharactersByIds`   | `characters-by-ids.graphql`    | `$ids: String!`; `limit: 50` литералом в документе                                                                                                                                                                                             | auto         | —                                                      |
| `CurrentUser`       | `current-user.graphql`         | —                                                                                                                                                                                                                                              | **required** | Корневое поле nullable (`currentUser: … \| null`)      |
| `Genres`            | `genres.graphql`               | `$entryType: GenreEntryTypeEnum!`                                                                                                                                                                                                              | auto         | У корневого поля `genres` нет аргумента `limit`        |
| `MangaByIds`        | `manga-by-ids.graphql`         | `$ids: String!`, `$limit = 50`                                                                                                                                                                                                                 | auto         | Карточная проекция                                     |
| `MangaDetails`      | `manga-details.graphql`        | `$ids: String!`, `$limit = 10`                                                                                                                                                                                                                 | auto         | «Тяжёлые» поля; обёртка режет по 10 id                 |
| `MangasOrderedById` | `mangas-ordered-by-id.graphql` | `$page = 1`, `$limit = 50`, `$order: OrderEnum = id` + фильтры каталога (`kind`, `status`, `season`, `score`, `malScore`, `genre`, `publisher`, `franchise`, `censored`, `mylist`, `ids`, `excludeIds`, `search`)                              | auto         | Карточная проекция; `order` зафиксирован               |
| `OwnUserRates`      | `own-user-rates.graphql`       | `$userId: ID`, `$targetType: UserRateTargetTypeEnum`, `$status: UserRateStatusEnum`, `$order = { field: id, order: asc }`, `$page = 1`, `$limit = 50`                                                                                          | **required** | Оценки только текущего пользователя                    |
| `PeopleByIds`       | `people-by-ids.graphql`        | `$ids: [ID!]!`; `limit: 50` литералом в документе                                                                                                                                                                                              | auto         | `ids` отправляются списком, а не строкой через запятую |

Для каждой операции подпуть экспортирует:

- `XxxDocument` — `TypedDocumentString` из `src/generated/graphql.ts`;
- `XxxQuery` — тип результата;
- `XxxQueryVariables` — тип переменных (у `CurrentUserQueryVariables` — пустой `Exact<{…}>`).

Правила встроенных документов (проверяет страж S2, `test/unit/documents.test.ts`): `limit`
задаётся в документе — серверный дефолт равен 2, и пагинация без `$limit` остановилась бы
после двух элементов; глубина выборки ≤ 5; ни один документ не выбирает `@deprecated`-поля
`relationEn`/`relationRu` и одиночное поле `userRate`; имена операций уникальны; тексты
экспортированных `XxxDocument` сверяются с файлами `src/operations/*.graphql` (свежесть
кодогенерации).

## Функции-обёртки

Первый аргумент каждой обёртки — `Requester` (минимальная поверхность `request()`;
`ShikimoriClient` подходит структурно — типовой тест передаёт его напрямую).

| Функция             | Сигнатура                                                                                                                     | Возвращает                              |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------- | --------------------------------------- |
| `genres`            | `(requester, variables: GenresQueryVariables, options?: RequestOptions)`                                                      | `Promise<GenresQuery>`                  |
| `currentUser`       | `(requester, options?: RequestOptions)`                                                                                       | `Promise<CurrentUserQuery>`             |
| `animesOrderedById` | `(requester, variables: Omit<AnimesOrderedByIdQueryVariables, 'page' \| 'limit' \| 'order'>, settings?: PageSettings)`        | `AsyncIterable<AnimeCard[]>`            |
| `mangasOrderedById` | `(requester, variables: Omit<MangasOrderedByIdQueryVariables, 'page' \| 'limit' \| 'order'>, settings?: PageSettings)`        | `AsyncIterable<MangaCard[]>`            |
| `ownUserRates`      | `(requester, variables: Omit<OwnUserRatesQueryVariables, 'userId' \| 'order' \| 'page' \| 'limit'>, settings?: PageSettings)` | `AsyncIterable<UserRateItem[]>`         |
| `animeByIds`        | `(requester, ids: readonly (string \| number)[], settings?: BatchSettings)`                                                   | `Promise<ByIdsResult<AnimeCard>>`       |
| `mangaByIds`        | `(requester, ids, settings?)`                                                                                                 | `Promise<ByIdsResult<MangaCard>>`       |
| `charactersByIds`   | `(requester, ids, settings?)`                                                                                                 | `Promise<ByIdsResult<CharacterItem>>`   |
| `peopleByIds`       | `(requester, ids, settings?)`                                                                                                 | `Promise<ByIdsResult<PersonItem>>`      |
| `animeDetails`      | `(requester, ids, settings?)`                                                                                                 | `Promise<ByIdsResult<AnimeDetails>>`    |
| `animeCharacters`   | `(requester, ids, settings?)`                                                                                                 | `Promise<ByIdsResult<AnimeCharacters>>` |
| `mangaDetails`      | `(requester, ids, settings?)`                                                                                                 | `Promise<ByIdsResult<MangaDetails>>`    |

Инварианты обёрток (U29, DOC-7):

- приватные операции — `currentUser` и `ownUserRates` — всегда выполняются с
  `auth: 'required'` через адаптер над `Requester`: без токена — `ShikimoriAuthError`
  до любого запроса, даже если у провайдера авторизация появится позже;
- у документов пагинации `order` зафиксирован и недоступен для переопределения:
  `animesOrderedById`/`mangasOrderedById` подставляют `'id'` в runtime (переданный `order`
  игнорируется), `ownUserRates` — `{ field: 'id', order: 'asc' }` (дефолт в документе).
  Стабильный порядок — условие корректной пагинации: итерация по страницам на другом
  порядке зацикливается или теряет элементы;
- `ownUserRates` не принимает `userId` — он отбрасывается и в runtime, а не только типами
  (сервер без `userId` берёт текущего пользователя); `targetType` и `status` пробрасываются;
- `animeDetails`/`animeCharacters`/`mangaDetails` режут по 10 id: «тяжёлые» проекции и
  список ролей персонажей упираются в бюджет результата сервера на больших чанках (§3.5);
  при бюджетной ошибке `byIds` делит чанк пополам (`adaptive`). В `AnimeCharacters`
  намеренно нет `description`/`descriptionHtml` (заметно утяжеляют ответ и выбивают бюджет
  сервера) и `rolesRu` (сервер возвращает его без локализации);
- `chunkSize`, `variables` и `format` наружу не отдаются: размер чанка детерминирован
  документом (50 для карточек и списков, 10 для деталей и ролей персонажей), форма `ids` —
  типом переменной (`peopleByIds` — список, остальные — строка через запятую), прочих
  переменных у батчевых документов нет;
- `page` и `limit` пагинации управляются итерацией (`PageSettings.limit` по умолчанию
  берётся из документа — 50);
- `genres` и `currentUser` принимают обычные `RequestOptions` и передают их как есть
  (дефолты `request()`: приоритет `'interactive'`, `auth: 'auto'`); у обёрток пагинации и
  батчей отдельного параметра опций нет — приоритет и `signal` задаются в настройках, по
  умолчанию запросы идут с приоритетом `'background'`.

### PageSettings

Настройки обёрток пагинации: как `PaginateSettings`, но `extract` фиксирован документом, а
`limit` по умолчанию берётся из документа.

| Настройка   | Тип / по умолчанию  | Смысл                                                                   |
| ----------- | ------------------- | ----------------------------------------------------------------------- |
| `limit`     | из документа (`50`) | Целое > 0 и ≤ 50; подставляется в переменную `limit` вместо документной |
| `startPage` | `1`                 | Номер первой страницы; целое ≥ 1                                        |
| `maxPages`  | —                   | Целое ≥ 1; ограничивает число выданных страниц                          |
| `priority`  | `'background'`      | Приоритет планировщика для запроса каждой страницы                      |
| `signal`    | —                   | `AbortSignal`; передаётся в каждый запрос, прерывание — как есть        |

### BatchSettings

Настройки обёрток батч-загрузки: размер чанка и форма `ids` фиксированы документом.

| Настройка  | Тип / по умолчанию | Смысл                                                                          |
| ---------- | ------------------ | ------------------------------------------------------------------------------ |
| `priority` | `'background'`     | Приоритет планировщика для запроса каждого чанка                               |
| `signal`   | —                  | `AbortSignal`; передаётся в каждый запрос, прерывание — как есть               |
| `adaptive` | вкл.               | `false` — не делить чанк при бюджетной ошибке (см. [helpers.md](./helpers.md)) |

## Формы возврата

- `genres` / `currentUser` — `Promise<XxxQuery>`: тип корня документа. У `currentUser`
  корневое поле nullable — обращение вида `result.currentUser?.id`.
- Обёртки пагинации — `AsyncIterable<TItem[]>`: страницы идут последовательно, каждая —
  отдельный запрос через планировщик; полная страница (`=== limit`) влечёт следующую,
  короткая выдаётся и завершает итерацию, пустая (или `null`-выборка) завершает без выдачи;
  `maxPages` ограничивает число выданных страниц.
- Обёртки батчей — `Promise<ByIdsResult<TItem>>`:

```ts
interface ByIdsResult<TItem> {
  readonly items: TItem[]; // в порядке запрошенных id
  readonly missing: string[]; // запрошено, но не получено
  readonly invalid: string[]; // нецифровые id — не отправлялись
}
```

id дедуплицируются, валидны только строки из цифр (числа приводятся к строке); чанки
выполняются последовательно; механика и адаптивное деление при бюджетной ошибке —
[helpers.md](./helpers.md), «byIds()».

## Псевдонимы типов элементов

| Псевдоним         | Определение                                  | Что это                                |
| ----------------- | -------------------------------------------- | -------------------------------------- |
| `AnimeCard`       | `AnimeByIdsQuery['animes'][number]`          | карточка аниме                         |
| `MangaCard`       | `MangaByIdsQuery['mangas'][number]`          | карточка манги                         |
| `AnimeDetails`    | `AnimeDetailsQuery['animes'][number]`        | полная карточка аниме                  |
| `AnimeCharacters` | `AnimeCharactersQuery['animes'][number]`     | аниме с ролями персонажей без описаний |
| `MangaDetails`    | `MangaDetailsQuery['mangas'][number]`        | полная карточка манги                  |
| `GenreItem`       | `GenresQuery['genres'][number]`              | жанр                                   |
| `CharacterItem`   | `CharactersByIdsQuery['characters'][number]` | персонаж                               |
| `PersonItem`      | `PeopleByIdsQuery['people'][number]`         | человек                                |
| `UserRateItem`    | `OwnUserRatesQuery['userRates'][number]`     | оценка пользователя                    |

## Примеры

Примеры ниже — из `test/contract/operations.test.ts` (клиент против локального дубля
сервера) и `test/types/operations.types.ts`; скелет создания клиента —
[README.md](../README.md#минимальный-пример).

Пагинация каталога: полная страница — 50 карточек (лимит документа), короткая завершает
итерацию; в теле каждого запроса `operationName: 'AnimesOrderedById'`, переменные
`{ order: 'id', limit: 50, page: 1 }`, затем `page: 2`:

```ts
for await (const items of animesOrderedById(client, { status: 'ongoing' })) {
  // items: AnimeCard[] — одна страница каталога
}
```

Приватная операция: без токена — отказ до любого запроса (`ShikimoriAuthError`,
`server.requests.length === 0` в тесте), с токеном — заголовок `authorization: Bearer …`:

```ts
try {
  const result = await currentUser(client);
  result.currentUser?.nickname;
} catch (err) {
  // ShikimoriAuthError — нужен вход через ShikimoriAuth
}
```

Детали по 11 id: два запроса (чанки по 10), результат — в порядке запрошенных id,
`missing` пуст:

```ts
const ids = ['11', '1', '2', '3', '4', '5', '6', '7', '8', '9', '10'];
const result = await animeDetails(client, ids);
// result.items.map((anime) => anime.id) → ids
// первый запрос: variables.ids === '11,1,2,3,4,5,6,7,8,9'; второй: '10'
```

Типизация (T4): сгенерированный документ типизирует `request()`, обёртки — результат и
переменные; переменные вне контроля вызывающего скрыты:

```ts
const byId: Promise<AnimeByIdsQuery> = client.request(AnimeByIdsDocument, { ids: '5114' });
const pages: AsyncIterable<AnimeCard[]> = animesOrderedById(client, { kind: 'tv' });
const rates: AsyncIterable<UserRateItem[]> = ownUserRates(client, { targetType: 'Anime' });

// @ts-expect-error — order фиксируется обёрткой
void animesOrderedById(client, { order: 'ranked' });
// @ts-expect-error — userId скрыт: всегда текущий пользователь
void ownUserRates(client, { userId: '1' });
// @ts-expect-error — chunkSize детерминирован документом (10)
void animeDetails(client, ['5114'], { chunkSize: 5 });
```

## Бюджет результата и «тяжёлые» детали

Серверный бюджет результата для самих встроенных «тяжёлых» документов (`AnimeDetails` /
`MangaDetails`) живьём не проверялся: проба §3.5 выполнялась аналогичным по ширине
документом (45 полей со списками × 10 — проходит). В `AnimeCharacters` поля
`description`/`descriptionHtml` исключены по той же причине (примерно в 5 раз утяжеляют
ответ и упираются в бюджет результата сервера), а `rolesRu` — потому что сервер возвращает
его без локализации. Формула бюджета неизвестна; при ошибке `ShikimoriGraphQLError` с
`hint: 'result_budget_exceeded'` помогает адаптивное деление `byIds` — чанк делится пополам
и половины выполняются как новые запросы (в обёртках включено по умолчанию,
`adaptive: false` отключает). Ограничения сервера (глубина, `limit`, бюджет) — §3.5 SPEC;
состав полей документов — документы в `src/operations/*.graphql` и снимок
`schema/shikimori.schema.graphql`.

## Границы

- конкурсы (`contests`) не входят в минимум встроенных операций — потребитель пишет свой
  документ (кодогенерация — [codegen.md](./codegen.md), без неё — `defineDocument`,
  [client.md](./client.md));
- операций записи нет: библиотека только для чтения, все встроенные операции — `query`.

Прочие переменные документов пагинации (фильтры каталога) передаются вторым аргументом как
есть; их литеральные union-значения формируют обёртки скаляров-списков —
[helpers.md](./helpers.md), «Скаляры-списки».
