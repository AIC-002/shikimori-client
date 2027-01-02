/* eslint-disable */
import type { DocumentTypeDecoration } from '../graphql/typed-document.ts';
/** Internal type. DO NOT USE DIRECTLY. */
type Exact<T extends { [key: string]: unknown }> = { [K in keyof T]: T[K] };
/** Internal type. DO NOT USE DIRECTLY. */
export type Incremental<T> = T | { [P in keyof T]?: P extends ' $fragmentName' | '__typename' ? T[P] : never };
export type AnimeKindEnum =
  /** CM */
  | 'cm'
  /** Movie */
  | 'movie'
  /** Music */
  | 'music'
  /** ONA */
  | 'ona'
  /** OVA */
  | 'ova'
  /** PV */
  | 'pv'
  /** Special */
  | 'special'
  /** TV Series */
  | 'tv'
  /** TV Special */
  | 'tv_special';

export type AnimeOriginEnum =
  /** Book */
  | 'book'
  /** Card game */
  | 'card_game'
  /** 4-koma manga */
  | 'four_koma_manga'
  /** Game */
  | 'game'
  /** Light novel */
  | 'light_novel'
  /** Manga */
  | 'manga'
  /** Mixed media */
  | 'mixed_media'
  /** Music */
  | 'music'
  /** Novel */
  | 'novel'
  /** Original */
  | 'original'
  /** Other */
  | 'other'
  /** Picture book */
  | 'picture_book'
  /** Radio */
  | 'radio'
  /** Unknown */
  | 'unknown'
  /** Visual novel */
  | 'visual_novel'
  /** Web manga */
  | 'web_manga'
  /** Web novel */
  | 'web_novel';

export type AnimeRatingEnum =
  /** G */
  | 'g'
  /** None */
  | 'none'
  /** PG */
  | 'pg'
  /** PG-13 */
  | 'pg_13'
  /** R-17 */
  | 'r'
  /** R+ */
  | 'r_plus'
  /** Rx */
  | 'rx';

export type AnimeStatusEnum =
  /** Planned */
  | 'anons'
  /** Airing */
  | 'ongoing'
  /** Released */
  | 'released';

export type ExternalLinkKindEnum =
  /** Amazon */
  | 'amazon'
  /** Amediateka */
  | 'amediateka'
  /** AniDB */
  | 'anime_db'
  /** Anime News Network */
  | 'anime_news_network'
  /** Crunchyroll */
  | 'crunchyroll'
  /** DEEP */
  | 'deep'
  /** Hidive */
  | 'hidive'
  /** Hulu */
  | 'hulu'
  /** Ivi */
  | 'ivi'
  /** Kage Project */
  | 'kage_project'
  /** KinoPoisk */
  | 'kinopoisk'
  /** KinoPoisk HD */
  | 'kinopoisk_hd'
  /** Mangachan */
  | 'mangachan'
  /** MangaDex */
  | 'mangadex'
  /** MangaFox */
  | 'mangafox'
  /** Mangahub */
  | 'mangahub'
  /** MangaLib */
  | 'mangalib'
  /** Baka-Updates */
  | 'mangaupdates'
  /** MyAnimeList */
  | 'myanimelist'
  /** Netflix */
  | 'netflix'
  /** Novel.tl */
  | 'novel_tl'
  /** Novel Updates */
  | 'novelupdates'
  /** Official Site */
  | 'official_site'
  /** Okko */
  | 'okko'
  /** RanobeLib */
  | 'ranobelib'
  /** ReadManga */
  | 'readmanga'
  /** ReManga */
  | 'remanga'
  /** RuRanobe */
  | 'ruranobe'
  /** Senkuro */
  | 'senkuro'
  /** Shikimori */
  | 'shiki'
  /** Anime 365 */
  | 'smotret_anime'
  /** Twitter/X */
  | 'twitter'
  /** Wikipedia */
  | 'wikipedia'
  /** Wink */
  | 'wink'
  /** World Art */
  | 'world_art'
  /** Youtube */
  | 'youtube';

export type GenreEntryTypeEnum =
  /** Anime */
  | 'Anime'
  /** Manga */
  | 'Manga';

export type GenreKindEnum =
  /** Demographic */
  | 'demographic'
  /** Genre */
  | 'genre'
  /** Theme */
  | 'theme';

export type MangaKindEnum =
  /** Doujin */
  | 'doujin'
  /** Light Novel */
  | 'light_novel'
  /** Manga */
  | 'manga'
  /** Manhua */
  | 'manhua'
  /** Manhwa */
  | 'manhwa'
  /** Novel */
  | 'novel'
  /** One Shot */
  | 'one_shot';

export type MangaStatusEnum =
  /** Planned */
  | 'anons'
  /** Discontinued */
  | 'discontinued'
  /** Publishing */
  | 'ongoing'
  /** Paused */
  | 'paused'
  /** Published */
  | 'released';

export type OrderEnum =
  /** By release date */
  | 'aired_on'
  /** created_at */
  | 'created_at'
  /** created_at_desc */
  | 'created_at_desc'
  /** By number of episodes */
  | 'episodes'
  /** By ID */
  | 'id'
  /** id_desc */
  | 'id_desc'
  /** By type */
  | 'kind'
  /** In alphabetical order */
  | 'name'
  /** By popularity */
  | 'popularity'
  /** By random */
  | 'random'
  /** By rank */
  | 'ranked'
  /** By random */
  | 'ranked_random'
  /** By Shikimori ranking */
  | 'ranked_shiki'
  /** By status */
  | 'status'
  /** By field updated_at on entity */
  | 'updated_at'
  /** updated_at_desc */
  | 'updated_at_desc';

export type RelationKindEnum =
  /** Adaptation */
  | 'adaptation'
  /** Alternative Setting */
  | 'alternative_setting'
  /** Alternative Version */
  | 'alternative_version'
  /** Character */
  | 'character'
  /** Full Story */
  | 'full_story'
  /** Other */
  | 'other'
  /** Parent Story */
  | 'parent_story'
  /** Prequel */
  | 'prequel'
  /** Sequel */
  | 'sequel'
  /** Side Story */
  | 'side_story'
  /** Spin-off */
  | 'spin_off'
  /** Summary */
  | 'summary';

export type SortOrderEnum =
  /** Sort in ascending order */
  | 'asc'
  /** Sort in descending order */
  | 'desc';

export type UserRateOrderFieldEnum =
  /** By id */
  | 'id'
  /** By updated_at */
  | 'updated_at';

export type UserRateOrderInputType = {
  field: UserRateOrderFieldEnum;
  order: SortOrderEnum;
};

export type UserRateStatusEnum =
  /** Completed */
  | 'completed'
  /** Dropped */
  | 'dropped'
  /** On Hold */
  | 'on_hold'
  /** Planned to Watch */
  | 'planned'
  /** Rewatching */
  | 'rewatching'
  /** Watching */
  | 'watching';

export type UserRateTargetTypeEnum =
  /** Anime */
  | 'Anime'
  /** Manga */
  | 'Manga';

export type VideoKindEnum =
  /** Character trailer */
  | 'character_trailer'
  /** Clip */
  | 'clip'
  /** CM */
  | 'cm'
  /** ED */
  | 'ed'
  /** Episode preview */
  | 'episode_preview'
  /** OP */
  | 'op'
  /** Music */
  | 'op_ed_clip'
  /** Other */
  | 'other'
  /** PV */
  | 'pv';

export type AnimeByIdsQueryVariables = Exact<{
  ids: string;
  limit?: number | null | undefined;
}>;


export type AnimeByIdsQuery = { animes: Array<{ id: string, name: string, russian: string | null, kind: AnimeKindEnum | null, status: AnimeStatusEnum | null, score: number | null, url: string, poster: { mainUrl: string } | null, airedOn: { year: number | null } | null }> };

export type AnimeCharactersQueryVariables = Exact<{
  ids: string;
  limit?: number | null | undefined;
}>;


export type AnimeCharactersQuery = { animes: Array<{ id: string, characterRoles: Array<{ id: string, rolesEn: Array<string>, character: { id: string, name: string, russian: string | null, url: string, poster: { mainUrl: string } | null } }> | null }> };

export type AnimeDetailsQueryVariables = Exact<{
  ids: string;
  limit?: number | null | undefined;
}>;


export type AnimeDetailsQuery = { animes: Array<{ id: string, name: string, russian: string | null, english: string | null, japanese: string | null, synonyms: Array<string>, kind: AnimeKindEnum | null, status: AnimeStatusEnum | null, rating: AnimeRatingEnum | null, isCensored: boolean | null, score: number | null, malScore: number | null, malId: string | null, episodes: number, episodesAired: number, duration: number | null, season: string | null, origin: AnimeOriginEnum | null, franchise: string | null, licenseNameRu: string | null, licensors: Array<string> | null, description: string | null, descriptionSource: string | null, url: string, opengraphImageUrl: string | null, createdAt: string, updatedAt: string, nextEpisodeAt: string | null, fandubbers: Array<string>, fansubbers: Array<string>, airedOn: { date: string | null, year: number | null, month: number | null, day: number | null } | null, releasedOn: { date: string | null, year: number | null, month: number | null, day: number | null } | null, poster: { id: string, mainUrl: string, originalUrl: string, miniUrl: string } | null, genres: Array<{ id: string, name: string, russian: string, kind: GenreKindEnum, entryType: GenreEntryTypeEnum }> | null, studios: Array<{ id: string, name: string, imageUrl: string | null }>, screenshots: Array<{ id: string, originalUrl: string, x166Url: string, x332Url: string }>, videos: Array<{ id: string, imageUrl: string, kind: VideoKindEnum, name: string | null, playerUrl: string, url: string }>, externalLinks: Array<{ id: string | null, kind: ExternalLinkKindEnum, url: string }> | null, related: Array<{ id: string, relationKind: RelationKindEnum, relationText: string, anime: { id: string, name: string, russian: string | null, kind: AnimeKindEnum | null } | null, manga: { id: string, name: string, russian: string | null, kind: MangaKindEnum | null } | null }> | null, scoresStats: Array<{ count: number, score: number }> | null, statusesStats: Array<{ count: number, status: UserRateStatusEnum }> | null }> };

export type AnimesOrderedByIdQueryVariables = Exact<{
  page?: number | null | undefined;
  limit?: number | null | undefined;
  order?: OrderEnum | null | undefined;
  kind?: string | null | undefined;
  status?: string | null | undefined;
  season?: string | null | undefined;
  score?: number | null | undefined;
  malScore?: number | null | undefined;
  duration?: string | null | undefined;
  rating?: string | null | undefined;
  origin?: string | null | undefined;
  genre?: string | null | undefined;
  studio?: string | null | undefined;
  franchise?: string | null | undefined;
  censored?: boolean | null | undefined;
  mylist?: string | null | undefined;
  ids?: string | null | undefined;
  excludeIds?: string | null | undefined;
  search?: string | null | undefined;
}>;


export type AnimesOrderedByIdQuery = { animes: Array<{ id: string, name: string, russian: string | null, kind: AnimeKindEnum | null, status: AnimeStatusEnum | null, score: number | null, url: string, poster: { mainUrl: string } | null, airedOn: { year: number | null } | null }> };

export type CharactersByIdsQueryVariables = Exact<{
  ids: string;
}>;


export type CharactersByIdsQuery = { characters: Array<{ id: string, name: string, russian: string | null, japanese: string | null, url: string, isAnime: boolean, isManga: boolean, isRanobe: boolean, poster: { mainUrl: string } | null }> };

export type CurrentUserQueryVariables = Exact<{ [key: string]: never; }>;


export type CurrentUserQuery = { currentUser: { id: string, nickname: string, avatarUrl: string, lastOnlineAt: string, url: string } | null };

export type GenresQueryVariables = Exact<{
  entryType: GenreEntryTypeEnum;
}>;


export type GenresQuery = { genres: Array<{ id: string, name: string, russian: string, kind: GenreKindEnum, entryType: GenreEntryTypeEnum }> };

export type MangaByIdsQueryVariables = Exact<{
  ids: string;
  limit?: number | null | undefined;
}>;


export type MangaByIdsQuery = { mangas: Array<{ id: string, name: string, russian: string | null, kind: MangaKindEnum | null, status: MangaStatusEnum | null, score: number | null, url: string, poster: { mainUrl: string } | null, airedOn: { year: number | null } | null }> };

export type MangaDetailsQueryVariables = Exact<{
  ids: string;
  limit?: number | null | undefined;
}>;


export type MangaDetailsQuery = { mangas: Array<{ id: string, name: string, russian: string | null, english: string | null, japanese: string | null, synonyms: Array<string>, kind: MangaKindEnum | null, status: MangaStatusEnum | null, isCensored: boolean | null, score: number | null, malScore: number | null, malId: string | null, volumes: number, chapters: number, franchise: string | null, licenseNameRu: string | null, licensors: Array<string> | null, description: string | null, descriptionSource: string | null, url: string, opengraphImageUrl: string | null, createdAt: string, updatedAt: string, airedOn: { date: string | null, year: number | null, month: number | null, day: number | null } | null, releasedOn: { date: string | null, year: number | null, month: number | null, day: number | null } | null, poster: { id: string, mainUrl: string, originalUrl: string, miniUrl: string } | null, genres: Array<{ id: string, name: string, russian: string, kind: GenreKindEnum, entryType: GenreEntryTypeEnum }> | null, publishers: Array<{ id: string, name: string }>, externalLinks: Array<{ id: string | null, kind: ExternalLinkKindEnum, url: string }> | null, related: Array<{ id: string, relationKind: RelationKindEnum, relationText: string, anime: { id: string, name: string, russian: string | null, kind: AnimeKindEnum | null } | null, manga: { id: string, name: string, russian: string | null, kind: MangaKindEnum | null } | null }> | null, scoresStats: Array<{ count: number, score: number }> | null, statusesStats: Array<{ count: number, status: UserRateStatusEnum }> | null }> };

export type MangasOrderedByIdQueryVariables = Exact<{
  page?: number | null | undefined;
  limit?: number | null | undefined;
  order?: OrderEnum | null | undefined;
  kind?: string | null | undefined;
  status?: string | null | undefined;
  season?: string | null | undefined;
  score?: number | null | undefined;
  malScore?: number | null | undefined;
  genre?: string | null | undefined;
  publisher?: string | null | undefined;
  franchise?: string | null | undefined;
  censored?: boolean | null | undefined;
  mylist?: string | null | undefined;
  ids?: string | null | undefined;
  excludeIds?: string | null | undefined;
  search?: string | null | undefined;
}>;


export type MangasOrderedByIdQuery = { mangas: Array<{ id: string, name: string, russian: string | null, kind: MangaKindEnum | null, status: MangaStatusEnum | null, score: number | null, url: string, poster: { mainUrl: string } | null, airedOn: { year: number | null } | null }> };

export type OwnUserRatesQueryVariables = Exact<{
  userId?: string | null | undefined;
  targetType?: UserRateTargetTypeEnum | null | undefined;
  status?: UserRateStatusEnum | null | undefined;
  order?: UserRateOrderInputType | null | undefined;
  page?: number | null | undefined;
  limit?: number | null | undefined;
}>;


export type OwnUserRatesQuery = { userRates: Array<{ id: string, score: number, status: UserRateStatusEnum, episodes: number, chapters: number, volumes: number, rewatches: number, text: string | null, createdAt: string, updatedAt: string, anime: { id: string, name: string, russian: string | null, kind: AnimeKindEnum | null, poster: { mainUrl: string } | null } | null, manga: { id: string, name: string, russian: string | null, kind: MangaKindEnum | null, poster: { mainUrl: string } | null } | null }> };

export type PeopleByIdsQueryVariables = Exact<{
  ids: Array<string> | string;
}>;


export type PeopleByIdsQuery = { people: Array<{ id: string, name: string, russian: string | null, japanese: string | null, url: string, website: string | null, isSeyu: boolean, isProducer: boolean, isMangaka: boolean, poster: { mainUrl: string } | null, birthOn: { year: number | null, month: number | null, day: number | null } | null }> };

export class TypedDocumentString<TResult, TVariables>
  extends String
  implements DocumentTypeDecoration<TResult, TVariables>
{
  __apiType?: NonNullable<DocumentTypeDecoration<TResult, TVariables>['__apiType']>;
  private value: string;
  public __meta__?: Record<string, any> | undefined;

  constructor(value: string, __meta__?: Record<string, any> | undefined) {
    super(value);
    this.value = value;
    this.__meta__ = __meta__;
  }

  override toString(): string & DocumentTypeDecoration<TResult, TVariables> {
    return this.value;
  }
}

export const AnimeByIdsDocument = new TypedDocumentString(`
    query AnimeByIds($ids: String!, $limit: PositiveInt = 50) {
  animes(ids: $ids, limit: $limit) {
    id
    name
    russian
    kind
    status
    score
    url
    poster {
      mainUrl
    }
    airedOn {
      year
    }
  }
}
    `) as unknown as TypedDocumentString<AnimeByIdsQuery, AnimeByIdsQueryVariables>;
export const AnimeCharactersDocument = new TypedDocumentString(`
    query AnimeCharacters($ids: String!, $limit: PositiveInt = 10) {
  animes(ids: $ids, limit: $limit) {
    id
    characterRoles {
      id
      rolesEn
      character {
        id
        name
        russian
        url
        poster {
          mainUrl
        }
      }
    }
  }
}
    `) as unknown as TypedDocumentString<AnimeCharactersQuery, AnimeCharactersQueryVariables>;
export const AnimeDetailsDocument = new TypedDocumentString(`
    query AnimeDetails($ids: String!, $limit: PositiveInt = 10) {
  animes(ids: $ids, limit: $limit) {
    id
    name
    russian
    english
    japanese
    synonyms
    kind
    status
    rating
    isCensored
    score
    malScore
    malId
    episodes
    episodesAired
    duration
    season
    origin
    franchise
    licenseNameRu
    licensors
    description
    descriptionSource
    url
    opengraphImageUrl
    createdAt
    updatedAt
    nextEpisodeAt
    airedOn {
      date
      year
      month
      day
    }
    releasedOn {
      date
      year
      month
      day
    }
    poster {
      id
      mainUrl
      originalUrl
      miniUrl
    }
    genres {
      id
      name
      russian
      kind
      entryType
    }
    studios {
      id
      name
      imageUrl
    }
    fandubbers
    fansubbers
    screenshots {
      id
      originalUrl
      x166Url
      x332Url
    }
    videos {
      id
      imageUrl
      kind
      name
      playerUrl
      url
    }
    externalLinks {
      id
      kind
      url
    }
    related {
      id
      relationKind
      relationText
      anime {
        id
        name
        russian
        kind
      }
      manga {
        id
        name
        russian
        kind
      }
    }
    scoresStats {
      count
      score
    }
    statusesStats {
      count
      status
    }
  }
}
    `) as unknown as TypedDocumentString<AnimeDetailsQuery, AnimeDetailsQueryVariables>;
export const AnimesOrderedByIdDocument = new TypedDocumentString(`
    query AnimesOrderedById($page: PositiveInt = 1, $limit: PositiveInt = 50, $order: OrderEnum = id, $kind: AnimeKindString, $status: AnimeStatusString, $season: SeasonString, $score: Int, $malScore: Int, $duration: DurationString, $rating: RatingString, $origin: OriginString, $genre: String, $studio: String, $franchise: String, $censored: Boolean, $mylist: MylistString, $ids: String, $excludeIds: String, $search: String) {
  animes(
    page: $page
    limit: $limit
    order: $order
    kind: $kind
    status: $status
    season: $season
    score: $score
    malScore: $malScore
    duration: $duration
    rating: $rating
    origin: $origin
    genre: $genre
    studio: $studio
    franchise: $franchise
    censored: $censored
    mylist: $mylist
    ids: $ids
    excludeIds: $excludeIds
    search: $search
  ) {
    id
    name
    russian
    kind
    status
    score
    url
    poster {
      mainUrl
    }
    airedOn {
      year
    }
  }
}
    `) as unknown as TypedDocumentString<AnimesOrderedByIdQuery, AnimesOrderedByIdQueryVariables>;
export const CharactersByIdsDocument = new TypedDocumentString(`
    query CharactersByIds($ids: String!) {
  characters(ids: $ids, limit: 50) {
    id
    name
    russian
    japanese
    url
    isAnime
    isManga
    isRanobe
    poster {
      mainUrl
    }
  }
}
    `) as unknown as TypedDocumentString<CharactersByIdsQuery, CharactersByIdsQueryVariables>;
export const CurrentUserDocument = new TypedDocumentString(`
    query CurrentUser {
  currentUser {
    id
    nickname
    avatarUrl
    lastOnlineAt
    url
  }
}
    `) as unknown as TypedDocumentString<CurrentUserQuery, CurrentUserQueryVariables>;
export const GenresDocument = new TypedDocumentString(`
    query Genres($entryType: GenreEntryTypeEnum!) {
  genres(entryType: $entryType) {
    id
    name
    russian
    kind
    entryType
  }
}
    `) as unknown as TypedDocumentString<GenresQuery, GenresQueryVariables>;
export const MangaByIdsDocument = new TypedDocumentString(`
    query MangaByIds($ids: String!, $limit: PositiveInt = 50) {
  mangas(ids: $ids, limit: $limit) {
    id
    name
    russian
    kind
    status
    score
    url
    poster {
      mainUrl
    }
    airedOn {
      year
    }
  }
}
    `) as unknown as TypedDocumentString<MangaByIdsQuery, MangaByIdsQueryVariables>;
export const MangaDetailsDocument = new TypedDocumentString(`
    query MangaDetails($ids: String!, $limit: PositiveInt = 10) {
  mangas(ids: $ids, limit: $limit) {
    id
    name
    russian
    english
    japanese
    synonyms
    kind
    status
    isCensored
    score
    malScore
    malId
    volumes
    chapters
    franchise
    licenseNameRu
    licensors
    description
    descriptionSource
    url
    opengraphImageUrl
    createdAt
    updatedAt
    airedOn {
      date
      year
      month
      day
    }
    releasedOn {
      date
      year
      month
      day
    }
    poster {
      id
      mainUrl
      originalUrl
      miniUrl
    }
    genres {
      id
      name
      russian
      kind
      entryType
    }
    publishers {
      id
      name
    }
    externalLinks {
      id
      kind
      url
    }
    related {
      id
      relationKind
      relationText
      anime {
        id
        name
        russian
        kind
      }
      manga {
        id
        name
        russian
        kind
      }
    }
    scoresStats {
      count
      score
    }
    statusesStats {
      count
      status
    }
  }
}
    `) as unknown as TypedDocumentString<MangaDetailsQuery, MangaDetailsQueryVariables>;
export const MangasOrderedByIdDocument = new TypedDocumentString(`
    query MangasOrderedById($page: PositiveInt = 1, $limit: PositiveInt = 50, $order: OrderEnum = id, $kind: MangaKindString, $status: MangaStatusString, $season: SeasonString, $score: Int, $malScore: Int, $genre: String, $publisher: String, $franchise: String, $censored: Boolean, $mylist: MylistString, $ids: String, $excludeIds: String, $search: String) {
  mangas(
    page: $page
    limit: $limit
    order: $order
    kind: $kind
    status: $status
    season: $season
    score: $score
    malScore: $malScore
    genre: $genre
    publisher: $publisher
    franchise: $franchise
    censored: $censored
    mylist: $mylist
    ids: $ids
    excludeIds: $excludeIds
    search: $search
  ) {
    id
    name
    russian
    kind
    status
    score
    url
    poster {
      mainUrl
    }
    airedOn {
      year
    }
  }
}
    `) as unknown as TypedDocumentString<MangasOrderedByIdQuery, MangasOrderedByIdQueryVariables>;
export const OwnUserRatesDocument = new TypedDocumentString(`
    query OwnUserRates($userId: ID, $targetType: UserRateTargetTypeEnum, $status: UserRateStatusEnum, $order: UserRateOrderInputType = { field: id, order: asc }, $page: PositiveInt = 1, $limit: PositiveInt = 50) {
  userRates(
    userId: $userId
    targetType: $targetType
    status: $status
    order: $order
    page: $page
    limit: $limit
  ) {
    id
    score
    status
    episodes
    chapters
    volumes
    rewatches
    text
    createdAt
    updatedAt
    anime {
      id
      name
      russian
      kind
      poster {
        mainUrl
      }
    }
    manga {
      id
      name
      russian
      kind
      poster {
        mainUrl
      }
    }
  }
}
    `) as unknown as TypedDocumentString<OwnUserRatesQuery, OwnUserRatesQueryVariables>;
export const PeopleByIdsDocument = new TypedDocumentString(`
    query PeopleByIds($ids: [ID!]!) {
  people(ids: $ids, limit: 50) {
    id
    name
    russian
    japanese
    url
    website
    isSeyu
    isProducer
    isMangaka
    poster {
      mainUrl
    }
    birthOn {
      year
      month
      day
    }
  }
}
    `) as unknown as TypedDocumentString<PeopleByIdsQuery, PeopleByIdsQueryVariables>;