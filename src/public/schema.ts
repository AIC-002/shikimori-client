/** Отображение скаляра схемы на TS-тип: один или отдельно input/output. */
export type ScalarMapping = string | { readonly input: string; readonly output: string };

/**
 * Скаляры снимка для конфига кодогенерации: 12 кастомных + встроенный `ID`.
 * `strictScalars` в конфиге превращает непокрытый скаляр в ошибку генерации,
 * поэтому дрейф снимка (новый скаляр) ломает `pnpm codegen`, а не типы.
 */
export const SHIKIMORI_SCALARS: Readonly<Record<string, ScalarMapping>> = {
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
};

// enum одноимённы в двух выводах генератора, поэтому типы для документов даёт
// ./operations, а не этот вход.
export type * from '../generated/schema-types.ts';
