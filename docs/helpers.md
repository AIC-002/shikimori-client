# Helper'ы: paginate, byIds, скаляры-списки

Справочник по helper'ам стадии 3b: пагинация `client.paginate()`, батч-загрузка
`client.byIds()`, строки-фильтры и типизированные обёртки скаляров из
`src/helpers/paginate.ts`, `src/helpers/by-ids.ts`, `src/helpers/scalars.ts`; настройки —
`src/types.ts` (`PaginateSettings`, `ByIdsSettings`, `PageVariables`, `IdsVariables`);
страж переменных документа — `requireVariableTokens` в `src/graphql/document.ts`. Примеры и
поведение сверены с `test/unit/paginate.test.ts` (U24), `test/unit/by-ids.test.ts`
(U22/U23), `test/contract/helpers.test.ts` (DOC-8/DOC-9), `test/unit/scalars.test.ts`
(U35) и типовыми `test/types/helpers.types.ts`.

Оба helper'а живут над обычным `request()` и видны ему как обычные вызовы: каждая страница
и каждый чанк — отдельный запрос через планировщик клиента (бюджеты, пауза при 429,
ретраи — всё действует; см. [client.md](./client.md)), события `request_*` эмиттятся как
обычно. По умолчанию запросы идут с приоритетом `'background'`. Авторизация OAuth —
[oauth.md](./oauth.md); встроенные операции стадии 5 построены на этих же helper'ах —
обёртки над `paginate()` / `byIds()` описаны в [operations.md](./operations.md).

## paginate()

```ts
import { defineDocument } from 'shikimori-client';

const pagedDoc = defineDocument<
  { animes: { id: string }[] },
  { page?: number | null; limit?: number | null; order?: string }
>(
  'query Paged($page: Int, $limit: Int, $order: AnimesOrderEnum) { animes(page: $page, limit: $limit, order: $order) { id } }',
);

for await (const page of client.paginate(
  pagedDoc,
  { order: 'id' }, // все переменные документа, кроме page и limit
  { extract: (result) => result.animes, limit: 50 },
)) {
  // page — массив элементов страницы; тип элемента выводится из extract
}
```

Helper сам подставляет переменные `page` (начиная с `startPage`) и `limit` в каждый запрос,
поэтому второй аргумент — остальные переменные документа (`Omit<TVariables, 'page' | 'limit'>`).
Документ обязан объявлять обе переменные — см. «Страж переменных документа» ниже.

### PaginateSettings

| Настройка   | Тип / по умолчанию | Смысл                                                            |
| ----------- | ------------------ | ---------------------------------------------------------------- |
| `extract`   | обязательна        | Страница из результата; `null`/`undefined` — пустая страница     |
| `limit`     | обязательна        | Целое > 0 и ≤ 50; подставляется в переменную `limit`             |
| `startPage` | `1`                | Номер первой страницы; целое ≥ 1                                 |
| `maxPages`  | —                  | Целое ≥ 1; ограничивает число выданных страниц                   |
| `priority`  | `'background'`     | Приоритет планировщика для запроса каждой страницы               |
| `signal`    | —                  | `AbortSignal`; передаётся в каждый запрос, прерывание — как есть |

### Правила итерации

- страницы запрашиваются подряд (`page = startPage, startPage + 1, …`), каждая — отдельный
  `request()`;
- страница длиной `limit` выдаётся, и запрашивается следующая; короткая (`< limit`) —
  выдаётся и завершает итерацию; пустая (или `extract` вернул `null`/`undefined`) —
  завершает без выдачи;
- страница длиннее `settings.limit` — `ShikimoriArgumentError`: сервер молча обрезает
  `limit` больше максимума, поэтому длинная страница означает, что документ затребовал
  больше, чем настроено; остановка «по короткой странице» молча теряла бы данные;
- `maxPages` ограничивает число выданных страниц (недобранные страницы не запрашиваются);
- `signal` прерванного итератора пробрасывает `signal.reason` как есть (API-9);
- валидация настроек (`limit`, `startPage`, `maxPages`) — при первом `next()`: rejected
  promise с `ShikimoriArgumentError` и ноль запросов (API-1/API-4).

## Страж переменных документа

Типы не гарантируют, что документ объявляет нужные переменные: кодогенерация делает
переменные с дефолтами необязательными, а `PageVariables` с необязательными ключами
пропускает документ с одной из двух переменных. Поэтому helper проверяет текст документа —
у `paginate` при первом `next()` (rejected promise, ноль запросов), у `byIds` сразу при
вызове (rejected promise):

- `paginate` требует токены `$page` и `$limit`;
- `byIds` требует токен `$ids`;
- иначе — `ShikimoriArgumentError` со статическим сообщением:
  `paginate document must use the $limit variable` (для двух отсутствующих —
  `paginate document must use the $page and $limit variables`),
  `byIds document must use the $ids variable`.

Документ перед проверкой нормализуется как в `request()`: действуют правила сканера
операций и требование пакета `graphql` для `DocumentNode` (см.
[client.md](./client.md), «Документы»).

Причина — серверное поведение, которое типовая защита не ловит: без `$limit` сервер молча
применит дефолт `limit = 2` — итерация закончится «короткой страницей» после 2 элементов;
без `$page` сервер будет отдавать одну и ту же страницу — цикл без остановки.

Как считается: токены ищутся вне строковых литералов, блочных литералов `"""…"""` и
комментариев `#` — `"$limit"` внутри строки или в комментарии страж не обманет; переменная,
используемая только во фрагменте, на который ссылается операция, считается; `DocumentNode`
проверяется по напечатанному тексту (см. `test/unit/paginate.test.ts`, «DocumentNode
проходит страж по напечатанному тексту»).

## byIds()

```ts
const result = await client.byIds(
  idsDoc, // query ByIds($ids: String!) { animes(ids: $ids) { id } }
  ['5114', '2', '3', '4'],
  {
    extract: (response) => response.animes,
    getId: (anime) => anime.id,
    chunkSize: 4,
    variables: {},
  },
);
// result.items — полученные элементы в порядке запрошенных id
// result.missing — запрошенные, но не полученные
// result.invalid — нецифровые id, не отправлявшиеся на сервер
```

Результат — `Promise<ByIdsResult<TItem>>`; `TItem` выводится из `extract`.

### ByIdsSettings

| Настройка   | Тип / по умолчанию | Смысл                                                                                                   |
| ----------- | ------------------ | ------------------------------------------------------------------------------------------------------- |
| `extract`   | обязательна        | Список элементов из результата; `null`/`undefined` — все id чанка в `missing`                           |
| `getId`     | обязательна        | Id элемента; вернул незапрошенный id — элемент отбрасывается                                            |
| `format`    | `'comma'`          | `'comma'` — чанк строкой `'1,2'` (переменная `$ids: String!`); `'list'` — массив строк (`$ids: [ID!]!`) |
| `variables` | обязательны        | Прочие переменные документа; `ids` дополняется helper'ом на каждый чанк                                 |
| `chunkSize` | `50`               | Целое > 0; размер чанка                                                                                 |
| `priority`  | `'background'`     | Приоритет планировщика для запроса каждого чанка                                                        |
| `signal`    | —                  | `AbortSignal`; передаётся в каждый запрос, прерывание — как есть                                        |
| `adaptive`  | `true`             | Делить чанк при ошибке бюджета результата (см. ниже)                                                    |

### Обработка id

- числа приводятся к строке (`String(id)`); валидны только строки из цифр — нецелые
  (`1.5`), небезопасные (`NaN`, `Infinity`) и нецифровые (`'abc'`) попадают в `invalid`,
  на сервер не отправляются;
- дедупликация по строковому значению с сохранением порядка первого вхождения
  (`['2', '1', '2', 1, '3']` → запрос `'2,1,3'`);
- валидные id режутся на чанки по `chunkSize` и обрабатываются последовательно, каждый
  чанк — отдельный `request()`;
- `items` — в порядке запрошенных валидных id; для повторившегося полученного id берётся
  первый элемент; `missing` и `invalid` — в порядке запроса и без повторов;
- `extract` вернул `null`/`undefined` (приватные данные, читаемые анонимно) — все id чанка
  попадают в `missing`;
- пустой список валидных id — ноль запросов, `{ items: [], missing: [], invalid: [...] }`;
- валидация `chunkSize` — rejected promise с `ShikimoriArgumentError` и ноль запросов.

### Адаптивное деление

Формула бюджета результата сервера неизвестна, поэтому при
`ShikimoriGraphQLError` с `hint === 'result_budget_exceeded'` чанк длины больше 1 делится
на две половины (`floor`/`ceil`), и каждая половина выполняется как **новый запрос**, а не
повтор; деление рекурсивно до длины 1. Пример из тестов: чанк `'1,2,3,4'` с бюджетной
ошибкой даёт запросы `'1,2'` и `'3,4'`; упавшая половина делится снова (`'1,2'` → `'1'`,
`'2'`).

Без деления ошибка пробрасывается как есть:

- чанк длины 1 (одиночный id с бюджетной ошибкой);
- `adaptive: false`;
- любая другая ошибка — GraphQL с другим `hint` или без него, транспортная.

## Скаляры-списки

Строки-фильтры «значения через запятую» и типизированные обёртки. Литеральные значения
скопированы из описаний скаляров снимка `schema/shikimori.schema.graphql`; тест U35 сверяет
их с файлом — дрейф снимка тест заметит.

```ts
import { animeKindList, idsString, listFilter, seasonList } from 'shikimori-client';

listFilter(['tv', '!movie']); // 'tv,!movie' — `!` (негация) сохраняется
animeKindList(['tv', '!movie']); // 'tv,!movie'
seasonList(['summer_2017', '2016', '2014_2016', '199x']); // 'summer_2017,2016,2014_2016,199x'
idsString([5114, '2', 3]); // '5114,2,3' — числа приводятся к строке
idsString(['abc']); // ShikimoriArgumentError, синхронно
```

### listFilter и idsString

- `listFilter(values)` — соединяет значения через запятую без пробелов; пустой список —
  пустая строка; негация `!` не трактуется особо — просто сохраняется;
- `idsString(ids)` — строка id для переменной `ids`; числа приводятся к строке, как в
  `byIds`; нецифровой id (нецелое число, `'abc'`, `NaN`) — синхронный
  `ShikimoriArgumentError`: функция чистая и синхронная, правило rejected promise (API-4)
  касается async-методов. Дедупликации нет — она в `byIds`.

### Обёртки и литеральные union

| Обёртка           | Скаляр снимка SDL   | Константа значений | Тип значения / фильтра |
| ----------------- | ------------------- | ------------------ | ---------------------- |
| `animeKindList`   | `AnimeKindString`   | `ANIME_KINDS`      | `AnimeKindFilter`      |
| `animeStatusList` | `AnimeStatusString` | `ANIME_STATUSES`   | `AnimeStatusFilter`    |
| `durationList`    | `DurationString`    | `DURATIONS`        | `DurationFilter`       |
| `mangaKindList`   | `MangaKindString`   | `MANGA_KINDS`      | `MangaKindFilter`      |
| `mangaStatusList` | `MangaStatusString` | `MANGA_STATUSES`   | `MangaStatusFilter`    |
| `mylistList`      | `MylistString`      | `MYLIST_VALUES`    | `MylistFilter`         |
| `originList`      | `OriginString`      | `ORIGINS`          | `OriginFilter`         |
| `ratingList`      | `RatingString`      | `RATINGS`          | `RatingFilter`         |
| `seasonList`      | `SeasonString`      | `SEASON_NAMES`     | `Season`               |

- типы `*Filter` — union значений и форм с негацией `` `!${Value}` ``; у сезона негации нет:
  `seasonList` принимает только `Season`;
- сезон (`Season`) — формы из шаблонов описания `SeasonString`: имя сезона
  (`winter`, `spring`, `summer`, `fall`), имя с годом (`summer_2017`), год (`2016`),
  диапазон двух лет (`2014_2016`), десятилетие — три цифры и `x` (`199x`); годы — только
  19xx–20xx (полный четырёхцифровой шаблон не компилируется как union литералов — TS2590);
- `ova/ona` в `ANIME_KINDS` скопирован дословно из описания `AnimeKindString` (в
  `AnimeKindEnum` его нет) — порядок и состав значений сверяются с файлом снимка тестом.
