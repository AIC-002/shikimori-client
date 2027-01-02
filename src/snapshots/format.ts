// Каноническая форма файла снапшота: JSON с отсортированными ключами и
// завершающим переводом строки; проверка формы при разборе — без бросков.

import { createHash } from 'node:crypto';

import { ShikimoriSnapshotError } from '../errors.ts';
import type { AnimeSnapshotEnvelope } from './types.ts';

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
/** Потолок размера читаемого файла снапшота или манифеста. */
export const ANIME_SNAPSHOT_FILE_MAX_BYTES: number = 64 * 1024 * 1024;
/** Значение поля format манифеста папки снапшотов. */
export const ANIME_SNAPSHOT_MANIFEST_FORMAT = 'shikimori-anime-snapshot-manifest' as const;
/** Версия формата манифеста папки снапшотов. */
export const ANIME_SNAPSHOT_MANIFEST_VERSION = 1 as const;
/** Имя файла манифеста внутри папки снапшотов. */
export const ANIME_SNAPSHOT_MANIFEST_NAME = 'manifest.json' as const;
/** Расширение файла архива папки снапшотов. */
export const ANIME_SNAPSHOT_ARCHIVE_EXTENSION = '.tar.gz' as const;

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
 * `corrupt`; наш формат с другой версией — `unsupported`; функция не бросает.
 * Валидный конверт возвращается замороженным, но `data` — большой объект
 * ответа: глубокая заморозка избыточна для сравнения и не выполняется.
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
  if (projection !== 'card' && projection !== 'details') {
    return { ok: false, reason: 'corrupt' };
  }
  if (typeof fetchedAt !== 'string' || !isPlainObject(data)) {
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

/** Hex-дайджест SHA-256 строки (UTF-8) или байтов. */
export function sha256Hex(data: Uint8Array | string): string {
  return createHash('sha256').update(data).digest('hex');
}
