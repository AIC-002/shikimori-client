// Обёртки скрывают переменные, которыми управляет helper (page, limit, order,
// ids, chunkSize), и принудительно требуют токен для приватных операций.

import { byIds } from '../helpers/by-ids.ts';
import { paginate } from '../helpers/paginate.ts';
import type { Requester } from '../helpers/requester.ts';
import type { ByIdsResult, Priority, RequestOptions } from '../types.ts';
import {
  AnimeByIdsDocument,
  AnimeCharactersDocument,
  AnimeDetailsDocument,
  AnimesOrderedByIdDocument,
  CharactersByIdsDocument,
  CurrentUserDocument,
  GenresDocument,
  MangaByIdsDocument,
  MangaDetailsDocument,
  MangasOrderedByIdDocument,
  OwnUserRatesDocument,
  PeopleByIdsDocument,
} from '../generated/graphql.ts';
import type {
  AnimeByIdsQuery,
  AnimeCharactersQuery,
  AnimeDetailsQuery,
  AnimesOrderedByIdQueryVariables,
  CharactersByIdsQuery,
  CurrentUserQuery,
  GenresQuery,
  GenresQueryVariables,
  MangaByIdsQuery,
  MangaDetailsQuery,
  MangasOrderedByIdQueryVariables,
  OwnUserRatesQuery,
  OwnUserRatesQueryVariables,
  PeopleByIdsQuery,
} from '../generated/graphql.ts';

export {
  AnimeByIdsDocument,
  AnimeCharactersDocument,
  AnimeDetailsDocument,
  AnimesOrderedByIdDocument,
  CharactersByIdsDocument,
  CurrentUserDocument,
  GenresDocument,
  MangaByIdsDocument,
  MangaDetailsDocument,
  MangasOrderedByIdDocument,
  OwnUserRatesDocument,
  PeopleByIdsDocument,
} from '../generated/graphql.ts';
export type {
  AnimeByIdsQuery,
  AnimeByIdsQueryVariables,
  AnimeCharactersQuery,
  AnimeCharactersQueryVariables,
  AnimeDetailsQuery,
  AnimeDetailsQueryVariables,
  AnimesOrderedByIdQuery,
  AnimesOrderedByIdQueryVariables,
  CharactersByIdsQuery,
  CharactersByIdsQueryVariables,
  CurrentUserQuery,
  CurrentUserQueryVariables,
  GenresQuery,
  GenresQueryVariables,
  MangaByIdsQuery,
  MangaByIdsQueryVariables,
  MangaDetailsQuery,
  MangaDetailsQueryVariables,
  MangasOrderedByIdQuery,
  MangasOrderedByIdQueryVariables,
  OwnUserRatesQuery,
  OwnUserRatesQueryVariables,
  PeopleByIdsQuery,
  PeopleByIdsQueryVariables,
} from '../generated/graphql.ts';

/** Карточка тайтла-аниме встроенных документов (проекция ≤ 10 полей). */
export type AnimeCard = AnimeByIdsQuery['animes'][number];
/** Карточка манг встроенных документов (проекция ≤ 10 полей). */
export type MangaCard = MangaByIdsQuery['mangas'][number];
/** Полная карточка аниме (документ AnimeDetails). */
export type AnimeDetails = AnimeDetailsQuery['animes'][number];
/** Аниме с ролями персонажей без описаний (документ AnimeCharacters). */
export type AnimeCharacters = AnimeCharactersQuery['animes'][number];
/** Полная карточка манги (документ MangaDetails). */
export type MangaDetails = MangaDetailsQuery['mangas'][number];
/** Жанр (документ Genres). */
export type GenreItem = GenresQuery['genres'][number];
/** Персонаж (документ CharactersByIds). */
export type CharacterItem = CharactersByIdsQuery['characters'][number];
/** Человек (документ PeopleByIds). */
export type PersonItem = PeopleByIdsQuery['people'][number];
/** Оценка текущего пользователя (документ OwnUserRates). */
export type UserRateItem = OwnUserRatesQuery['userRates'][number];

/**
 * Настройки обёрток пагинации: как PaginateSettings, но `extract` фиксирован
 * документом, а `limit` по умолчанию берётся из документа (50).
 */
export interface PageSettings {
  /** Целое > 0 и ≤ 50; подставляется в переменную limit вместо документной. */
  readonly limit?: number | undefined;
  readonly startPage?: number | undefined; // 1; целое ≥ 1
  readonly maxPages?: number | undefined; // целое ≥ 1; без ограничения
  readonly priority?: Priority | undefined; // 'background'
  readonly signal?: AbortSignal | undefined;
}

/** Настройки обёрток батч-загрузки: размер чанка и форма ids фиксированы документом. */
export interface BatchSettings {
  readonly priority?: Priority | undefined; // 'background'
  readonly signal?: AbortSignal | undefined;
  readonly adaptive?: boolean | undefined; // true — делить чанк при бюджетной ошибке
}

/** Адаптер над Requester, принудительно требующий токен: без токена — отказ до I/O. */
function withRequiredAuth(requester: Requester): Requester {
  return {
    request(document, variables, options) {
      return requester.request(document, variables, { ...options, auth: 'required' });
    },
  };
}

/** Жанры каталога по типу записи (аниме или манги). */
export function genres(
  requester: Requester,
  variables: GenresQueryVariables,
  options?: RequestOptions,
): Promise<GenresQuery> {
  return requester.request(GenresDocument, variables, options);
}

/** Профиль текущего пользователя; без токена — отказ до какого-либо запроса. */
export function currentUser(
  requester: Requester,
  options?: RequestOptions,
): Promise<CurrentUserQuery> {
  return withRequiredAuth(requester).request(CurrentUserDocument, {}, options);
}

/**
 * Страницы каталога аниме по возрастанию id, каждая — отдельный запрос.
 * `order` зафиксирован значением `id` и переданным в переменных игнорируется;
 * `page`/`limit` управляются итерацией, фильтры каталога — в `variables`.
 */
export function animesOrderedById(
  requester: Requester,
  variables: Omit<AnimesOrderedByIdQueryVariables, 'page' | 'limit' | 'order'>,
  settings: PageSettings = {},
): AsyncIterable<AnimeCard[]> {
  return paginate(
    requester,
    AnimesOrderedByIdDocument,
    { ...variables, order: 'id' },
    {
      extract: (result) => result.animes,
      limit: settings.limit ?? 50,
      startPage: settings.startPage,
      maxPages: settings.maxPages,
      priority: settings.priority,
      signal: settings.signal,
    },
  );
}

/**
 * Страницы каталога манг по возрастанию id, каждая — отдельный запрос.
 * `order` зафиксирован значением `id`; `page`/`limit` управляются итерацией.
 */
export function mangasOrderedById(
  requester: Requester,
  variables: Omit<MangasOrderedByIdQueryVariables, 'page' | 'limit' | 'order'>,
  settings: PageSettings = {},
): AsyncIterable<MangaCard[]> {
  return paginate(
    requester,
    MangasOrderedByIdDocument,
    { ...variables, order: 'id' },
    {
      extract: (result) => result.mangas,
      limit: settings.limit ?? 50,
      startPage: settings.startPage,
      maxPages: settings.maxPages,
      priority: settings.priority,
      signal: settings.signal,
    },
  );
}

/**
 * Оценки текущего пользователя страницами по 50. Токен обязателен; `userId`
 * отбрасывается и в runtime (сервер без него берёт текущего пользователя),
 * сортировка зафиксирована по возрастанию id — итерация по страницам на другом
 * порядке зацикливается.
 */
export function ownUserRates(
  requester: Requester,
  variables: Omit<OwnUserRatesQueryVariables, 'userId' | 'order' | 'page' | 'limit'>,
  settings: PageSettings = {},
): AsyncIterable<UserRateItem[]> {
  return paginate(
    withRequiredAuth(requester),
    OwnUserRatesDocument,
    {
      targetType: variables.targetType,
      status: variables.status,
      order: { field: 'id', order: 'asc' },
    },
    {
      extract: (result) => result.userRates,
      limit: settings.limit ?? 50,
      startPage: settings.startPage,
      maxPages: settings.maxPages,
      priority: settings.priority,
      signal: settings.signal,
    },
  );
}

/**
 * Карточки аниме по id чанками по 50. Результат — в порядке запрошенных id;
 * `missing` — запрошенные, но не возвращённые сервером id, `invalid` — нецифровые.
 */
export function animeByIds(
  requester: Requester,
  ids: readonly (string | number)[],
  settings: BatchSettings = {},
): Promise<ByIdsResult<AnimeCard>> {
  return byIds(requester, AnimeByIdsDocument, ids, {
    extract: (result) => result.animes,
    getId: (anime) => anime.id,
    chunkSize: 50,
    variables: {},
    priority: settings.priority,
    signal: settings.signal,
    adaptive: settings.adaptive,
  });
}

/** Карточки манг по id чанками по 50; результат — в порядке запрошенных id. */
export function mangaByIds(
  requester: Requester,
  ids: readonly (string | number)[],
  settings: BatchSettings = {},
): Promise<ByIdsResult<MangaCard>> {
  return byIds(requester, MangaByIdsDocument, ids, {
    extract: (result) => result.mangas,
    getId: (manga) => manga.id,
    chunkSize: 50,
    variables: {},
    priority: settings.priority,
    signal: settings.signal,
    adaptive: settings.adaptive,
  });
}

/** Персонажи по id чанками по 50; результат — в порядке запрошенных id. */
export function charactersByIds(
  requester: Requester,
  ids: readonly (string | number)[],
  settings: BatchSettings = {},
): Promise<ByIdsResult<CharacterItem>> {
  return byIds(requester, CharactersByIdsDocument, ids, {
    extract: (result) => result.characters,
    getId: (character) => character.id,
    chunkSize: 50,
    variables: {},
    priority: settings.priority,
    signal: settings.signal,
    adaptive: settings.adaptive,
  });
}

/**
 * Люди по id чанками по 50; `ids` отправляются списком (`[ID!]!`), а не строкой
 * через запятую. Результат — в порядке запрошенных id.
 */
export function peopleByIds(
  requester: Requester,
  ids: readonly (string | number)[],
  settings: BatchSettings = {},
): Promise<ByIdsResult<PersonItem>> {
  return byIds(requester, PeopleByIdsDocument, ids, {
    extract: (result) => result.people,
    getId: (person) => person.id,
    format: 'list',
    chunkSize: 50,
    variables: {},
    priority: settings.priority,
    signal: settings.signal,
    adaptive: settings.adaptive,
  });
}

/**
 * Полные карточки аниме по id. Чанк — 10 id: «тяжёлая» проекция упирается в
 * бюджет результата сервера на больших чанках; при бюджетной ошибке чанк
 * делится пополам (`adaptive`), результат — в порядке запрошенных id.
 */
export function animeDetails(
  requester: Requester,
  ids: readonly (string | number)[],
  settings: BatchSettings = {},
): Promise<ByIdsResult<AnimeDetails>> {
  return byIds(requester, AnimeDetailsDocument, ids, {
    extract: (result) => result.animes,
    getId: (anime) => anime.id,
    chunkSize: 10,
    variables: {},
    priority: settings.priority,
    signal: settings.signal,
    adaptive: settings.adaptive,
  });
}

/**
 * Аниме с ролями персонажей без описаний по id чанками по 10; при бюджетной
 * ошибке сервера чанк делится пополам (`adaptive`), результат — в порядке
 * запрошенных id.
 */
export function animeCharacters(
  requester: Requester,
  ids: readonly (string | number)[],
  settings: BatchSettings = {},
): Promise<ByIdsResult<AnimeCharacters>> {
  return byIds(requester, AnimeCharactersDocument, ids, {
    extract: (result) => result.animes,
    getId: (anime) => anime.id,
    chunkSize: 10,
    variables: {},
    priority: settings.priority,
    signal: settings.signal,
    adaptive: settings.adaptive,
  });
}

/**
 * Полные карточки манг по id чанками по 10 (бюджет результата сервера);
 * результат — в порядке запрошенных id.
 */
export function mangaDetails(
  requester: Requester,
  ids: readonly (string | number)[],
  settings: BatchSettings = {},
): Promise<ByIdsResult<MangaDetails>> {
  return byIds(requester, MangaDetailsDocument, ids, {
    extract: (result) => result.mangas,
    getId: (manga) => manga.id,
    chunkSize: 10,
    variables: {},
    priority: settings.priority,
    signal: settings.signal,
    adaptive: settings.adaptive,
  });
}
