// Каноническая форма файла снапшота: JSON с отсортированными ключами и
// завершающим переводом строки; проверка формы при разборе — без бросков.

import { createHash } from 'node:crypto';

import { ShikimoriSnapshotError } from '../errors.ts';
import { isFranchiseSlug } from './ids.ts';
import { isAnimeProjection } from './types.ts';
import type { AnimeSnapshotEnvelope, FranchiseSnapshotEnvelope } from './types.ts';

/** Значение поля format конверта снапшота. */
export const ANIME_SNAPSHOT_FORMAT = 'shikimori-anime-snapshot' as const;
/** Версия формата конверта снапшота. */
export const ANIME_SNAPSHOT_FORMAT_VERSION = 1 as const;
/** Расширение файла снапшота. */
export const ANIME_SNAPSHOT_EXTENSION = '.shiki' as const;
/**
 * Потолок вложенности объектов и массивов в каноническом JSON: данные ответа
 * неглубокие, всё заметно глубже — чужой или враждебный вход.
 */
export const ANIME_SNAPSHOT_MAX_DEPTH = 64 as const;
/** Потолок размера файла снапшота, манифеста и файла франшизы — при чтении и при записи. */
export const ANIME_SNAPSHOT_FILE_MAX_BYTES: number = 64 * 1024 * 1024;
/** Значение поля format манифеста папки снапшотов. */
export const ANIME_SNAPSHOT_MANIFEST_FORMAT = 'shikimori-anime-snapshot-manifest' as const;
/** Версия формата манифеста папки снапшотов. */
export const ANIME_SNAPSHOT_MANIFEST_VERSION = 1 as const;
/** Имя файла манифеста внутри папки снапшотов. */
export const ANIME_SNAPSHOT_MANIFEST_NAME = 'manifest.json' as const;
/** Расширение файла архива папки снапшотов. */
export const ANIME_SNAPSHOT_ARCHIVE_EXTENSION = '.tar.gz' as const;
/** Значение поля format конверта файла франшизы. */
export const FRANCHISE_SNAPSHOT_FORMAT = 'shikimori-franchise-snapshot' as const;
/** Версия формата конверта файла франшизы. */
export const FRANCHISE_SNAPSHOT_FORMAT_VERSION = 1 as const;
/** Префикс имени файла франшизы: `franchise-<slug>.shiki`. */
export const FRANCHISE_SNAPSHOT_FILE_PREFIX = 'franchise-' as const;

/** Обычный объект JSON: не массив, не null, прототип — Object.prototype. */
export function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/** Положительное безопасное целое. */
export function isPositiveSafeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

/** Неотрицательное безопасное целое. */
export function isNonNegativeSafeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

/**
 * Метка времени файлов снапшотов: ровно форма Date.prototype.toISOString()
 * (ISO 8601 UTC с миллисекундами); всё прочее с диска — повреждение.
 */
const SNAPSHOT_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

/** Проверка метки времени конверта или манифеста; не бросает. */
export function isSnapshotTimestamp(value: unknown): value is string {
  return typeof value === 'string' && SNAPSHOT_TIMESTAMP.test(value);
}

/**
 * Канонический JSON: ключи объектов — в порядке кодовых единиц UTF-16
 * (стандартный sort), массивы сохраняют порядок, отступ — 2 пробела.
 * Пересборка через Object.fromEntries: ключ `__proto__` из данных остаётся
 * собственным свойством и не меняет прототип результата.
 */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(sortKeys(value, 1), null, 2);
}

function sortKeys(value: unknown, depth: number): unknown {
  if (Array.isArray(value)) {
    checkDepth(depth);
    return value.map((item) => sortKeys(item, depth + 1));
  }
  if (isPlainObject(value)) {
    checkDepth(depth);
    const entries: [string, unknown][] = [];
    for (const key of Object.keys(value).sort()) {
      entries.push([key, sortKeys(value[key], depth + 1)]);
    }
    return Object.fromEntries(entries);
  }
  return value;
}

function checkDepth(depth: number): void {
  if (depth > ANIME_SNAPSHOT_MAX_DEPTH) {
    throw new ShikimoriSnapshotError({ kind: 'format_limit' });
  }
}

/** Конверт в канонический JSON с завершающим переводом строки. */
export function serializeSnapshot(envelope: AnimeSnapshotEnvelope): string {
  return `${canonicalJson(envelope)}\n`;
}

/** Результат разбора снапшота: валидный конверт или причина отказа. */
export type ParseSnapshotResult =
  | { readonly ok: true; readonly envelope: AnimeSnapshotEnvelope }
  | { readonly ok: false; readonly reason: 'corrupt' | 'unsupported' };

/**
 * Разбор файла снапшота: чужой формат, битый JSON или неверная форма —
 * `corrupt`; наш формат с другой версией или неизвестной проекцией —
 * `unsupported`; функция не бросает. Валидный конверт возвращается замороженным,
 * но `data` — большой объект ответа: глубокая заморозка избыточна для сравнения
 * и не выполняется.
 */
export function parseSnapshot(text: string): ParseSnapshotResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { ok: false, reason: 'corrupt' };
  }
  if (!isPlainObject(parsed) || parsed['format'] !== ANIME_SNAPSHOT_FORMAT) {
    return { ok: false, reason: 'corrupt' };
  }
  const formatVersion = parsed['formatVersion'];
  if (formatVersion !== ANIME_SNAPSHOT_FORMAT_VERSION) {
    return { ok: false, reason: 'unsupported' };
  }
  const id = parsed['id'];
  const projection = parsed['projection'];
  const fetchedAt = parsed['fetchedAt'];
  const data = parsed['data'];
  if (!isPositiveSafeInteger(id)) {
    return { ok: false, reason: 'corrupt' };
  }
  if (typeof projection !== 'string') {
    return { ok: false, reason: 'corrupt' };
  }
  // Файл нашего формата с неизвестной проекцией записан другой версией клиента —
  // перезаписывать его нельзя.
  if (!isAnimeProjection(projection)) {
    return { ok: false, reason: 'unsupported' };
  }
  if (!isSnapshotTimestamp(fetchedAt) || !isPlainObject(data)) {
    return { ok: false, reason: 'corrupt' };
  }
  const envelope: AnimeSnapshotEnvelope = {
    format: ANIME_SNAPSHOT_FORMAT,
    formatVersion: ANIME_SNAPSHOT_FORMAT_VERSION,
    id,
    projection,
    fetchedAt,
    data,
  };
  return { ok: true, envelope: Object.freeze(envelope) };
}

/**
 * Равенство конвертов без учёта `fetchedAt`: formatVersion, id, projection и
 * каноническая форма `data` — основание не переписывать актуальный файл.
 */
export function sameSnapshot(a: AnimeSnapshotEnvelope, b: AnimeSnapshotEnvelope): boolean {
  return (
    a.formatVersion === b.formatVersion &&
    a.id === b.id &&
    a.projection === b.projection &&
    canonicalJson(a.data) === canonicalJson(b.data)
  );
}

/** Имя файла снапшота по числовому id. */
export function snapshotFileName(id: number): string {
  return `${String(id)}${ANIME_SNAPSHOT_EXTENSION}`;
}

/**
 * id из имени файла: положительное целое без ведущих нулей в пределах
 * безопасного целого и с расширением .shiki; иначе undefined.
 */
export function parseSnapshotFileName(name: string): number | undefined {
  if (!name.endsWith(ANIME_SNAPSHOT_EXTENSION)) {
    return undefined;
  }
  const stem = name.slice(0, -ANIME_SNAPSHOT_EXTENSION.length);
  if (!/^[1-9][0-9]*$/.test(stem)) {
    return undefined;
  }
  const id = Number(stem);
  return Number.isSafeInteger(id) ? id : undefined;
}

/** Конверт файла франшизы в канонический JSON с завершающим переводом строки. */
export function serializeFranchiseSnapshot(envelope: FranchiseSnapshotEnvelope): string {
  return `${canonicalJson(envelope)}\n`;
}

/** Результат разбора файла франшизы: валидный конверт или причина отказа. */
export type ParseFranchiseSnapshotResult =
  | { readonly ok: true; readonly envelope: FranchiseSnapshotEnvelope }
  | { readonly ok: false; readonly reason: 'corrupt' | 'unsupported' };

/**
 * Разбор файла франшизы: чужой формат, битый JSON или неверная форма —
 * `corrupt`; наш формат с другой версией — `unsupported`; функция не бросает.
 * Валидный конверт возвращается замороженным (неглубоко), `data.animes` —
 * большой массив ответа и не замораживается.
 */
export function parseFranchiseSnapshot(text: string): ParseFranchiseSnapshotResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { ok: false, reason: 'corrupt' };
  }
  if (!isPlainObject(parsed) || parsed['format'] !== FRANCHISE_SNAPSHOT_FORMAT) {
    return { ok: false, reason: 'corrupt' };
  }
  const formatVersion = parsed['formatVersion'];
  if (formatVersion !== FRANCHISE_SNAPSHOT_FORMAT_VERSION) {
    return { ok: false, reason: 'unsupported' };
  }
  const franchise = parsed['franchise'];
  const censored = parsed['censored'];
  const fetchedAt = parsed['fetchedAt'];
  const data = parsed['data'];
  if (!isFranchiseSlug(franchise)) {
    return { ok: false, reason: 'corrupt' };
  }
  if (censored !== null && typeof censored !== 'boolean') {
    return { ok: false, reason: 'corrupt' };
  }
  if (!isSnapshotTimestamp(fetchedAt) || !isPlainObject(data) || !Array.isArray(data['animes'])) {
    return { ok: false, reason: 'corrupt' };
  }
  const envelope: FranchiseSnapshotEnvelope = {
    format: FRANCHISE_SNAPSHOT_FORMAT,
    formatVersion: FRANCHISE_SNAPSHOT_FORMAT_VERSION,
    franchise,
    censored,
    fetchedAt,
    data: { animes: data['animes'] },
  };
  return { ok: true, envelope: Object.freeze(envelope) };
}

/**
 * Равенство конвертов франшизы без учёта `fetchedAt`: слаг, `censored` и
 * каноническая форма `data.animes` (порядок участников важен) — основание не
 * переписывать актуальный файл.
 */
export function sameFranchiseSnapshot(
  a: FranchiseSnapshotEnvelope,
  b: FranchiseSnapshotEnvelope,
): boolean {
  return canonicalJson(withoutFetchedAt(a)) === canonicalJson(withoutFetchedAt(b));
}

function withoutFetchedAt(envelope: FranchiseSnapshotEnvelope): Record<string, unknown> {
  const { format, formatVersion, franchise, censored, data } = envelope;
  return { format, formatVersion, franchise, censored, data };
}

/** Имя файла франшизы по слагу. */
export function franchiseSnapshotFileName(slug: string): string {
  return `${FRANCHISE_SNAPSHOT_FILE_PREFIX}${slug}${ANIME_SNAPSHOT_EXTENSION}`;
}

/**
 * Слаг из имени файла франшизы: префикс `franchise-`, валидный слаг и
 * расширение .shiki; иначе undefined.
 */
export function parseFranchiseSnapshotFileName(name: string): string | undefined {
  if (!name.endsWith(ANIME_SNAPSHOT_EXTENSION)) {
    return undefined;
  }
  const stem = name.slice(0, -ANIME_SNAPSHOT_EXTENSION.length);
  if (!stem.startsWith(FRANCHISE_SNAPSHOT_FILE_PREFIX)) {
    return undefined;
  }
  const slug = stem.slice(FRANCHISE_SNAPSHOT_FILE_PREFIX.length);
  return isFranchiseSlug(slug) ? slug : undefined;
}

/** Hex-дайджест SHA-256 строки (UTF-8) или байтов. */
export function sha256Hex(data: Uint8Array | string): string {
  return createHash('sha256').update(data).digest('hex');
}

/**
 * Проверка потолка размера перед записью: читающая сторона не откроет файл
 * выше потолка, поэтому такой текст не записывается — format_limit по операции
 * write с путём цели; ниже потолка не делает ничего.
 */
export function assertSnapshotSize(text: string, file: string): void {
  if (Buffer.byteLength(text, 'utf8') > ANIME_SNAPSHOT_FILE_MAX_BYTES) {
    throw new ShikimoriSnapshotError({ kind: 'format_limit', operation: 'write', path: file });
  }
}
