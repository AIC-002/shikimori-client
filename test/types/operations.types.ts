// T4 на реальных документах (§6.3, стадия 5): сгенерированные документы и
// обёртки ./operations типизируются против request()/paginate()/byIds();
// управляемые helper'ом переменные наружу не отдаются. Файл проверяет только
// `tsc --project test/types/tsconfig.json`, раннер его не запускает.

import type { ShikimoriClient, ByIdsResult } from '../../src/index.ts';
import {
  AnimeByIdsDocument,
  AnimeCharactersDocument,
  AnimesOrderedByIdDocument,
  PeopleByIdsDocument,
  animeByIds,
  animeCharacters,
  animeDetails,
  animesOrderedById,
  charactersByIds,
  currentUser,
  genres,
  mangaByIds,
  mangaDetails,
  mangasOrderedById,
  ownUserRates,
  peopleByIds,
} from '../../src/public/operations.ts';
import type {
  AnimeByIdsQuery,
  AnimeCard,
  AnimeCharacters,
  AnimeCharactersQuery,
  AnimeDetails,
  CharacterItem,
  CurrentUserQuery,
  GenresQuery,
  MangaCard,
  MangaDetails,
  PersonItem,
  UserRateItem,
} from '../../src/public/operations.ts';

declare const client: ShikimoriClient;

// T4: сгенерированный документ выводит тип результата и переменных
const requestByIds: Promise<AnimeByIdsQuery> = client.request(AnimeByIdsDocument, {
  ids: '5114',
});
// limit объявлен в документе с дефолтом — опционален
const requestByIdsLimited: Promise<AnimeByIdsQuery> = client.request(AnimeByIdsDocument, {
  ids: '5114',
  limit: 10,
});
const requestCharacters: Promise<AnimeCharactersQuery> = client.request(AnimeCharactersDocument, {
  ids: '7',
});
void [requestByIds, requestByIdsLimited, requestCharacters];

// helper'ы стадии 3b принимают сгенерированные документы
const paged: AsyncIterable<AnimeCard[]> = client.paginate(
  AnimesOrderedByIdDocument,
  { status: 'ongoing' },
  { extract: (result) => result.animes, limit: 50 },
);
void paged;
const batched: Promise<ByIdsResult<PersonItem>> = client.byIds(PeopleByIdsDocument, ['1'], {
  extract: (result) => result.people,
  getId: (person) => person.id,
  format: 'list',
  variables: {},
});
void batched;

// обёртки: первый аргумент — ShikimoriClient (структурно Requester)
const wGenres: Promise<GenresQuery> = genres(client, { entryType: 'Anime' });
const wUser: Promise<CurrentUserQuery> = currentUser(client);
const wAnimes: AsyncIterable<AnimeCard[]> = animesOrderedById(client, {});
const wMangas: AsyncIterable<MangaCard[]> = mangasOrderedById(client, { kind: 'manga' });
const wRates: AsyncIterable<UserRateItem[]> = ownUserRates(client, { targetType: 'Anime' });
const wAnimeByIds: Promise<ByIdsResult<AnimeCard>> = animeByIds(client, ['5114']);
const wMangaByIds: Promise<ByIdsResult<MangaCard>> = mangaByIds(client, [5114]);
const wCharacters: Promise<ByIdsResult<CharacterItem>> = charactersByIds(client, ['1']);
const wPeople: Promise<ByIdsResult<PersonItem>> = peopleByIds(client, ['1', '2']);
const wAnimeDetails: Promise<ByIdsResult<AnimeDetails>> = animeDetails(client, ['5114']);
const wAnimeCharacters: Promise<ByIdsResult<AnimeCharacters>> = animeCharacters(client, ['7']);
const wMangaDetails: Promise<ByIdsResult<MangaDetails>> = mangaDetails(client, ['5114']);
void [
  wGenres,
  wUser,
  wAnimes,
  wMangas,
  wRates,
  wAnimeByIds,
  wMangaByIds,
  wCharacters,
  wPeople,
  wAnimeDetails,
  wAnimeCharacters,
  wMangaDetails,
];

// переменные вне контроля вызывающего скрыты типами обёрток
// @ts-expect-error order фиксируется обёрткой
void animesOrderedById(client, { order: 'ranked' });
// @ts-expect-error userId скрыт — всегда текущий пользователь
void ownUserRates(client, { userId: '1' });
// @ts-expect-error chunkSize детерминирован документом (10)
void animeDetails(client, ['5114'], { chunkSize: 5 });
// @ts-expect-error формат ids определяет документ
void animeByIds(client, ['5114'], { format: 'list' });
// @ts-expect-error переменные документа батча не отдаются
void peopleByIds(client, ['1'], { variables: {} });
