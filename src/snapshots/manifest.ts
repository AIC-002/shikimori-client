// Манифест папки снапшотов: сборка, слияние прогонов и строгая проверка формы
// при разборе; валидный результат заморожен.

import {
  ANIME_SNAPSHOT_MANIFEST_FORMAT,
  ANIME_SNAPSHOT_MANIFEST_VERSION,
  canonicalJson,
  isNonNegativeSafeInteger,
  isPlainObject,
  isPositiveSafeInteger,
  isSnapshotTimestamp,
  snapshotFileName,
} from './format.ts';
import { isAnimeProjection } from './types.ts';
import type {
  AnimeProjection,
  AnimeSnapshotManifest,
  AnimeSnapshotManifestEntry,
} from './types.ts';

const SHA256_HEX = /^[0-9a-f]{64}$/;

/** Результат разбора манифеста: валидный манифест или причина отказа. */
export type ParseManifestResult =
  | { readonly ok: true; readonly manifest: AnimeSnapshotManifest }
  | { readonly ok: false; readonly reason: 'corrupt' | 'unsupported' };

/** Сборка манифеста: константы формата ставятся здесь, записи сортируются по id. */
export function createManifest(input: {
  readonly generatedAt: string;
  readonly generator: string;
  readonly projection: AnimeProjection;
  readonly entries: readonly AnimeSnapshotManifestEntry[];
}): AnimeSnapshotManifest {
  return {
    format: ANIME_SNAPSHOT_MANIFEST_FORMAT,
    formatVersion: ANIME_SNAPSHOT_MANIFEST_VERSION,
    generatedAt: input.generatedAt,
    generator: input.generator,
    projection: input.projection,
    count: input.entries.length,
    entries: [...input.entries].sort(byIdAsc),
  };
}

/**
 * Слияние записей двух прогонов: `updated` замещает записи с теми же id,
 * остальные из `previous` сохраняются; результат отсортирован по id.
 */
export function mergeManifestEntries(
  previous: readonly AnimeSnapshotManifestEntry[] | undefined,
  updated: readonly AnimeSnapshotManifestEntry[],
): AnimeSnapshotManifestEntry[] {
  const merged = new Map<number, AnimeSnapshotManifestEntry>();
  if (previous !== undefined) {
    for (const entry of previous) {
      merged.set(entry.id, entry);
    }
  }
  for (const entry of updated) {
    merged.set(entry.id, entry);
  }
  return [...merged.values()].sort(byIdAsc);
}

/** Манифест в канонический JSON с завершающим переводом строки. */
export function serializeManifest(manifest: AnimeSnapshotManifest): string {
  return `${canonicalJson(manifest)}\n`;
}

/**
 * Разбор манифеста: битый JSON или неверная форма — `corrupt`; наш формат с
 * неподдерживаемой версией или неизвестной проекцией — `unsupported`. Записи
 * должны идти строго по возрастанию id — дубли и нарушение порядка дают
 * `corrupt`. Валидный манифест возвращается с замороженными полями и записями.
 */
export function parseManifest(text: string): ParseManifestResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { ok: false, reason: 'corrupt' };
  }
  if (!isPlainObject(parsed) || parsed['format'] !== ANIME_SNAPSHOT_MANIFEST_FORMAT) {
    return { ok: false, reason: 'corrupt' };
  }
  if (parsed['formatVersion'] !== ANIME_SNAPSHOT_MANIFEST_VERSION) {
    return { ok: false, reason: 'unsupported' };
  }
  const generatedAt = parsed['generatedAt'];
  const generator = parsed['generator'];
  const projection = parsed['projection'];
  const rawEntries = parsed['entries'];
  if (!isSnapshotTimestamp(generatedAt) || typeof generator !== 'string') {
    return { ok: false, reason: 'corrupt' };
  }
  if (typeof projection !== 'string') {
    return { ok: false, reason: 'corrupt' };
  }
  // Манифест нашего формата с неизвестной проекцией записан другой версией клиента —
  // перезаписывать папку нельзя.
  if (!isAnimeProjection(projection)) {
    return { ok: false, reason: 'unsupported' };
  }
  if (!Array.isArray(rawEntries)) {
    return { ok: false, reason: 'corrupt' };
  }
  const entries: AnimeSnapshotManifestEntry[] = [];
  let previousId = 0;
  for (const raw of rawEntries) {
    const entry = parseManifestEntry(raw);
    if (entry === undefined || entry.id <= previousId) {
      return { ok: false, reason: 'corrupt' };
    }
    previousId = entry.id;
    entries.push(entry);
  }
  if (parsed['count'] !== entries.length) {
    return { ok: false, reason: 'corrupt' };
  }
  const manifest: AnimeSnapshotManifest = {
    format: ANIME_SNAPSHOT_MANIFEST_FORMAT,
    formatVersion: ANIME_SNAPSHOT_MANIFEST_VERSION,
    generatedAt,
    generator,
    projection,
    count: entries.length,
    entries: Object.freeze(entries),
  };
  return { ok: true, manifest: Object.freeze(manifest) };
}

function parseManifestEntry(raw: unknown): AnimeSnapshotManifestEntry | undefined {
  if (!isPlainObject(raw)) {
    return undefined;
  }
  const id = raw['id'];
  const file = raw['file'];
  const sha256 = raw['sha256'];
  const bytes = raw['bytes'];
  const fetchedAt = raw['fetchedAt'];
  if (!isPositiveSafeInteger(id) || typeof file !== 'string' || file !== snapshotFileName(id)) {
    return undefined;
  }
  if (typeof sha256 !== 'string' || !SHA256_HEX.test(sha256)) {
    return undefined;
  }
  if (!isNonNegativeSafeInteger(bytes) || !isSnapshotTimestamp(fetchedAt)) {
    return undefined;
  }
  return Object.freeze({ id, file, sha256, bytes, fetchedAt });
}

function byIdAsc(a: AnimeSnapshotManifestEntry, b: AnimeSnapshotManifestEntry): number {
  return a.id - b.id;
}
