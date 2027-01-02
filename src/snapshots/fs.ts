// Порт файловой системы снапшотов: единственный модуль src/** с импортом node:fs.

import { randomBytes } from 'node:crypto';
import { constants as fsConstants } from 'node:fs';
import { mkdir, open, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';

import { ShikimoriSnapshotError } from '../errors.ts';
import type { SnapshotOperation } from '../errors.ts';
import type { Timers } from '../internal/timers.ts';
import { ANIME_SNAPSHOT_FILE_MAX_BYTES } from './format.ts';

/** Запись каталога для поиска образца снапшота. */
export interface SnapshotDirectoryEntry {
  readonly name: string;
  readonly isFile: boolean;
}

/** Открытый на запись файл: байты по порядку, затем закрытие. */
export interface WriteSink {
  write(chunk: Buffer): Promise<void>;
  close(): Promise<void>;
}

/**
 * Порт файловой системы снапшотов; сбои Node оборачиваются в
 * ShikimoriSnapshotError (kind 'io'). Исключения: readFile при ENOENT
 * возвращает undefined, не-обычный файл и вход сверх потолка размера дают
 * kind 'format_limit'/'io' по операции read, remove используется только для
 * best-effort очистки и пропускает исходную ошибку Node без оборачивания.
 */
export interface SnapshotFs {
  /** Каталог с родителями; уже существующий каталог — не ошибка. */
  mkdir(dir: string): Promise<void>;
  readdir(dir: string): Promise<readonly SnapshotDirectoryEntry[]>;
  /**
   * Байты обычного файла не выше потолка размера; undefined — только когда
   * файла нет (ENOENT). Симлинки проходят по цели: отдельного запрета нет.
   */
  readFile(file: string): Promise<Buffer | undefined>;
  writeAtomic(file: string, data: Buffer, signal?: AbortSignal): Promise<void>;
  /** Новый файл с флагом 'wx'; существующий — ошибка EEXIST. */
  createFile(file: string): Promise<WriteSink>;
  /** Переименование с повторами на Windows-специфичных сбоях. */
  rename(temp: string, file: string, signal?: AbortSignal): Promise<void>;
  /** Удаление файла (force); отсутствие файла — не ошибка. */
  remove(file: string): Promise<void>;
}

/** @internal — файловый дескриптор шва ops: запись байтов и закрытие. */
interface NodeWriteHandle {
  write(data: Buffer): Promise<void>;
  close(): Promise<void>;
}

/** @internal — атрибуты открытого файла: только факты, нужные readFile. */
interface NodeStatLike {
  isFile(): boolean;
  readonly size: number;
}

/** @internal — файловый дескриптор шва ops: атрибуты, байты и закрытие. */
interface NodeReadHandle {
  stat(): Promise<NodeStatLike>;
  read(buffer: Buffer, offset: number, length: number, position: number): Promise<number>;
  close(): Promise<void>;
}

/**
 * @internal — низкоуровневые операции записи и чтения; шов для тестов ретраев,
 * коллизий временных имён и проверок до чтения без подмены реальной ФС.
 */
export interface NodeFileOps {
  writeFile(file: string, data: Buffer, options: { flag: string }): Promise<void>;
  open(file: string, options: { flag: string }): Promise<NodeWriteHandle>;
  openForRead(file: string, options: { flag: number | string }): Promise<NodeReadHandle>;
  rename(from: string, to: string): Promise<void>;
  remove(file: string): Promise<void>;
}

const nodeFileOps: NodeFileOps = {
  writeFile: (file, data, options) => writeFile(file, data, options),
  open: async (file, options) => {
    const handle = await open(file, options.flag);
    return {
      async write(data: Buffer): Promise<void> {
        await handle.write(data);
      },
      close(): Promise<void> {
        return handle.close();
      },
    };
  },
  openForRead: async (file, options) => {
    const handle = await open(file, options.flag);
    return {
      async stat(): Promise<NodeStatLike> {
        return handle.stat();
      },
      read(buffer: Buffer, offset: number, length: number, position: number): Promise<number> {
        return handle.read(buffer, offset, length, position).then((result) => result.bytesRead);
      },
      close(): Promise<void> {
        return handle.close();
      },
    };
  },
  rename: (from, to) => rename(from, to),
  remove: (file) => rm(file, { force: true }),
};

// Антивирус и индексатор поиска на Windows держат переименовываемый файл:
// короткие нарастающие паузы дают процессу отпустить дескриптор.
const RENAME_RETRY_PAUSES_MS: readonly number[] = [20, 50, 100];
const RENAME_RETRY_CODES: ReadonlySet<string> = new Set(['EPERM', 'EBUSY', 'EACCES']);
const TEMP_WRITE_ATTEMPTS = 3;

function nodeErrorCode(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null) {
    return undefined;
  }
  const code = (error as { readonly code?: unknown }).code;
  return typeof code === 'string' ? code : undefined;
}

function ioError(
  operation: SnapshotOperation,
  path: string,
  cause: unknown,
): ShikimoriSnapshotError {
  return new ShikimoriSnapshotError({ kind: 'io', operation, path, cause });
}

function codedError(code: string, message: string): Error {
  return Object.assign(new Error(message), { code });
}

async function removeQuietly(ops: NodeFileOps, file: string): Promise<void> {
  try {
    await ops.remove(file);
  } catch {
    // Финальная ошибка операции важнее сбоя очистки временного файла
  }
}

/** Временное имя рядом с файлом: pid и случайные байты гасят коллизии. */
export function tempFileName(file: string): string {
  return `${file}.${process.pid}.${randomBytes(3).toString('hex')}.tmp`;
}

/**
 * @internal — флаг открытия на чтение: 'r' на Windows, на POSIX — с O_NONBLOCK,
 * чтобы open на именованном канале без писателя не блокировался.
 */
export function readOpenFlag(platform: NodeJS.Platform): number | string {
  return platform === 'win32' ? 'r' : fsConstants.O_RDONLY | fsConstants.O_NONBLOCK;
}

async function renameWithRetries(
  ops: NodeFileOps,
  timers: Timers,
  temp: string,
  file: string,
  signal: AbortSignal | undefined,
): Promise<void> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      await ops.rename(temp, file);
      return;
    } catch (cause) {
      const pauseMs = RENAME_RETRY_PAUSES_MS[attempt];
      if (pauseMs === undefined || !RENAME_RETRY_CODES.has(nodeErrorCode(cause) ?? '')) {
        throw ioError('rename', file, cause);
      }
      await timers.sleep(pauseMs, signal);
    }
  }
}

/**
 * Реализация порта на node:fs/promises: временный файл пишется в папке цели
 * с флагом 'wx' и переименовывается — в пределах тома это атомарная замена.
 */
export function createNodeFs(timers: Timers, ops: NodeFileOps = nodeFileOps): SnapshotFs {
  return {
    async mkdir(dir): Promise<void> {
      const path = resolve(dir);
      try {
        await mkdir(path, { recursive: true });
      } catch (cause) {
        throw ioError('mkdir', path, cause);
      }
    },
    async readdir(dir): Promise<readonly SnapshotDirectoryEntry[]> {
      const path = resolve(dir);
      try {
        const entries = await readdir(path, { withFileTypes: true });
        return entries.map((entry) => ({ name: entry.name, isFile: entry.isFile() }));
      } catch (cause) {
        throw ioError('readdir', path, cause);
      }
    },
    async readFile(file): Promise<Buffer | undefined> {
      const path = resolve(file);
      let handle: NodeReadHandle;
      try {
        handle = await ops.openForRead(path, { flag: readOpenFlag(process.platform) });
      } catch (cause) {
        if (nodeErrorCode(cause) === 'ENOENT') {
          return undefined;
        }
        throw ioError('read', path, cause);
      }
      try {
        const stats = await handle.stat();
        if (!stats.isFile()) {
          throw ioError(
            'read',
            path,
            codedError('ERR_SNAPSHOT_NOT_REGULAR_FILE', 'Snapshot path is not a regular file'),
          );
        }
        if (stats.size > ANIME_SNAPSHOT_FILE_MAX_BYTES) {
          throw new ShikimoriSnapshotError({
            kind: 'format_limit',
            operation: 'read',
            path,
            cause: codedError(
              'ERR_SNAPSHOT_FILE_TOO_LARGE',
              'Snapshot file exceeds the size limit',
            ),
          });
        }
        // Размер из fstat — граница памяти и чтения: выросший после fstat файл
        // дочитывается ровно до него, уменьшившийся отдаёт фактические байты
        const buffer = Buffer.allocUnsafe(stats.size);
        let read = 0;
        while (read < stats.size) {
          const bytesRead = await handle.read(buffer, read, stats.size - read, read);
          if (bytesRead <= 0) {
            break;
          }
          read += bytesRead;
        }
        return read === stats.size ? buffer : buffer.subarray(0, read);
      } catch (error) {
        if (error instanceof ShikimoriSnapshotError) {
          throw error;
        }
        throw ioError('read', path, error);
      } finally {
        try {
          await handle.close();
        } catch {
          // Дескриптор закрывается best-effort: исходная ошибка чтения первична
        }
      }
    },
    async writeAtomic(file, data, signal): Promise<void> {
      const absolute = resolve(file);
      signal?.throwIfAborted();
      // temp определён только для файла, созданного нами: путь неудачной попытки
      // с EEXIST занят чужим файлом и очистке не подлежит
      let temp: string | undefined;
      try {
        for (let attempt = 1; ; attempt += 1) {
          const candidate = tempFileName(absolute);
          temp = candidate;
          try {
            await ops.writeFile(candidate, data, { flag: 'wx' });
            break;
          } catch (cause) {
            const collided = nodeErrorCode(cause) === 'EEXIST';
            if (collided) {
              // Коллизия: путь занят чужим файлом, очистка его не трогает
              temp = undefined;
            }
            if (attempt >= TEMP_WRITE_ATTEMPTS || !collided) {
              throw ioError('write', absolute, cause);
            }
          }
        }
        await renameWithRetries(ops, timers, temp, absolute, signal);
      } catch (error) {
        if (temp !== undefined) {
          await removeQuietly(ops, temp);
        }
        if (signal?.aborted === true) {
          throw signal.reason;
        }
        throw error;
      }
    },
    async createFile(file): Promise<WriteSink> {
      const path = resolve(file);
      let handle: NodeWriteHandle;
      try {
        handle = await ops.open(path, { flag: 'wx' });
      } catch (cause) {
        throw ioError('archive', path, cause);
      }
      return {
        async write(chunk: Buffer): Promise<void> {
          try {
            await handle.write(chunk);
          } catch (cause) {
            throw ioError('archive', path, cause);
          }
        },
        async close(): Promise<void> {
          try {
            await handle.close();
          } catch (cause) {
            throw ioError('archive', path, cause);
          }
        },
      };
    },
    async rename(temp, file, signal): Promise<void> {
      const from = resolve(temp);
      const to = resolve(file);
      try {
        await renameWithRetries(ops, timers, from, to, signal);
      } catch (error) {
        if (signal?.aborted === true) {
          throw signal.reason;
        }
        if (error instanceof ShikimoriSnapshotError) {
          throw error;
        }
        throw ioError('rename', to, error);
      }
    },
    async remove(file): Promise<void> {
      await ops.remove(resolve(file));
    },
  };
}
