// Оркестратор файла франшизы: страницы каталога по слагу собираются в один
// конверт; все решения о статусе файла принимаются здесь.

import { join, resolve } from 'node:path';

import { ShikimoriArgumentError, ShikimoriSnapshotError } from '../errors.ts';
import type { Requester } from '../helpers/requester.ts';
import type { Timers } from '../internal/timers.ts';
import { animesOrderedById } from '../public/operations.ts';
import type { AnimesOrderedByIdQueryVariables } from '../public/operations.ts';
import type { Priority } from '../types.ts';
import {
  ANIME_SNAPSHOT_FILE_MAX_BYTES,
  assertSnapshotSize,
  FRANCHISE_SNAPSHOT_FORMAT,
  FRANCHISE_SNAPSHOT_FORMAT_VERSION,
  franchiseSnapshotFileName,
  parseFranchiseSnapshot,
  sameFranchiseSnapshot,
  serializeFranchiseSnapshot,
  sha256Hex,
} from './format.ts';
import { validateFranchiseSlug } from './ids.ts';
import type { SnapshotFs } from './fs.ts';
import type {
  FranchiseSnapshotEnvelope,
  FranchiseSnapshotMissing,
  FranchiseSnapshotOptions,
  FranchiseSnapshotResult,
  FranchiseSnapshotStored,
} from './types.ts';

/** Зависимости снапшота франшизы: всё внешнее вводится вызывающим. */
export interface RunFranchiseSnapshotDeps {
  readonly requester: Requester;
  readonly fs: SnapshotFs;
  readonly timers: Timers;
  readonly slug: string;
  readonly options: FranchiseSnapshotOptions;
}

// Сервер не отдаёт общий размер франшизы: единственная защита от вечной
// пагинации — потолок числа непустых страниц.
const PAGE_LIMIT = 100;
const PAGE_LIMIT_MESSAGE = 'Franchise response exceeded 100 pages';
const PRIORITIES: ReadonlySet<Priority> = new Set<Priority>(['user', 'interactive', 'background']);

function validateFranchiseArguments(slug: string, options: FranchiseSnapshotOptions): void {
  validateFranchiseSlug(slug);
  if (typeof options !== 'object' || options === null) {
    throw new ShikimoriArgumentError({}, 'Snapshot options must be an object');
  }
  if (typeof options.dir !== 'string' || options.dir === '' || options.dir.includes('\0')) {
    throw new ShikimoriArgumentError(
      {},
      'Snapshot dir must be a non-empty string without null bytes',
    );
  }
  if (options.censored !== undefined && typeof options.censored !== 'boolean') {
    throw new ShikimoriArgumentError({}, 'Snapshot censored must be a boolean');
  }
  if (options.priority !== undefined && !PRIORITIES.has(options.priority)) {
    throw new ShikimoriArgumentError(
      {},
      'Snapshot priority must be user, interactive or background',
    );
  }
  if (options.signal !== undefined && !(options.signal instanceof AbortSignal)) {
    throw new ShikimoriArgumentError({}, 'Snapshot signal must be an AbortSignal');
  }
}

/** Классификация файла франшизы в целевом пути: решение о перезаписи. */
type FranchiseFileClass =
  | { readonly status: 'absent' }
  | {
      readonly status: 'valid';
      readonly envelope: FranchiseSnapshotEnvelope;
      readonly bytes: Buffer;
    }
  | { readonly status: 'unsupported' }
  | { readonly status: 'corrupt' }
  | { readonly status: 'tooDeep'; readonly cause: ShikimoriSnapshotError };

async function classifyFranchiseFile(
  fs: SnapshotFs,
  file: string,
  slug: string,
): Promise<FranchiseFileClass> {
  const bytes = await fs.readFile(file);
  if (bytes === undefined) {
    return { status: 'absent' };
  }
  const parsed = parseFranchiseSnapshot(bytes.toString('utf8'));
  if (!parsed.ok) {
    return { status: parsed.reason === 'unsupported' ? 'unsupported' : 'corrupt' };
  }
  if (parsed.envelope.franchise !== slug) {
    // Перезаписывать можно только файл нашего формата той же версии и слага
    return { status: 'corrupt' };
  }
  try {
    // Та же канонизация, что и в сравнении конвертов, заодно проверяет глубину
    sameFranchiseSnapshot(parsed.envelope, parsed.envelope);
  } catch (error) {
    if (error instanceof ShikimoriSnapshotError) {
      return { status: 'tooDeep', cause: error };
    }
    throw error;
  }
  return { status: 'valid', envelope: parsed.envelope, bytes };
}

function assertFranchiseFileUsable(classification: FranchiseFileClass, file: string): void {
  switch (classification.status) {
    case 'absent':
    case 'valid':
      return;
    case 'unsupported':
      throw new ShikimoriSnapshotError({ kind: 'manifest_unsupported', path: file });
    case 'corrupt':
      throw new ShikimoriSnapshotError({ kind: 'manifest_corrupt', path: file });
    case 'tooDeep':
      throw new ShikimoriSnapshotError({
        kind: 'format_limit',
        operation: 'read',
        path: file,
        cause: classification.cause,
      });
  }
}

/**
 * Снапшот франшизы: страницы каталога по фильтру `franchise` (по 50 до короткой)
 * собираются в один файл `franchise-<slug>.shiki`. До полной сборки ничего не
 * пишется: отмена и закрытие клиента между страницами не оставляют ни файла,
 * ни временного имени. Существующий файл нашего формата другой версии — отказ,
 * чужой или битый — отказ, пустой ответ сервера — `missing` без записи.
 * Файл в целевом пути проверяется повторно непосредственно перед записью:
 * появившийся за время пагинации подчиняется тем же правилам, а равный конверт
 * даёт `unchanged` по фактическим байтам файла без перезаписи.
 */
export async function runFranchiseSnapshot(
  deps: RunFranchiseSnapshotDeps,
): Promise<FranchiseSnapshotResult> {
  const { requester, fs, timers } = deps;
  const options = deps.options;
  validateFranchiseArguments(deps.slug, options);
  const signal = options.signal;
  signal?.throwIfAborted();

  const dir = resolve(options.dir);
  await fs.mkdir(dir);
  const file = join(dir, franchiseSnapshotFileName(deps.slug));

  const existing = await classifyFranchiseFile(fs, file, deps.slug);
  assertFranchiseFileUsable(existing, file);

  const fetchedAt = new Date(timers.now()).toISOString();
  const animes: unknown[] = [];
  try {
    const variables: Omit<AnimesOrderedByIdQueryVariables, 'page' | 'limit' | 'order'> = {
      franchise: deps.slug,
      ...(options.censored !== undefined ? { censored: options.censored } : {}),
    };
    let pages = 0;
    let estimatedBytes = 0;
    for await (const page of animesOrderedById(requester, variables, {
      priority: options.priority ?? 'background',
      signal,
    })) {
      pages += 1;
      if (pages > PAGE_LIMIT) {
        throw new ShikimoriArgumentError({}, PAGE_LIMIT_MESSAGE);
      }
      animes.push(...page);
      // Читающая сторона не откроет файл выше потолка размера: конверт, которому
      // уже не влезть в предел, не собирается дальше
      estimatedBytes += Buffer.byteLength(JSON.stringify(page), 'utf8');
      if (estimatedBytes > ANIME_SNAPSHOT_FILE_MAX_BYTES) {
        throw new ShikimoriSnapshotError({ kind: 'format_limit', operation: 'write', path: file });
      }
    }
    signal?.throwIfAborted();
  } catch (error) {
    if (signal?.aborted === true) {
      throw signal.reason;
    }
    throw error;
  }

  if (animes.length === 0) {
    const missing: FranchiseSnapshotMissing = {
      dir,
      franchise: deps.slug,
      file,
      status: 'missing',
      fetchedAt,
      count: 0,
    };
    return missing;
  }

  const envelope: FranchiseSnapshotEnvelope = {
    format: FRANCHISE_SNAPSHOT_FORMAT,
    formatVersion: FRANCHISE_SNAPSHOT_FORMAT_VERSION,
    franchise: deps.slug,
    censored: options.censored ?? null,
    fetchedAt,
    data: { animes },
  };

  // Файл мог появиться или измениться за время пагинации: решение принимается
  // по состоянию на момент записи
  const current = await classifyFranchiseFile(fs, file, deps.slug);
  signal?.throwIfAborted();
  assertFranchiseFileUsable(current, file);
  if (current.status === 'valid' && sameFranchiseSnapshot(current.envelope, envelope)) {
    const unchanged: FranchiseSnapshotStored = {
      dir,
      franchise: deps.slug,
      file,
      status: 'unchanged',
      fetchedAt: current.envelope.fetchedAt,
      count: current.envelope.data.animes.length,
      bytes: current.bytes.length,
      sha256: sha256Hex(current.bytes),
    };
    return unchanged;
  }

  const text = serializeFranchiseSnapshot(envelope);
  signal?.throwIfAborted();
  assertSnapshotSize(text, file);
  try {
    await fs.writeAtomic(file, Buffer.from(text, 'utf8'), signal);
  } catch (error) {
    if (signal?.aborted === true) {
      throw signal.reason;
    }
    throw error;
  }
  const written: FranchiseSnapshotStored = {
    dir,
    franchise: deps.slug,
    file,
    status: 'written',
    fetchedAt: envelope.fetchedAt,
    count: animes.length,
    bytes: Buffer.byteLength(text),
    sha256: sha256Hex(text),
  };
  return written;
}
