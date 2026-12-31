export type Maybe<T> = T | null;
export type InputMaybe<T> = Maybe<T>;
/** All built-in and custom scalars, mapped to their actual values */
export type Scalars = {
  ID: { input: string; output: string; }
  String: { input: string; output: string; }
  Boolean: { input: boolean; output: boolean; }
  Int: { input: number; output: number; }
  Float: { input: number; output: number; }
  /**
   * List of values separated by comma.
   * Add `!` before value to apply negative filter.
   *
   *
   * `movie` - Movies
   *
   * `music` - Music
   *
   * `ona` - ONA
   *
   * `ova/ona` - OVA/ONA
   *
   * `ova` - OVA
   *
   * `special` - Specials
   *
   * `tv` - TV Series
   *
   * `tv_13` - Short TV Series
   *
   * `tv_24` - Average TV Series
   *
   * `tv_48` - Long TV Series
   *
   * `tv_special` - TV Specials
   *
   * `pv` - Promotional Videos
   *
   * `cm` - Commercial Messages
   */
  AnimeKindString: { input: string; output: string; }
  /**
   * List of values separated by comma.
   * Add `!` before value to apply negative filter.
   *
   *
   * `anons` - Planned
   *
   * `ongoing` - Airing
   *
   * `released` - Released
   */
  AnimeStatusString: { input: string; output: string; }
  /**
   * List of values separated by comma.
   * Add `!` before value to apply negative filter.
   *
   *
   * `S` - Less than 10 minutes
   *
   * `D` - Less than 30 minutes
   *
   * `F` - More than 30 minutes
   */
  DurationString: { input: string; output: string; }
  /** An ISO 8601-encoded date */
  ISO8601Date: { input: string; output: string; }
  /** An ISO 8601-encoded datetime */
  ISO8601DateTime: { input: string; output: string; }
  /**
   * List of values separated by comma.
   * Add `!` before value to apply negative filter.
   *
   *
   * `doujin` - Doujin
   *
   * `manga` - Manga
   *
   * `manhua` - Manhua
   *
   * `manhwa` - Manhwa
   *
   * `light_novel` - Light Novels
   *
   * `novel` - Novels
   *
   * `one_shot` - One Shots
   */
  MangaKindString: { input: string; output: string; }
  /**
   * List of values separated by comma.
   * Add `!` before value to apply negative filter.
   *
   *
   * `anons` - Planned
   *
   * `ongoing` - Publishing
   *
   * `released` - Published
   *
   * `paused` - Paused
   *
   * `discontinued` - Discontinued
   */
  MangaStatusString: { input: string; output: string; }
  /**
   * List of values separated by comma.
   * Add `!` before value to apply negative filter.
   *
   *
   * `planned` - Planned to Watch
   *
   * `watching` - Watching
   *
   * `rewatching` - Rewatching
   *
   * `completed` - Completed
   *
   * `on_hold` - On Hold
   *
   * `dropped` - Dropped
   */
  MylistString: { input: string; output: string; }
  /**
   * List of values separated by comma.
   * Add `!` before value to apply negative filter.
   *
   *
   * `card_game` - Card game
   *
   * `novel` - Novel
   *
   * `radio` - Radio
   *
   * `game` - Game
   *
   * `unknown` - Unknown
   *
   * `book` - Book
   *
   * `light_novel` - Light novel
   *
   * `web_novel` - Web novel
   *
   * `original` - Original
   *
   * `picture_book` - Picture book
   *
   * `music` - Music
   *
   * `manga` - Manga
   *
   * `visual_novel` - Visual novel
   *
   * `other` - Other
   *
   * `web_manga` - Web manga
   *
   * `four_koma_manga` - 4-koma manga
   *
   * `mixed_media` - Mixed media
   */
  OriginString: { input: string; output: string; }
  /** A positive integer (>= 1) */
  PositiveInt: { input: number; output: number; }
  /**
   * List of values separated by comma.
   * Add `!` before value to apply negative filter.
   *
   *
   * `none` - No rating
   *
   * `g` - G - All ages
   *
   * `pg` - PG - Children
   *
   * `pg_13` - PG-13 - Teens 13 or older
   *
   * `r` - R - 17+ recommended (violence & profanity)
   *
   * `r_plus` - R+ - Mild Nudity (may also contain violence & profanity)
   *
   * `rx` - Rx - Hentai (extreme sexual content/nudity)
   */
  RatingString: { input: string; output: string; }
  /**
   * List of values separated by comma.
   * Add `!` before value to apply negative filter.
   *
   *
   * **Examples:**
   *
   * `summer_2017`
   *
   * `2016`
   *
   * `2014_2016`
   *
   * `199x`
   *
   */
  SeasonString: { input: string; output: string; }
};

export type Anime = {
  airedOn?: Maybe<IncompleteDate>;
  characterRoles?: Maybe<Array<CharacterRole>>;
  chronology?: Maybe<Array<Anime>>;
  createdAt: Scalars['ISO8601DateTime']['output'];
  description?: Maybe<Scalars['String']['output']>;
  descriptionHtml?: Maybe<Scalars['String']['output']>;
  descriptionSource?: Maybe<Scalars['String']['output']>;
  /** Duration in minutes */
  duration?: Maybe<Scalars['Int']['output']>;
  english?: Maybe<Scalars['String']['output']>;
  episodes: Scalars['Int']['output'];
  episodesAired: Scalars['Int']['output'];
  externalLinks?: Maybe<Array<ExternalLink>>;
  fandubbers: Array<Scalars['String']['output']>;
  fansubbers: Array<Scalars['String']['output']>;
  /** Franchise name */
  franchise?: Maybe<Scalars['String']['output']>;
  genres?: Maybe<Array<Genre>>;
  id: Scalars['ID']['output'];
  isCensored?: Maybe<Scalars['Boolean']['output']>;
  japanese?: Maybe<Scalars['String']['output']>;
  kind?: Maybe<AnimeKindEnum>;
  licenseNameRu?: Maybe<Scalars['String']['output']>;
  licensors?: Maybe<Array<Scalars['String']['output']>>;
  malId?: Maybe<Scalars['ID']['output']>;
  /** MyAnimeList score (formerly returned as score). */
  malScore?: Maybe<Scalars['Float']['output']>;
  name: Scalars['String']['output'];
  nextEpisodeAt?: Maybe<Scalars['ISO8601DateTime']['output']>;
  opengraphImageUrl?: Maybe<Scalars['String']['output']>;
  origin?: Maybe<AnimeOriginEnum>;
  personRoles?: Maybe<Array<PersonRole>>;
  poster?: Maybe<Poster>;
  rating?: Maybe<AnimeRatingEnum>;
  related?: Maybe<Array<Related>>;
  releasedOn?: Maybe<IncompleteDate>;
  russian?: Maybe<Scalars['String']['output']>;
  /** Shikimori community score, or null until enough ratings are available. */
  score?: Maybe<Scalars['Float']['output']>;
  scoresStats?: Maybe<Array<ScoreStat>>;
  screenshots: Array<Screenshot>;
  season?: Maybe<Scalars['String']['output']>;
  status?: Maybe<AnimeStatusEnum>;
  statusesStats?: Maybe<Array<StatusStat>>;
  studios: Array<Studio>;
  synonyms: Array<Scalars['String']['output']>;
  topic?: Maybe<Topic>;
  updatedAt: Scalars['ISO8601DateTime']['output'];
  url: Scalars['String']['output'];
  userRate?: Maybe<UserRate>;
  videos: Array<Video>;
};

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

export type Character = {
  createdAt: Scalars['ISO8601DateTime']['output'];
  description?: Maybe<Scalars['String']['output']>;
  descriptionHtml?: Maybe<Scalars['String']['output']>;
  descriptionSource?: Maybe<Scalars['String']['output']>;
  id: Scalars['ID']['output'];
  isAnime: Scalars['Boolean']['output'];
  isManga: Scalars['Boolean']['output'];
  isRanobe: Scalars['Boolean']['output'];
  japanese?: Maybe<Scalars['String']['output']>;
  malId?: Maybe<Scalars['ID']['output']>;
  name: Scalars['String']['output'];
  poster?: Maybe<Poster>;
  russian?: Maybe<Scalars['String']['output']>;
  synonyms: Array<Scalars['String']['output']>;
  topic?: Maybe<Topic>;
  updatedAt: Scalars['ISO8601DateTime']['output'];
  url: Scalars['String']['output'];
};

export type CharacterRole = {
  character: Character;
  id: Scalars['ID']['output'];
  rolesEn: Array<Scalars['String']['output']>;
  rolesRu: Array<Scalars['String']['output']>;
};

export type Contest = {
  description?: Maybe<Scalars['String']['output']>;
  descriptionHtml?: Maybe<Scalars['String']['output']>;
  descriptionSource?: Maybe<Scalars['String']['output']>;
  finishedOn?: Maybe<Scalars['ISO8601Date']['output']>;
  id: Scalars['ID']['output'];
  matchDuration?: Maybe<Scalars['Int']['output']>;
  matchesInterval?: Maybe<Scalars['Int']['output']>;
  matchesPerRound?: Maybe<Scalars['Int']['output']>;
  memberType: ContestMemberTypeEnum;
  name: Scalars['String']['output'];
  rounds: Array<ContestRound>;
  startedOn?: Maybe<Scalars['ISO8601Date']['output']>;
  state: ContestStateEnum;
  strategyType: ContestStrategyTypeEnum;
};

export type ContestMatch = {
  id: Scalars['ID']['output'];
  leftAnime?: Maybe<Anime>;
  leftCharacter?: Maybe<Character>;
  leftId?: Maybe<Scalars['Int']['output']>;
  leftVotes?: Maybe<Scalars['Int']['output']>;
  rightAnime?: Maybe<Anime>;
  rightCharacter?: Maybe<Character>;
  rightId?: Maybe<Scalars['Int']['output']>;
  rightVotes?: Maybe<Scalars['Int']['output']>;
  state: ContestMatchStateEnum;
  winnerId?: Maybe<Scalars['Int']['output']>;
};

export type ContestMatchStateEnum =
  /** created */
  | 'created'
  /** finished */
  | 'finished'
  /** freezed */
  | 'freezed'
  /** started */
  | 'started';

export type ContestMemberTypeEnum =
  /** Anime */
  | 'anime'
  /** Characters */
  | 'character';

export type ContestRound = {
  id: Scalars['ID']['output'];
  isAdditional: Scalars['Boolean']['output'];
  matches: Array<ContestMatch>;
  name: Scalars['String']['output'];
  number: Scalars['Int']['output'];
  state: ContestRoundStateEnum;
};

export type ContestRoundStateEnum =
  /** created */
  | 'created'
  /** finished */
  | 'finished'
  /** started */
  | 'started';

export type ContestStateEnum =
  /** created */
  | 'created'
  /** finished */
  | 'finished'
  /** proposing */
  | 'proposing'
  /** started */
  | 'started';

export type ContestStrategyTypeEnum =
  /** Double elimination */
  | 'double_elimination'
  /** Olympic system */
  | 'play_off'
  /** Swiss system */
  | 'swiss';

export type ExternalLink = {
  createdAt?: Maybe<Scalars['ISO8601DateTime']['output']>;
  id?: Maybe<Scalars['ID']['output']>;
  kind: ExternalLinkKindEnum;
  updatedAt?: Maybe<Scalars['ISO8601DateTime']['output']>;
  url: Scalars['String']['output'];
};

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

export type Genre = {
  entryType: GenreEntryTypeEnum;
  id: Scalars['ID']['output'];
  kind: GenreKindEnum;
  name: Scalars['String']['output'];
  russian: Scalars['String']['output'];
};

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

export type IncompleteDate = {
  date?: Maybe<Scalars['ISO8601Date']['output']>;
  day?: Maybe<Scalars['Int']['output']>;
  month?: Maybe<Scalars['Int']['output']>;
  year?: Maybe<Scalars['Int']['output']>;
};

export type Manga = {
  airedOn?: Maybe<IncompleteDate>;
  chapters: Scalars['Int']['output'];
  characterRoles?: Maybe<Array<CharacterRole>>;
  chronology?: Maybe<Array<Manga>>;
  createdAt: Scalars['ISO8601DateTime']['output'];
  description?: Maybe<Scalars['String']['output']>;
  descriptionHtml?: Maybe<Scalars['String']['output']>;
  descriptionSource?: Maybe<Scalars['String']['output']>;
  english?: Maybe<Scalars['String']['output']>;
  externalLinks?: Maybe<Array<ExternalLink>>;
  /** Franchise name */
  franchise?: Maybe<Scalars['String']['output']>;
  genres?: Maybe<Array<Genre>>;
  id: Scalars['ID']['output'];
  isCensored?: Maybe<Scalars['Boolean']['output']>;
  japanese?: Maybe<Scalars['String']['output']>;
  kind?: Maybe<MangaKindEnum>;
  licenseNameRu?: Maybe<Scalars['String']['output']>;
  licensors?: Maybe<Array<Scalars['String']['output']>>;
  malId?: Maybe<Scalars['ID']['output']>;
  /** MyAnimeList score (formerly returned as score). */
  malScore?: Maybe<Scalars['Float']['output']>;
  name: Scalars['String']['output'];
  opengraphImageUrl?: Maybe<Scalars['String']['output']>;
  personRoles?: Maybe<Array<PersonRole>>;
  poster?: Maybe<Poster>;
  publishers: Array<Publisher>;
  related?: Maybe<Array<Related>>;
  releasedOn?: Maybe<IncompleteDate>;
  russian?: Maybe<Scalars['String']['output']>;
  /** Shikimori community score, or null until enough ratings are available. */
  score?: Maybe<Scalars['Float']['output']>;
  scoresStats?: Maybe<Array<ScoreStat>>;
  status?: Maybe<MangaStatusEnum>;
  statusesStats?: Maybe<Array<StatusStat>>;
  synonyms: Array<Scalars['String']['output']>;
  topic?: Maybe<Topic>;
  updatedAt: Scalars['ISO8601DateTime']['output'];
  url: Scalars['String']['output'];
  userRate?: Maybe<UserRate>;
  volumes: Scalars['Int']['output'];
};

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

export type Mutation = {
  /** An example field added by the generator */
  testField: Scalars['String']['output'];
};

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

export type Person = {
  birthOn?: Maybe<IncompleteDate>;
  createdAt: Scalars['ISO8601DateTime']['output'];
  deceasedOn?: Maybe<IncompleteDate>;
  id: Scalars['ID']['output'];
  isMangaka: Scalars['Boolean']['output'];
  isProducer: Scalars['Boolean']['output'];
  isSeyu: Scalars['Boolean']['output'];
  japanese?: Maybe<Scalars['String']['output']>;
  malId?: Maybe<Scalars['ID']['output']>;
  name: Scalars['String']['output'];
  poster?: Maybe<Poster>;
  russian?: Maybe<Scalars['String']['output']>;
  synonyms: Array<Scalars['String']['output']>;
  topic?: Maybe<Topic>;
  updatedAt: Scalars['ISO8601DateTime']['output'];
  url: Scalars['String']['output'];
  website?: Maybe<Scalars['String']['output']>;
};

export type PersonRole = {
  id: Scalars['ID']['output'];
  person: Person;
  rolesEn: Array<Scalars['String']['output']>;
  rolesRu: Array<Scalars['String']['output']>;
};

export type Poster = {
  id: Scalars['ID']['output'];
  main2xUrl: Scalars['String']['output'];
  mainAlt2xUrl: Scalars['String']['output'];
  mainAltUrl: Scalars['String']['output'];
  mainUrl: Scalars['String']['output'];
  mini2xUrl: Scalars['String']['output'];
  miniAlt2xUrl: Scalars['String']['output'];
  miniAltUrl: Scalars['String']['output'];
  miniUrl: Scalars['String']['output'];
  originalUrl: Scalars['String']['output'];
  preview2xUrl: Scalars['String']['output'];
  previewAlt2xUrl: Scalars['String']['output'];
  previewAltUrl: Scalars['String']['output'];
  previewUrl: Scalars['String']['output'];
};

export type Publisher = {
  id: Scalars['ID']['output'];
  name: Scalars['String']['output'];
};

export type Query = {
  animes: Array<Anime>;
  characters: Array<Character>;
  contests: Array<Contest>;
  currentUser?: Maybe<User>;
  genres: Array<Genre>;
  mangas: Array<Manga>;
  people: Array<Person>;
  userRates: Array<UserRate>;
  users: Array<User>;
};


export type QueryAnimesArgs = {
  censored?: InputMaybe<Scalars['Boolean']['input']>;
  duration?: InputMaybe<Scalars['DurationString']['input']>;
  excludeIds?: InputMaybe<Scalars['String']['input']>;
  franchise?: InputMaybe<Scalars['String']['input']>;
  genre?: InputMaybe<Scalars['String']['input']>;
  ids?: InputMaybe<Scalars['String']['input']>;
  kind?: InputMaybe<Scalars['AnimeKindString']['input']>;
  limit?: InputMaybe<Scalars['PositiveInt']['input']>;
  malScore?: InputMaybe<Scalars['Int']['input']>;
  mylist?: InputMaybe<Scalars['MylistString']['input']>;
  order?: InputMaybe<OrderEnum>;
  origin?: InputMaybe<Scalars['OriginString']['input']>;
  page?: InputMaybe<Scalars['PositiveInt']['input']>;
  rating?: InputMaybe<Scalars['RatingString']['input']>;
  score?: InputMaybe<Scalars['Int']['input']>;
  search?: InputMaybe<Scalars['String']['input']>;
  season?: InputMaybe<Scalars['SeasonString']['input']>;
  status?: InputMaybe<Scalars['AnimeStatusString']['input']>;
  studio?: InputMaybe<Scalars['String']['input']>;
};


export type QueryCharactersArgs = {
  ids?: InputMaybe<Scalars['String']['input']>;
  limit?: InputMaybe<Scalars['PositiveInt']['input']>;
  page?: InputMaybe<Scalars['PositiveInt']['input']>;
  search?: InputMaybe<Scalars['String']['input']>;
};


export type QueryContestsArgs = {
  ids?: InputMaybe<Array<Scalars['ID']['input']>>;
  limit?: InputMaybe<Scalars['PositiveInt']['input']>;
  page?: InputMaybe<Scalars['PositiveInt']['input']>;
};


export type QueryGenresArgs = {
  entryType: GenreEntryTypeEnum;
};


export type QueryMangasArgs = {
  censored?: InputMaybe<Scalars['Boolean']['input']>;
  excludeIds?: InputMaybe<Scalars['String']['input']>;
  franchise?: InputMaybe<Scalars['String']['input']>;
  genre?: InputMaybe<Scalars['String']['input']>;
  ids?: InputMaybe<Scalars['String']['input']>;
  kind?: InputMaybe<Scalars['MangaKindString']['input']>;
  limit?: InputMaybe<Scalars['PositiveInt']['input']>;
  malScore?: InputMaybe<Scalars['Int']['input']>;
  mylist?: InputMaybe<Scalars['MylistString']['input']>;
  order?: InputMaybe<OrderEnum>;
  page?: InputMaybe<Scalars['PositiveInt']['input']>;
  publisher?: InputMaybe<Scalars['String']['input']>;
  score?: InputMaybe<Scalars['Int']['input']>;
  search?: InputMaybe<Scalars['String']['input']>;
  season?: InputMaybe<Scalars['SeasonString']['input']>;
  status?: InputMaybe<Scalars['MangaStatusString']['input']>;
};


export type QueryPeopleArgs = {
  ids?: InputMaybe<Array<Scalars['ID']['input']>>;
  isMangaka?: InputMaybe<Scalars['Boolean']['input']>;
  isProducer?: InputMaybe<Scalars['Boolean']['input']>;
  isSeyu?: InputMaybe<Scalars['Boolean']['input']>;
  limit?: InputMaybe<Scalars['PositiveInt']['input']>;
  page?: InputMaybe<Scalars['PositiveInt']['input']>;
  search?: InputMaybe<Scalars['String']['input']>;
};


export type QueryUserRatesArgs = {
  limit?: InputMaybe<Scalars['PositiveInt']['input']>;
  order?: InputMaybe<UserRateOrderInputType>;
  page?: InputMaybe<Scalars['PositiveInt']['input']>;
  status?: InputMaybe<UserRateStatusEnum>;
  targetType?: InputMaybe<UserRateTargetTypeEnum>;
  userId?: InputMaybe<Scalars['ID']['input']>;
};


export type QueryUsersArgs = {
  ids?: InputMaybe<Array<Scalars['ID']['input']>>;
  limit?: InputMaybe<Scalars['PositiveInt']['input']>;
  page?: InputMaybe<Scalars['PositiveInt']['input']>;
  search?: InputMaybe<Scalars['String']['input']>;
};

export type Related = {
  anime?: Maybe<Anime>;
  id: Scalars['ID']['output'];
  manga?: Maybe<Manga>;
  /** @deprecated use relation_kind/relation_text instead. This field will be deleted after 2025-01-01 */
  relationEn: Scalars['String']['output'];
  relationKind: RelationKindEnum;
  /** @deprecated use relation_kind/relation_text instead. This field will be deleted after 2025-01-01 */
  relationRu: Scalars['String']['output'];
  relationText: Scalars['String']['output'];
};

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

export type ScoreStat = {
  count: Scalars['Int']['output'];
  score: Scalars['Int']['output'];
};

export type Screenshot = {
  id: Scalars['ID']['output'];
  originalUrl: Scalars['String']['output'];
  x166Url: Scalars['String']['output'];
  x332Url: Scalars['String']['output'];
};

export type SortOrderEnum =
  /** Sort in ascending order */
  | 'asc'
  /** Sort in descending order */
  | 'desc';

export type StatusStat = {
  count: Scalars['Int']['output'];
  status: UserRateStatusEnum;
};

export type Studio = {
  id: Scalars['ID']['output'];
  imageUrl?: Maybe<Scalars['String']['output']>;
  name: Scalars['String']['output'];
};

export type Topic = {
  body: Scalars['String']['output'];
  commentsCount: Scalars['Int']['output'];
  createdAt: Scalars['ISO8601DateTime']['output'];
  htmlBody: Scalars['String']['output'];
  id?: Maybe<Scalars['ID']['output']>;
  tags: Array<Scalars['String']['output']>;
  title: Scalars['String']['output'];
  type: Scalars['String']['output'];
  updatedAt: Scalars['ISO8601DateTime']['output'];
  url: Scalars['String']['output'];
};

export type User = {
  avatarUrl: Scalars['String']['output'];
  id: Scalars['ID']['output'];
  lastOnlineAt: Scalars['ISO8601DateTime']['output'];
  nickname: Scalars['String']['output'];
  url: Scalars['String']['output'];
};

export type UserRate = {
  anime?: Maybe<Anime>;
  chapters: Scalars['Int']['output'];
  createdAt: Scalars['ISO8601DateTime']['output'];
  episodes: Scalars['Int']['output'];
  id: Scalars['ID']['output'];
  manga?: Maybe<Manga>;
  rewatches: Scalars['Int']['output'];
  score: Scalars['Int']['output'];
  status: UserRateStatusEnum;
  text?: Maybe<Scalars['String']['output']>;
  updatedAt: Scalars['ISO8601DateTime']['output'];
  volumes: Scalars['Int']['output'];
};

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

export type Video = {
  id: Scalars['ID']['output'];
  imageUrl: Scalars['String']['output'];
  kind: VideoKindEnum;
  name?: Maybe<Scalars['String']['output']>;
  playerUrl: Scalars['String']['output'];
  url: Scalars['String']['output'];
};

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
