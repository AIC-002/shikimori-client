// Строки-фильтры «значения через запятую» и типизированные обёртки.
// Литеральные значения скопированы из описаний скаляров снимка
// schema/shikimori.schema.graphql.

import { ShikimoriArgumentError } from '../errors.ts';

const ID_PATTERN = /^\d+$/;

/** Соединяет значения фильтра через запятую без пробелов; `!` сохраняется. */
export function listFilter(values: readonly string[]): string {
  return values.join(',');
}

/**
 * Строка id для переменной ids: числа приводятся к строке, как в byIds.
 * Нецифровой id — синхронный ShikimoriArgumentError.
 */
export function idsString(ids: readonly (string | number)[]): string {
  const parts: string[] = [];
  for (const id of ids) {
    const text = String(id);
    if (!ID_PATTERN.test(text)) {
      throw new ShikimoriArgumentError();
    }
    parts.push(text);
  }
  return parts.join(',');
}

/** Значения AnimeKindString — из описания скаляра в снимке SDL. */
export const ANIME_KINDS = [
  'movie',
  'music',
  'ona',
  'ova/ona',
  'ova',
  'special',
  'tv',
  'tv_13',
  'tv_24',
  'tv_48',
  'tv_special',
  'pv',
  'cm',
] as const;

/** Значения AnimeStatusString — из описания скаляра в снимке SDL. */
export const ANIME_STATUSES = ['anons', 'ongoing', 'released'] as const;

/** Значения DurationString — из описания скаляра в снимке SDL. */
export const DURATIONS = ['S', 'D', 'F'] as const;

/** Значения MangaKindString — из описания скаляра в снимке SDL. */
export const MANGA_KINDS = [
  'doujin',
  'manga',
  'manhua',
  'manhwa',
  'light_novel',
  'novel',
  'one_shot',
] as const;

/** Значения MangaStatusString — из описания скаляра в снимке SDL. */
export const MANGA_STATUSES = ['anons', 'ongoing', 'released', 'paused', 'discontinued'] as const;

/** Значения MylistString — из описания скаляра в снимке SDL. */
export const MYLIST_VALUES = [
  'planned',
  'watching',
  'rewatching',
  'completed',
  'on_hold',
  'dropped',
] as const;

/** Значения OriginString — из описания скаляра в снимке SDL. */
export const ORIGINS = [
  'card_game',
  'novel',
  'radio',
  'game',
  'unknown',
  'book',
  'light_novel',
  'web_novel',
  'original',
  'picture_book',
  'music',
  'manga',
  'visual_novel',
  'other',
  'web_manga',
  'four_koma_manga',
  'mixed_media',
] as const;

/** Значения RatingString — из описания скаляра в снимке SDL. */
export const RATINGS = ['none', 'g', 'pg', 'pg_13', 'r', 'r_plus', 'rx'] as const;

/**
 * Имена сезонов для SeasonString; год, диапазон и десятилетие — шаблоном
 * Season (описание скаляра приводит только примеры-шаблоны).
 */
export const SEASON_NAMES = ['winter', 'spring', 'summer', 'fall'] as const;

/** Значение фильтра вида аниме (AnimeKindString). */
export type AnimeKind = (typeof ANIME_KINDS)[number];
/** Значение фильтра статуса аниме (AnimeStatusString). */
export type AnimeStatus = (typeof ANIME_STATUSES)[number];
/** Значение фильтра длительности (DurationString). */
export type Duration = (typeof DURATIONS)[number];
/** Значение фильтра вида манги (MangaKindString). */
export type MangaKind = (typeof MANGA_KINDS)[number];
/** Значение фильтра статуса манги (MangaStatusString). */
export type MangaStatus = (typeof MANGA_STATUSES)[number];
/** Значение фильтра статуса списка пользователя (MylistString). */
export type Mylist = (typeof MYLIST_VALUES)[number];
/** Значение фильтра первоисточника (OriginString). */
export type Origin = (typeof ORIGINS)[number];
/** Значение фильтра возрастного рейтинга (RatingString). */
export type Rating = (typeof RATINGS)[number];
/** Имя сезона (SeasonString). */
export type SeasonName = (typeof SEASON_NAMES)[number];

type Digit = '0' | '1' | '2' | '3' | '4' | '5' | '6' | '7' | '8' | '9';
// Каталог Шикимори охватывает годы 19xx–20xx; полный четырёхцифровый диапазон
// разложился бы в 10⁸ строк union (TS2590)
type Year = `${'19' | '20'}${Digit}${Digit}`;

/**
 * Значение фильтра сезона (SeasonString): имя сезона (возможно, с годом), год,
 * диапазон двух лет или десятилетие — три цифры и `x`; формы из примеров
 * описания скаляра, без произвольных чисел.
 */
export type Season =
  SeasonName | `${SeasonName}_${Year}` | Year | `${Year}_${Year}` | `${Digit}${Digit}${Digit}x`;

// Описания скаляров допускают негацию: `!` перед значением — кроме сезонного.
/** Значение фильтра вида аниме, в том числе с негацией `!`. */
export type AnimeKindFilter = AnimeKind | `!${AnimeKind}`;
/** Значение фильтра статуса аниме, в том числе с негацией `!`. */
export type AnimeStatusFilter = AnimeStatus | `!${AnimeStatus}`;
/** Значение фильтра длительности, в том числе с негацией `!`. */
export type DurationFilter = Duration | `!${Duration}`;
/** Значение фильтра вида манги, в том числе с негацией `!`. */
export type MangaKindFilter = MangaKind | `!${MangaKind}`;
/** Значение фильтра статуса манги, в том числе с негацией `!`. */
export type MangaStatusFilter = MangaStatus | `!${MangaStatus}`;
/** Значение фильтра списка пользователя, в том числе с негацией `!`. */
export type MylistFilter = Mylist | `!${Mylist}`;
/** Значение фильтра первоисточника, в том числе с негацией `!`. */
export type OriginFilter = Origin | `!${Origin}`;
/** Значение фильтра возрастного рейтинга, в том числе с негацией `!`. */
export type RatingFilter = Rating | `!${Rating}`;

/** Фильтр kind (AnimeKindString) из отдельных значений. */
export function animeKindList(values: readonly AnimeKindFilter[]): string {
  return listFilter(values);
}

/** Фильтр status аниме (AnimeStatusString) из отдельных значений. */
export function animeStatusList(values: readonly AnimeStatusFilter[]): string {
  return listFilter(values);
}

/** Фильтр duration (DurationString) из отдельных значений. */
export function durationList(values: readonly DurationFilter[]): string {
  return listFilter(values);
}

/** Фильтр kind манги (MangaKindString) из отдельных значений. */
export function mangaKindList(values: readonly MangaKindFilter[]): string {
  return listFilter(values);
}

/** Фильтр status манги (MangaStatusString) из отдельных значений. */
export function mangaStatusList(values: readonly MangaStatusFilter[]): string {
  return listFilter(values);
}

/** Фильтр mylist (MylistString) из отдельных значений. */
export function mylistList(values: readonly MylistFilter[]): string {
  return listFilter(values);
}

/** Фильтр origin (OriginString) из отдельных значений. */
export function originList(values: readonly OriginFilter[]): string {
  return listFilter(values);
}

/** Фильтр rating (RatingString) из отдельных значений. */
export function ratingList(values: readonly RatingFilter[]): string {
  return listFilter(values);
}

/** Фильтр season (SeasonString) из отдельных значений. */
export function seasonList(values: readonly Season[]): string {
  return listFilter(values);
}
