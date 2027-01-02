// Упаковка папки снапшотов в архив: единственный потребитель порта ФС
// среди архивных модулей. Порядок записей: manifest.json, далее файлы
// снапшотов по возрастанию числового id, затем файлы франшиз по возрастанию
// слага; чужие файлы не читаются.

import { basename, dirname, join, resolve } from 'node:path';

import { ShikimoriSnapshotError } from '../../errors.ts';
import type { Timers } from '../../internal/timers.ts';
import {
  ANIME_SNAPSHOT_ARCHIVE_EXTENSION,
  ANIME_SNAPSHOT_MANIFEST_NAME,
  franchiseSnapshotFileName,
  parseFranchiseSnapshotFileName,
  parseSnapshotFileName,
  snapshotFileName,
} from '../format.ts';
import type { SnapshotFs, WriteSink } from '../fs.ts';
import { tempFileName } from '../fs.ts';
import type { AnimeArchiveResult } from '../types.ts';
import { TAR_GZ } from './gzip.ts';
import type { ArchiveEntry, ArchiveFormat } from './format.ts';

/**
 * Путь архива по умолчанию: `<dir>.tar.gz` рядом с папкой. Для корня ФС
 * basename пуст — undefined, вызывающий обязан требовать явный путь.
 */
export function defaultArchivePath(dir: string): string | undefined {
  const base = basename(dir);
  if (base === '') {
    return undefined;
  }
  return join(dirname(dir), `${base}${ANIME_SNAPSHOT_ARCHIVE_EXTENSION}`);
}

/** Параметры упаковки: пути абсолютные, порт ФС и часы — вызывающего. */
export interface PackSnapshotDirParams {
  readonly dir: string;
  readonly output: string;
  readonly fs: SnapshotFs;
  readonly timers: Timers;
  /** @internal — тесты подменяют формат; по умолчанию TAR_GZ. */
  readonly format?: ArchiveFormat | undefined;
  readonly signal?: AbortSignal | undefined;
}

/**
 * Папка снапшотов → архив: чтение регулярных файлов, запись во временное имя
 * рядом с целью и атомарное переименование. Ошибка любого шага удаляет
 * временное имя, если файл создан нами (отказ createFile оставляет чужой файл
 * на этом пути нетронутым); отмена отклоняется значением signal.reason.
 * Пустая папка — архив без записей.
 */
export async function packSnapshotDir(params: PackSnapshotDirParams): Promise<AnimeArchiveResult> {
  const { fs, format, signal } = params;
  const dir = resolve(params.dir);
  const output = resolve(params.output);
  signal?.throwIfAborted();

  const listing = await fs.readdir(dir);
  const ids: number[] = [];
  const franchiseSlugs: string[] = [];
  let hasManifest = false;
  for (const entry of listing) {
    if (!entry.isFile) {
      continue;
    }
    if (entry.name === ANIME_SNAPSHOT_MANIFEST_NAME) {
      hasManifest = true;
      continue;
    }
    const id = parseSnapshotFileName(entry.name);
    if (id !== undefined) {
      ids.push(id);
      continue;
    }
    const franchiseSlug = parseFranchiseSnapshotFileName(entry.name);
    if (franchiseSlug !== undefined) {
      franchiseSlugs.push(franchiseSlug);
    }
  }
  ids.sort((a, b) => a - b);
  franchiseSlugs.sort();
  const names = [
    ...(hasManifest ? [ANIME_SNAPSHOT_MANIFEST_NAME] : []),
    ...ids.map((id) => snapshotFileName(id)),
    ...franchiseSlugs.map((slug) => franchiseSnapshotFileName(slug)),
  ];

  // Проверки до и после каждого чтения держат задержку отмены в пределах
  // одного файла: pipeline с signal завершится только на границе чанка
  async function* readEntries(): AsyncGenerator<ArchiveEntry> {
    for (const name of names) {
      signal?.throwIfAborted();
      const data = await fs.readFile(join(dir, name));
      signal?.throwIfAborted();
      if (data === undefined) {
        // Файл исчез между листингом и чтением — это сбой, а не пропуск
        throw new ShikimoriSnapshotError({ kind: 'io', operation: 'read', path: join(dir, name) });
      }
      yield { name, data };
    }
  }

  const temp = tempFileName(output);
  // Удаляется только файл, созданный нами: отказ createFile с EEXIST означает
  // чужой файл на временном пути, и очистка его не трогает
  let created = false;
  let sink: WriteSink | undefined;
  try {
    sink = await fs.createFile(temp);
    created = true;
    const stats = await (format ?? TAR_GZ).write(readEntries(), sink, signal);
    await sink.close();
    sink = undefined;
    signal?.throwIfAborted();
    await fs.rename(temp, output, signal);
    return { path: output, entries: stats.entries, bytes: stats.bytes };
  } catch (error) {
    if (sink !== undefined) {
      try {
        await sink.close();
      } catch {
        // Очистка best-effort: исходный сбой важнее закрытия приёмника
      }
    }
    if (created) {
      try {
        await fs.remove(temp);
      } catch {
        // Файл может быть ещё занят процессом, держащим дескриптор
      }
    }
    if (signal?.aborted === true) {
      throw signal.reason;
    }
    if (error instanceof ShikimoriSnapshotError) {
      throw error;
    }
    throw new ShikimoriSnapshotError({
      kind: 'io',
      operation: 'archive',
      path: output,
      cause: error,
    });
  }
}
