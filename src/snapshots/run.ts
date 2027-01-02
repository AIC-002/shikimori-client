// Оркестратор прогона снапшотов: источник id, чанки запросов, файлы на диске
// и манифест папки. Все решения о статусе тайтла принимаются здесь.

import { basename, join, resolve } from 'node:path';

import {
  ShikimoriArgumentError,
  ShikimoriClientClosedError,
  ShikimoriGraphQLError,
  ShikimoriSnapshotError,
} from '../errors.ts';
import type { Requester } from '../helpers/requester.ts';
import { redactFields } from '../internal/redact.ts';
import type { Timers } from '../internal/timers.ts';
import type { ShikimoriLogFields, ShikimoriLogger } from '../observability.ts';
import { animeByIds, animeCharacters, animeDetails } from '../public/operations.ts';
import type {
  AnimeCard,
  AnimeCharacters,
  AnimeDetails,
  BatchSettings,
} from '../public/operations.ts';
import type { ByIdsResult, Priority } from '../types.ts';
import { version } from '../version.ts';
import { defaultArchivePath, packSnapshotDir } from './archive/pack.ts';
import type { SnapshotFs } from './fs.ts';
import {
  ANIME_SNAPSHOT_FORMAT,
  ANIME_SNAPSHOT_FORMAT_VERSION,
  ANIME_SNAPSHOT_MANIFEST_NAME,
  assertSnapshotSize,
  parseSnapshot,
  parseSnapshotFileName,
  sameSnapshot,
  serializeSnapshot,
  sha256Hex,
  snapshotFileName,
} from './format.ts';
import { collectIds } from './ids.ts';
import {
  createManifest,
  mergeManifestEntries,
  parseManifest,
  serializeManifest,
} from './manifest.ts';
import { isAnimeProjection } from './types.ts';
import type {
  AnimeArchiveResult,
  AnimeIdSource,
  AnimeProjection,
  AnimeSnapshotCounts,
  AnimeSnapshotEntry,
  AnimeSnapshotEnvelope,
  AnimeSnapshotManifestEntry,
  AnimeSnapshotOptions,
  AnimeSnapshotResult,
} from './types.ts';

/** Зависимости прогона: всё внешнее вводится вызывающим. */
export interface RunAnimeSnapshotDeps {
  readonly requester: Requester;
  readonly fs: SnapshotFs;
  readonly timers: Timers;
  readonly logger: ShikimoriLogger;
  readonly ids: AnimeIdSource;
  readonly options: AnimeSnapshotOptions;
}

const CHUNK_SIZES: Record<AnimeProjection, number> = {
  card: 50,
  details: 10,
  characters: 10,
};
const STRIKE_LIMIT = 3;
const PRIORITIES: ReadonlySet<Priority> = new Set<Priority>(['user', 'interactive', 'background']);

type SnapshotItem = AnimeCard | AnimeDetails | AnimeCharacters;

interface FolderDeclaration {
  readonly folderProjection: AnimeProjection | undefined;
  readonly previousEntries: readonly AnimeSnapshotManifestEntry[] | undefined;
}

function validateRunArguments(ids: AnimeIdSource, options: AnimeSnapshotOptions): void {
  if (ids === null || (typeof ids !== 'object' && typeof ids !== 'function')) {
    throw new ShikimoriArgumentError({}, 'Snapshot id source must be iterable');
  }
  if (!(Symbol.iterator in ids || Symbol.asyncIterator in ids)) {
    throw new ShikimoriArgumentError({}, 'Snapshot id source must be iterable');
  }
  if (typeof options !== 'object' || options === null) {
    throw new ShikimoriArgumentError({}, 'Snapshot options must be an object');
  }
  if (typeof options.dir !== 'string' || options.dir === '' || options.dir.includes('\0')) {
    throw new ShikimoriArgumentError(
      {},
      'Snapshot dir must be a non-empty string without null bytes',
    );
  }
  if (options.projection !== undefined && !isAnimeProjection(options.projection)) {
    throw new ShikimoriArgumentError({}, 'Snapshot projection must be card, details or characters');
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
  if (options.onProgress !== undefined && typeof options.onProgress !== 'function') {
    throw new ShikimoriArgumentError({}, 'Snapshot onProgress must be a function');
  }
  const archive = options.archive;
  if (
    archive !== undefined &&
    archive !== true &&
    (typeof archive !== 'string' || archive === '' || archive.includes('\0'))
  ) {
    throw new ShikimoriArgumentError(
      {},
      'Snapshot archive must be true or a non-empty string without null bytes',
    );
  }
  // resolve не обращается к ФС: корень как dir ловится ещё до любого I/O
  if (archive === true && basename(resolve(options.dir)) === '') {
    throw new ShikimoriArgumentError(
      {},
      'Snapshot archive path must be specified explicitly for a filesystem root',
    );
  }
}

async function declareFolder(
  fs: SnapshotFs,
  dir: string,
  manifestPath: string,
): Promise<FolderDeclaration> {
  const manifestBytes = await fs.readFile(manifestPath);
  if (manifestBytes !== undefined) {
    const parsed = parseManifest(manifestBytes.toString('utf8'));
    if (!parsed.ok) {
      throw new ShikimoriSnapshotError({
        kind: parsed.reason === 'corrupt' ? 'manifest_corrupt' : 'manifest_unsupported',
        path: manifestPath,
      });
    }
    return {
      folderProjection: parsed.manifest.projection,
      previousEntries: parsed.manifest.entries,
    };
  }
  // Без манифеста проекцию папки объявляет младший по id файл снапшота
  const entries = await fs.readdir(dir);
  let sampleId: number | undefined;
  for (const entry of entries) {
    if (!entry.isFile) {
      continue;
    }
    const id = parseSnapshotFileName(entry.name);
    if (id !== undefined && (sampleId === undefined || id < sampleId)) {
      sampleId = id;
    }
  }
  if (sampleId === undefined) {
    return { folderProjection: undefined, previousEntries: undefined };
  }
  const samplePath = join(dir, snapshotFileName(sampleId));
  const sampleBytes = await fs.readFile(samplePath);
  if (sampleBytes === undefined) {
    return { folderProjection: undefined, previousEntries: undefined };
  }
  const parsed = parseSnapshot(sampleBytes.toString('utf8'));
  if (!parsed.ok) {
    if (parsed.reason === 'unsupported') {
      throw new ShikimoriSnapshotError({ kind: 'manifest_unsupported', path: samplePath });
    }
    // Битый образец считается чужим файлом: ограничения он не накладывает
    return { folderProjection: undefined, previousEntries: undefined };
  }
  return { folderProjection: parsed.envelope.projection, previousEntries: undefined };
}

/**
 * Прогон снапшотов аниме: вычитка источника id, запросы чанками (card — по 50,
 * details и characters — по 10), запись файлов и манифеста. Итог — записи в
 * порядке запрошенных id; отмена и закрытие клиента отклоняют прогон после
 * дозаписи манифеста по факту.
 */
export async function runAnimeSnapshot(deps: RunAnimeSnapshotDeps): Promise<AnimeSnapshotResult> {
  const { requester, fs, timers, logger } = deps;
  const options = deps.options;
  validateRunArguments(deps.ids, options);
  const signal = options.signal;
  signal?.throwIfAborted();
  const ids = await collectIds(deps.ids, signal);
  // Отмена во время вычитки источника: папка не должна получить ни одного следа
  signal?.throwIfAborted();

  const dir = resolve(options.dir);
  await fs.mkdir(dir);
  const manifestPath = join(dir, ANIME_SNAPSHOT_MANIFEST_NAME);
  const { folderProjection, previousEntries } = await declareFolder(fs, dir, manifestPath);
  const projection: AnimeProjection = options.projection ?? 'details';
  if (folderProjection !== undefined && folderProjection !== projection) {
    throw new ShikimoriSnapshotError({ kind: 'projection_mismatch', path: dir });
  }

  const fetchedAt = new Date(timers.now()).toISOString();
  const generator = `shikimori-client/${version}`;
  const chunkSize = CHUNK_SIZES[projection];
  const entries: AnimeSnapshotEntry[] = [];
  const updated: AnimeSnapshotManifestEntry[] = [];
  const tallies: {
    written: number;
    unchanged: number;
    failed: number;
    missing: number;
    skipped: number;
  } = {
    written: 0,
    unchanged: 0,
    failed: 0,
    missing: 0,
    skipped: 0,
  };
  const counts: AnimeSnapshotCounts = tallies;
  const total = ids.length;
  let done = 0;
  let strikes = 0;
  let stoppedEarly = false;

  const filePath = (id: number): string => join(dir, snapshotFileName(id));

  const settle = (entry: AnimeSnapshotEntry): void => {
    entries.push(entry);
    tallies[entry.status] += 1;
    done += 1;
    const onProgress = options.onProgress;
    if (onProgress !== undefined) {
      try {
        onProgress({ id: entry.id, status: entry.status, done, total });
      } catch (error) {
        // Ошибка слушателя не должна ронять прогон
        logger.error?.(
          'snapshot onProgress listener failed',
          redactFields({
            error: error instanceof Error ? error.message : String(error),
          }) as ShikimoriLogFields,
        );
      }
    }
    signal?.throwIfAborted();
  };

  const recordStored = (
    id: number,
    status: 'written' | 'unchanged',
    facts: { readonly sha256: string; readonly bytes: number; readonly fetchedAt: string },
  ): void => {
    // запись манифеста — до settle: отмена в колбэке не должна терять факт
    updated.push({ id, file: snapshotFileName(id), ...facts });
    settle({ id, file: filePath(id), status, ...facts });
  };

  const recordFailed = (id: number, error: unknown): void => {
    settle({ id, file: filePath(id), status: 'failed', error });
  };

  const recordAbsent = (id: number, status: 'missing' | 'skipped'): void => {
    settle({ id, file: filePath(id), status });
  };

  const processItem = async (id: number, item: SnapshotItem): Promise<void> => {
    const envelope: AnimeSnapshotEnvelope = {
      format: ANIME_SNAPSHOT_FORMAT,
      formatVersion: ANIME_SNAPSHOT_FORMAT_VERSION,
      id,
      projection,
      fetchedAt,
      data: item,
    };
    let text: string;
    try {
      text = serializeSnapshot(envelope);
    } catch (error) {
      // Данные ответа не лезут в формат (например, сверхглубокая вложенность):
      // тайтл провален, файл не трогаем
      recordFailed(id, error);
      return;
    }
    const file = filePath(id);
    let existing: Buffer | undefined;
    try {
      existing = await fs.readFile(file);
    } catch (error) {
      recordFailed(id, error);
      return;
    }
    if (existing !== undefined) {
      let unchanged:
        { readonly sha256: string; readonly bytes: number; readonly fetchedAt: string } | undefined;
      try {
        const parsed = parseSnapshot(existing.toString('utf8'));
        if (!parsed.ok && parsed.reason === 'unsupported') {
          // Файл нашего формата другой версии или с неизвестной проекцией — не перезаписываем
          recordFailed(
            id,
            new ShikimoriSnapshotError({ kind: 'manifest_unsupported', path: file }),
          );
          return;
        }
        if (parsed.ok && sameSnapshot(parsed.envelope, envelope)) {
          unchanged = {
            sha256: sha256Hex(existing),
            bytes: existing.length,
            fetchedAt: parsed.envelope.fetchedAt,
          };
        }
      } catch {
        // Новый текст уже сериализован: сорвавшийся разбор или сравнение —
        // приговор существующему файлу, он перезаписывается
      }
      if (unchanged !== undefined) {
        recordStored(id, 'unchanged', unchanged);
        return;
      }
    }
    signal?.throwIfAborted();
    try {
      assertSnapshotSize(text, file);
      await fs.writeAtomic(file, Buffer.from(text, 'utf8'), signal);
    } catch (error) {
      if (signal?.aborted === true) {
        throw signal.reason;
      }
      recordFailed(id, error);
      return;
    }
    recordStored(id, 'written', {
      sha256: sha256Hex(text),
      bytes: Buffer.byteLength(text),
      fetchedAt: envelope.fetchedAt,
    });
  };

  const processResult = async (
    chunkIds: readonly number[],
    result: ByIdsResult<SnapshotItem>,
  ): Promise<void> => {
    const byId = new Map(result.items.map((item) => [item.id, item] as const));
    for (const id of chunkIds) {
      const item = byId.get(String(id));
      if (item !== undefined) {
        await processItem(id, item);
      } else if (result.missing.includes(String(id))) {
        recordAbsent(id, 'missing');
      } else {
        // Невозможно после валидации источника: защита от чужой обёртки
        recordFailed(id, new ShikimoriArgumentError({}, 'Snapshot batch must classify every id'));
      }
    }
  };

  const fetchChunk = (chunk: readonly number[]): Promise<ByIdsResult<SnapshotItem>> => {
    const settings: BatchSettings = { priority: options.priority ?? 'background', signal };
    switch (projection) {
      case 'card':
        return animeByIds(requester, chunk, settings);
      case 'details':
        return animeDetails(requester, chunk, settings);
      case 'characters':
        return animeCharacters(requester, chunk, settings);
    }
  };

  // GraphQL-ошибка на чанке — сервер ответил: чанк повторяется по одному id,
  // исход каждого id решается отдельно
  const retrySingles = async (chunkIds: readonly number[]): Promise<void> => {
    for (const id of chunkIds) {
      try {
        const single = await fetchChunk([id]);
        await processResult([id], single);
      } catch (error) {
        if (signal?.aborted === true) {
          throw signal.reason;
        }
        if (error instanceof ShikimoriClientClosedError) {
          throw error;
        }
        recordFailed(id, error);
      }
    }
  };

  const processChunk = async (chunkIds: readonly number[]): Promise<void> => {
    let result: ByIdsResult<SnapshotItem>;
    try {
      result = await fetchChunk(chunkIds);
    } catch (error) {
      if (signal?.aborted === true) {
        throw signal.reason;
      }
      if (error instanceof ShikimoriClientClosedError) {
        throw error;
      }
      if (error instanceof ShikimoriGraphQLError && chunkIds.length > 1) {
        await retrySingles(chunkIds);
        return;
      }
      for (const id of chunkIds) {
        recordFailed(id, error);
      }
      return;
    }
    await processResult(chunkIds, result);
  };

  // Финализация манифеста — точка сохранения: сигнал не передаётся, чтобы
  // отмена не оставила папку без описания уже записанных файлов
  const writeManifest = async (): Promise<void> => {
    const merged = mergeManifestEntries(previousEntries, updated);
    const manifest = createManifest({
      generatedAt: fetchedAt,
      generator,
      projection,
      entries: merged,
    });
    const text = serializeManifest(manifest);
    try {
      assertSnapshotSize(text, manifestPath);
      await fs.writeAtomic(manifestPath, Buffer.from(text, 'utf8'));
    } catch (error) {
      if (error instanceof ShikimoriSnapshotError) {
        throw error;
      }
      throw new ShikimoriSnapshotError({
        kind: 'io',
        operation: 'write',
        path: manifestPath,
        cause: error,
      });
    }
  };

  try {
    for (let index = 0; index < ids.length; index += chunkSize) {
      signal?.throwIfAborted();
      const chunkIds = ids.slice(index, index + chunkSize);
      const chunkStart = entries.length;
      await processChunk(chunkIds);
      const chunkSuccessful = entries
        .slice(chunkStart)
        .some(
          (entry) =>
            entry.status === 'written' ||
            entry.status === 'unchanged' ||
            entry.status === 'missing',
        );
      strikes = chunkSuccessful ? 0 : strikes + 1;
      if (strikes >= STRIKE_LIMIT) {
        stoppedEarly = true;
        for (const id of ids.slice(index + chunkIds.length)) {
          recordAbsent(id, 'skipped');
        }
        break;
      }
    }
  } catch (error) {
    // Точка сохранения: манифест дозаписывается по факту перед любым пробросом;
    // его собственные сбои не затеняют исходную причину
    try {
      await writeManifest();
    } catch {
      // проглатывается намеренно
    }
    if (signal?.aborted === true) {
      throw signal.reason;
    }
    throw error;
  }

  await writeManifest();

  // Архив — аддитивный артефакт после точки сохранения: его сбой отклоняет
  // прогон, но файлы снапшотов и манифест уже на диске
  let archive: AnimeArchiveResult | undefined;
  if (options.archive !== undefined) {
    const output = options.archive === true ? defaultArchivePath(dir) : resolve(options.archive);
    if (output === undefined) {
      // Исключено валидацией аргументов; защита от подмены options между проверкой и прогоном
      throw new ShikimoriArgumentError(
        {},
        'Snapshot archive path must be specified explicitly for a filesystem root',
      );
    }
    archive = await packSnapshotDir({ dir, output, fs, timers, signal });
  }
  return {
    dir,
    manifestPath,
    projection,
    fetchedAt,
    entries,
    counts,
    stoppedEarly,
    archive,
  };
}
