# Типы схемы и снимок SDL

Справочник по подпутию `shikimori-client/schema` (стадия 5, §4.8, D-0028): карта скаляров
`SHIKIMORI_SCALARS` для конфигов кодогенерации и полные типы схемы из снимка SDL.
Написан по коду `src/public/schema.ts` и `src/generated/schema-types.ts`; состав сверен с
`test/unit/schema.test.ts` (S1) и `test/unit/codegen.test.ts` (P5).

Обновление снимка — [schema-updates.md](./schema-updates.md); использование карты в
кодогенерации потребителя — [codegen.md](./codegen.md).

## Импорт: подпуть `shikimori-client/schema`

```ts
import { SHIKIMORI_SCALARS } from 'shikimori-client/schema';
import type { Anime, Scalars, UserRateOrderInputType } from 'shikimori-client/schema';
```

## SHIKIMORI_SCALARS

Карта «скаляр схемы → TS-тип» для `scalars` в конфиге `@graphql-codegen`. 13 ключей:
12 кастомных скаляров снимка + встроенный `ID`. Тип —
`Readonly<Record<string, ScalarMapping>>`, где `ScalarMapping = string | { input: string;
output: string }`.

| Ключ                | Отображение                             |
| ------------------- | --------------------------------------- |
| `ID`                | `{ input: 'string', output: 'string' }` |
| `PositiveInt`       | `{ input: 'number', output: 'number' }` |
| `ISO8601Date`       | `'string'`                              |
| `ISO8601DateTime`   | `'string'`                              |
| `AnimeKindString`   | `'string'`                              |
| `AnimeStatusString` | `'string'`                              |
| `DurationString`    | `'string'`                              |
| `MangaKindString`   | `'string'`                              |
| `MangaStatusString` | `'string'`                              |
| `MylistString`      | `'string'`                              |
| `OriginString`      | `'string'`                              |
| `RatingString`      | `'string'`                              |
| `SeasonString`      | `'string'`                              |

Даты — строки без разбора в `Date`; скаляры-списки (`AnimeKindString` и остальные) —
строки-фильтры «значения через запятую», их значения формируют обёртки
[helpers.md](./helpers.md), «Скаляры-списки».

Библиотечный конфиг `codegen.ts` использует ту же карту по ссылке (`scalars:
SHIKIMORI_SCALARS`, проверка S1 — по идентичности) и `strictScalars: true`: непокрытый
скаляр валит кодогенерацию вместо молчаливого `unknown`. Поэтому дрейф снимка — новый
скаляр — ломает `pnpm codegen`, а не типы; страж S1 (`test/unit/schema.test.ts`) сверяет
набор кастомных скаляров снимка (12) с ключами карты без `ID` и падает с точным отличием.

## Полные типы схемы

`export type *` из `src/generated/schema-types.ts` (плагин `typescript`, `enumsAsTypes:
true`, `skipTypename: true` — второй вывод генератора):

- 25 объектных типов: `Anime`, `Character`, `CharacterRole`, `Contest`, `ContestMatch`,
  `ContestRound`, `ExternalLink`, `Genre`, `IncompleteDate`, `Manga`, `Mutation`, `Person`,
  `PersonRole`, `Poster`, `Publisher`, `Query`, `Related`, `ScoreStat`, `Screenshot`,
  `StatusStat`, `Studio`, `Topic`, `User`, `UserRate`, `Video`;
- 21 enum: `AnimeKindEnum`, `AnimeOriginEnum`, `AnimeRatingEnum`, `AnimeStatusEnum`,
  `ContestMatchStateEnum`, `ContestMemberTypeEnum`, `ContestRoundStateEnum`,
  `ContestStateEnum`, `ContestStrategyTypeEnum`, `ExternalLinkKindEnum`,
  `GenreEntryTypeEnum`, `GenreKindEnum`, `MangaKindEnum`, `MangaStatusEnum`, `OrderEnum`,
  `RelationKindEnum`, `SortOrderEnum`, `UserRateOrderFieldEnum`, `UserRateStatusEnum`,
  `UserRateTargetTypeEnum`, `VideoKindEnum`;
- входной тип `UserRateOrderInputType` (`{ field: UserRateOrderFieldEnum; order:
SortOrderEnum }`);
- `Scalars` — все скаляры снимка: 5 встроенных (`String`, `Int`, `Float`, `Boolean`, `ID`)
  плюс 13 ключей карты; каждая запись — `{ input; output }`;
- вспомогательные `Maybe<T>` / `InputMaybe<T>`;
- типы аргументов корня: `QueryAnimesArgs`, `QueryCharactersArgs`, `QueryContestsArgs`,
  `QueryGenresArgs`, `QueryMangasArgs`, `QueryPeopleArgs`, `QueryUserRatesArgs`,
  `QueryUsersArgs`.

Страж S1 проверяет, что каждый объектный тип и enum снимка присутствует в выводе, а блок
`Scalars` — что его ключи равны объединению встроенных и ключей карты.

Типы для результатов встроенных операций подпуть не экспортирует: имена enum в двух выводах
генератора одноимённы (TS2308), поэтому документам типы даёт `./operations`
(`src/generated/graphql.ts`), а этот вход — только полную схему
([operations.md](./operations.md)).

```ts
import type { Anime, Scalars } from 'shikimori-client/schema';

type IdOutput = Scalars['ID']['output']; // string
const title: Anime | null = null;
```

## Снимок версионирован

Файл `schema/shikimori.schema.graphql` коммитится в репозиторий и публикуется с пакетом
(`files: ["dist", "schema"]`, подпуть `shikimori-client/shikimori.schema.graphql` в карте
`exports`). Живой эндпоинт не является входом кодогенерации — ни библиотечной, ни
потребительской; обновление снимка — вручную через
[schema-updates.md](./schema-updates.md). Источник истины для типов — снимок на версии
пакета: у потребителя типы соответствуют SDL из его `node_modules`.

## Mutation

`Mutation` присутствует в снимке как часть полной схемы SDL, но библиотека остаётся
«только чтение»: встроенных операций записи нет — все 11 операций `./operations` — `query`,
и запись списков остаётся в потребителе. Сам клиент `mutation`-документ не отклоняет
(отключает ретраи — [client.md](./client.md)), `subscription` отклоняется.
