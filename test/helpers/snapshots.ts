// Помощники тестов снапшотов: временная папка с очисткой, шпион порта ФС
// с инъекцией ошибок по имени операции и пути, фейковый Requester с ответами по id.

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { Requester } from '../../src/helpers/requester.ts';
import type { SnapshotFs } from '../../src/snapshots/fs.ts';
import type { RequestOptions } from '../../src/types.ts';

/** Временная папка прогона; удаляется removeTempDir() в finally теста. */
export function makeTempDir(): string {
  return mkdtempSync(join(tmpdir(), 'shiki-snapshots-'));
}

/** Очистка временной папки теста. */
export function removeTempDir(dir: string): void {
  rmSync(dir, { recursive: true, force: true });
}

export type FsMethod =
  'mkdir' | 'readdir' | 'readFile' | 'writeAtomic' | 'createFile' | 'rename' | 'remove';

/** Инъекция сбоя порта ФС: ошибка по методу и пути или undefined. */
export type FsInject = (method: FsMethod, path: string) => Error | undefined;

/** Порт ФС поверх базового: записывает вызовы и подмешивает сбои. */
export function wrapFs(base: SnapshotFs, inject?: FsInject): { fs: SnapshotFs; calls: string[] } {
  const calls: string[] = [];
  const guard = (method: FsMethod, path: string): void => {
    calls.push(`${method} ${path}`);
    const error = inject?.(method, path);
    if (error !== undefined) {
      throw error;
    }
  };
  const fs: SnapshotFs = {
    async mkdir(dir) {
      guard('mkdir', dir);
      await base.mkdir(dir);
    },
    async readdir(dir) {
      guard('readdir', dir);
      return base.readdir(dir);
    },
    async readFile(file) {
      guard('readFile', file);
      return base.readFile(file);
    },
    async writeAtomic(file, data, signal) {
      guard('writeAtomic', file);
      await base.writeAtomic(file, data, signal);
    },
    async createFile(file) {
      guard('createFile', file);
      return base.createFile(file);
    },
    async rename(temp, file, signal) {
      guard('rename', file);
      await base.rename(temp, file, signal);
    },
    async remove(file) {
      guard('remove', file);
      await base.remove(file);
    },
  };
  return { fs, calls };
}

export interface FakeSnapshotRequest {
  readonly document: unknown;
  readonly variables: Readonly<Record<string, unknown>>;
  readonly ids: readonly string[];
  readonly options: RequestOptions | undefined;
}

/** Карточка аниме для ответов фейкового Requester. */
export function animeCard(
  id: string | number,
  patch: Record<string, unknown> = {},
): Record<string, unknown> {
  return { id: String(id), name: `Anime ${id}`, ...patch };
}

/** Стандартное поведение фейка: вернуть карточки запрошенных id. */
export function respondWithItems(
  items: readonly Record<string, unknown>[],
): (request: FakeSnapshotRequest) => object {
  return (request) => ({
    animes: items.filter((item) => request.ids.includes(String(item.id))),
  });
}

/**
 * Фейковый Requester: поведение — функция от запроса (ids, options) и номера
 * вызова; всё записывается в requests.
 */
export function fakeRequester(behavior: (request: FakeSnapshotRequest, index: number) => object): {
  requester: Requester;
  requests: FakeSnapshotRequest[];
} {
  const requests: FakeSnapshotRequest[] = [];
  const requester: Requester = {
    request(document, variables, options) {
      const index = requests.length;
      const rawIds = (variables as { ids?: unknown }).ids;
      const ids = typeof rawIds === 'string' ? rawIds.split(',') : [];
      const request: FakeSnapshotRequest = {
        document,
        variables: variables as Record<string, unknown>,
        ids,
        options,
      };
      requests.push(request);
      return Promise.resolve(behavior(request, index)).then((value) => value as never);
    },
  };
  return { requester, requests };
}

/** Путь папки прогона и манифеста внутри временной папки теста. */
export function snapshotPaths(dir: string): { dir: string; manifestPath: string } {
  const snapshotsDir = join(dir, 'snapshots');
  return { dir: snapshotsDir, manifestPath: join(snapshotsDir, 'manifest.json') };
}
