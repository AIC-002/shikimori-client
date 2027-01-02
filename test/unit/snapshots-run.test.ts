// Оркестратор прогона снапшотов: фейковый Requester, ManualTimers, реальная
// временная папка; сбои порта ФС — инъекцией через обёртку.

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  truncateSync,
  writeFileSync,
} from 'node:fs';
import { readFile } from 'node:fs/promises';
import { gunzipSync } from 'node:zlib';
import { isAbsolute, join, resolve, sep } from 'node:path';

import {
  ShikimoriArgumentError,
  ShikimoriClientClosedError,
  ShikimoriGraphQLError,
  ShikimoriNetworkError,
  ShikimoriSnapshotError,
} from '../../src/errors.ts';
import type { ShikimoriLogger } from '../../src/observability.ts';
import { noopLogger } from '../../src/observability.ts';
import {
  ANIME_SNAPSHOT_FILE_MAX_BYTES,
  ANIME_SNAPSHOT_FORMAT,
  ANIME_SNAPSHOT_FORMAT_VERSION,
  serializeSnapshot,
  sha256Hex,
} from '../../src/snapshots/format.ts';
import { createManifest, parseManifest, serializeManifest } from '../../src/snapshots/manifest.ts';
import { runAnimeSnapshot } from '../../src/snapshots/run.ts';
import type {
  AnimeProjection,
  AnimeSnapshotManifest,
  AnimeSnapshotManifestEntry,
  AnimeSnapshotOptions,
  AnimeSnapshotProgress,
  AnimeSnapshotResult,
} from '../../src/snapshots/types.ts';
import type { AnimeIdSource } from '../../src/snapshots/types.ts';
import { createNodeFs } from '../../src/snapshots/fs.ts';
import { version } from '../../src/version.ts';
import { ManualTimers } from '../helpers/manual-timers.ts';
import { readTar } from '../helpers/archive-reader.ts';
import {
  animeCard,
  fakeRequester,
  makeTempDir,
  removeTempDir,
  respondWithItems,
  snapshotPaths,
  wrapFs,
  type FakeSnapshotRequest,
  type FsInject,
} from '../helpers/snapshots.ts';
import { waitFor } from '../helpers/wait.ts';

const NOW_START = Date.UTC(2027, 0, 1);
const FETCHED_AT_1 = new Date(NOW_START).toISOString();
const FETCHED_AT_2 = new Date(NOW_START + 60_000).toISOString();
const FETCHED_AT_3 = new Date(NOW_START + 120_000).toISOString();

interface RunContext {
  // свойство-функция: деструктуризация в тестах не отрывает метод от объекта
  readonly run: (
    ids: AnimeIdSource,
    options?: Partial<AnimeSnapshotOptions> | null,
    dir?: string,
  ) => Promise<AnimeSnapshotResult>;
  readonly dir: string;
  readonly snapshotsDir: string;
  readonly manifestPath: string;
  readonly timers: ManualTimers;
  readonly requests: FakeSnapshotRequest[];
  readonly fsCalls: string[];
}

function withRun(
  config: {
    behavior: (request: FakeSnapshotRequest, index: number) => object;
    inject?: FsInject | undefined;
    logger?: ShikimoriLogger | undefined;
  },
  body: (context: RunContext) => Promise<void>,
): Promise<void> {
  const dir = makeTempDir();
  const { dir: snapshotsDir, manifestPath } = snapshotPaths(dir);
  const timers = new ManualTimers({ now: NOW_START });
  const { requester, requests } = fakeRequester(config.behavior);
  const { fs, calls } = wrapFs(createNodeFs(timers), config.inject);
  const run = (
    ids: AnimeIdSource,
    options?: Partial<AnimeSnapshotOptions> | null,
    dirOverride?: string,
  ): Promise<AnimeSnapshotResult> =>
    runAnimeSnapshot({
      requester,
      fs,
      timers,
      logger: config.logger ?? noopLogger,
      ids,
      options:
        options === undefined
          ? { dir: dirOverride ?? snapshotsDir }
          : options === null
            ? (options as unknown as AnimeSnapshotOptions)
            : { ...options, dir: options.dir ?? dirOverride ?? snapshotsDir },
    });
  return (async () => {
    try {
      await body({
        run,
        dir,
        snapshotsDir,
        manifestPath,
        timers,
        requests,
        fsCalls: calls,
      });
    } finally {
      removeTempDir(dir);
    }
  })();
}

function snapshotText(
  id: number,
  data: Record<string, unknown>,
  projection: AnimeProjection = 'details',
  fetchedAt: string = FETCHED_AT_1,
): string {
  return serializeSnapshot({
    format: ANIME_SNAPSHOT_FORMAT,
    formatVersion: ANIME_SNAPSHOT_FORMAT_VERSION,
    id,
    projection,
    fetchedAt,
    data,
  });
}

// Цепочка вложенных объектов-контейнеров заданной глубины: 1 — сам объект.
function nestedObjects(depth: number): Record<string, unknown> {
  let value: Record<string, unknown> = {};
  for (let level = 1; level < depth; level += 1) {
    value = { a: value };
  }
  return value;
}

// Текст data с вложенностью, пережёвываемой JSON.parse, но не canonicalJson:
// JSON.stringify на таком входе сам даёт RangeError, поэтому собирается строкой.
function deepDataText(depth: number): string {
  return '{"a":'.repeat(depth) + '{}' + '}'.repeat(depth);
}

function readManifestFile(path: string): AnimeSnapshotManifest {
  const parsed = parseManifest(readFileSync(path, 'utf8'));
  assert.ok(parsed.ok, `manifest must parse: ${path}`);
  return parsed.manifest;
}

function manifestEntryText(entry: AnimeSnapshotManifestEntry, snapshotsDir: string): string {
  return readFileSync(join(snapshotsDir, entry.file), 'utf8');
}

function networkFailure(): ShikimoriNetworkError {
  return new ShikimoriNetworkError({
    cause: new Error('socket hang up'),
    url: 'http://127.0.0.1:1',
  });
}

function animeCharactersItem(id: string | number): Record<string, unknown> {
  return {
    id: String(id),
    characterRoles: [
      {
        id: String(Number(id) * 10 + 1),
        rolesEn: ['Main'],
        character: {
          id: '30',
          name: 'Gon Freecss',
          russian: 'Гон Фрикс',
          url: 'https://shikimori.one/characters/30',
          poster: { mainUrl: 'https://img.shikiimg.com/x.webp' },
        },
      },
    ],
  };
}

function graphqlFailure(): ShikimoriGraphQLError {
  // без hint 'result_budget_exceeded': такой hint byIds гасит собственным
  // делением чанка, до повтора по одному id в оркестраторе не доходит
  return new ShikimoriGraphQLError({
    phase: 'request',
    errors: [{ message: 'query is invalid' }],
    data: null,
    hint: null,
  });
}

test('Snapshots run: 11 id details — чанки 10+1, файлы и манифест побайтово', async () => {
  const ids = Array.from({ length: 11 }, (_, index) => index + 1);
  const items = ids.map((id) => animeCard(id));
  const byId = new Map(items.map((item) => [Number(item['id']), item]));
  await withRun(
    { behavior: respondWithItems(items) },
    async ({ run, snapshotsDir, manifestPath, requests }) => {
      const result = await run(ids, { priority: 'user' });
      assert.equal(requests.length, 2);
      assert.deepEqual(requests[0]?.ids, ids.slice(0, 10).map(String));
      assert.deepEqual(requests[1]?.ids, ['11']);
      assert.equal(requests[0]?.options?.priority, 'user');
      assert.equal(requests[0]?.options?.signal, undefined);

      for (const id of ids) {
        const expected = snapshotText(id, byId.get(id) as Record<string, unknown>);
        assert.equal(readFileSync(join(snapshotsDir, `${id}.shiki`), 'utf8'), expected);
      }

      const manifest = readManifestFile(manifestPath);
      assert.equal(manifest.format, 'shikimori-anime-snapshot-manifest');
      assert.equal(manifest.generator, `shikimori-client/${version}`);
      assert.equal(manifest.projection, 'details');
      assert.equal(manifest.generatedAt, FETCHED_AT_1);
      assert.equal(manifest.count, 11);
      assert.deepEqual(
        manifest.entries.map((entry) => entry.id),
        [...ids].sort((a, b) => a - b),
      );
      const first = manifest.entries[0];
      assert.ok(first !== undefined);
      assert.equal(first.file, '1.shiki');
      assert.equal(
        first.sha256,
        sha256Hex(snapshotText(1, byId.get(1) as Record<string, unknown>)),
      );
      assert.equal(first.bytes, snapshotText(1, byId.get(1) as Record<string, unknown>).length);
      assert.equal(first.fetchedAt, FETCHED_AT_1);

      assert.equal(result.fetchedAt, FETCHED_AT_1);
      assert.ok(isAbsolute(result.dir));
      assert.equal(result.dir, resolve(snapshotsDir));
      assert.equal(result.manifestPath, resolve(manifestPath));
      assert.deepEqual(
        result.entries.map((entry) => [entry.id, entry.status]),
        ids.map((id) => [id, 'written']),
      );
      assert.deepEqual(result.counts, {
        written: 11,
        unchanged: 0,
        failed: 0,
        missing: 0,
        skipped: 0,
      });
      assert.equal(result.stoppedEarly, false);
      assert.equal(result.archive, undefined);
    },
  );
});

test('Snapshots run: 60 id card — два чанка 50+10, проекция card в файлах', async () => {
  const ids = Array.from({ length: 60 }, (_, index) => index + 1);
  const items = ids.map((id) => animeCard(id));
  await withRun(
    { behavior: respondWithItems(items) },
    async ({ run, snapshotsDir, manifestPath, requests }) => {
      const result = await run(ids, { projection: 'card' });
      assert.equal(requests.length, 2);
      assert.equal(requests[0]?.ids.length, 50);
      assert.equal(requests[1]?.ids.length, 10);
      assert.equal(
        readFileSync(join(snapshotsDir, '7.shiki'), 'utf8'),
        snapshotText(7, items[6] as Record<string, unknown>, 'card'),
      );
      assert.equal(readManifestFile(manifestPath).projection, 'card');
      assert.equal(result.projection, 'card');
      assert.deepEqual(result.counts, {
        written: 60,
        unchanged: 0,
        failed: 0,
        missing: 0,
        skipped: 0,
      });
    },
  );
});

test('Snapshots run: 11 id characters — чанки 10+1, запрос AnimeCharacters, файлы и манифест побайтово', async () => {
  const ids = Array.from({ length: 11 }, (_, index) => index + 1);
  const items = ids.map((id) => animeCharactersItem(id));
  const byId = new Map(items.map((item) => [Number(item['id']), item]));
  await withRun(
    { behavior: respondWithItems(items) },
    async ({ run, snapshotsDir, manifestPath, requests }) => {
      const result = await run(ids, { projection: 'characters' });
      assert.equal(requests.length, 2);
      assert.deepEqual(requests[0]?.ids, ids.slice(0, 10).map(String));
      assert.deepEqual(requests[1]?.ids, ['11']);
      assert.ok(String(requests[0]?.document).trim().startsWith('query AnimeCharacters('));
      assert.ok(String(requests[1]?.document).trim().startsWith('query AnimeCharacters('));

      for (const id of ids) {
        const expected = snapshotText(id, byId.get(id) as Record<string, unknown>, 'characters');
        assert.equal(readFileSync(join(snapshotsDir, `${id}.shiki`), 'utf8'), expected);
      }

      const manifest = readManifestFile(manifestPath);
      assert.equal(manifest.projection, 'characters');
      assert.equal(manifest.count, 11);
      assert.equal(result.projection, 'characters');
      assert.deepEqual(result.counts, {
        written: 11,
        unchanged: 0,
        failed: 0,
        missing: 0,
        skipped: 0,
      });
    },
  );
});

test('Snapshots run: characters — бюджетная ошибка на чанке из 10 id делит его на два по 5', async () => {
  const ids = Array.from({ length: 10 }, (_, index) => index + 1);
  const items = ids.map((id) => animeCharactersItem(id));
  const respond = respondWithItems(items);
  const budgetError = new ShikimoriGraphQLError({
    phase: 'execution',
    errors: [{ message: 'result budget exceeded' }],
    data: null,
    hint: 'result_budget_exceeded',
  });
  await withRun(
    {
      behavior: (request, index) => {
        if (index === 0) {
          throw budgetError;
        }
        return respond(request);
      },
    },
    async ({ run, requests }) => {
      const result = await run(ids, { projection: 'characters' });
      assert.deepEqual(
        requests.map((request) => request.ids),
        [ids.map(String), ids.slice(0, 5).map(String), ids.slice(5).map(String)],
      );
      assert.deepEqual(
        result.entries.map((entry) => entry.status),
        ids.map(() => 'written'),
      );
      assert.deepEqual(result.counts, {
        written: 10,
        unchanged: 0,
        failed: 0,
        missing: 0,
        skipped: 0,
      });
    },
  );
});

test('Snapshots run: повторный прогон без изменений — unchanged без перезаписи, изменение — written', async () => {
  const ids = [1, 2, 3];
  const items = ids.map((id) => animeCard(id));
  await withRun(
    { behavior: respondWithItems(items) },
    async ({ run, timers, requests, fsCalls }) => {
      await run(ids);
      timers.tick(60_000);
      requests.length = 0;
      fsCalls.length = 0;

      const second = await run(ids);
      assert.deepEqual(
        second.entries.map((entry) => entry.status),
        ['unchanged', 'unchanged', 'unchanged'],
      );
      for (const entry of second.entries) {
        assert.ok(entry.status === 'unchanged');
        assert.equal(entry.fetchedAt, FETCHED_AT_1);
      }
      // перезаписывается только манифест
      const writes = fsCalls.filter((call) => call.startsWith('writeAtomic'));
      assert.equal(writes.length, 1);
      assert.ok(writes[0]?.endsWith('manifest.json'));
      assert.equal(second.fetchedAt, FETCHED_AT_2);

      timers.tick(60_000);
      const changedCard = items[1];
      assert.ok(changedCard !== undefined);
      Object.assign(changedCard, { name: 'Changed' });
      const third = await run(ids);
      assert.deepEqual(
        third.entries.map((entry) => entry.status),
        ['unchanged', 'written', 'unchanged'],
      );
      const changedEntry = third.entries[1];
      assert.ok(changedEntry?.status === 'written');
      assert.equal(changedEntry.fetchedAt, FETCHED_AT_3);
    },
  );
});

test('Snapshots run: missing сохраняет существующий файл и прежнюю запись манифеста', async () => {
  const items = [animeCard(1), animeCard(2)];
  await withRun(
    { behavior: respondWithItems(items) },
    async ({ run, snapshotsDir, manifestPath, timers }) => {
      await run([1, 2]);
      const firstEntry = readManifestFile(manifestPath).entries.find((entry) => entry.id === 2);
      assert.ok(firstEntry !== undefined);
      const firstBytes = readFileSync(join(snapshotsDir, '2.shiki'));

      timers.tick(60_000);
      items.splice(1, 1);
      const second = await run([1, 2]);
      assert.deepEqual(
        second.entries.map((entry) => entry.status),
        ['unchanged', 'missing'],
      );
      assert.equal(second.entries[1]?.file, resolve(join(snapshotsDir, '2.shiki')));
      assert.equal(readFileSync(join(snapshotsDir, '2.shiki')).compare(firstBytes), 0);
      const entryAfter = readManifestFile(manifestPath).entries.find((entry) => entry.id === 2);
      assert.deepEqual(entryAfter, firstEntry);
    },
  );
});

test('Snapshots run: транспортная ошибка чанка — все его id failed, прогон доходит до конца', async () => {
  const failure = networkFailure();
  const ids = Array.from({ length: 25 }, (_, index) => index + 1);
  const items = ids.map((id) => animeCard(id));
  const respond = respondWithItems(items);
  await withRun(
    {
      behavior: (request, index) => {
        if (index === 0) {
          throw failure;
        }
        return respond(request);
      },
    },
    async ({ run, manifestPath }) => {
      const result = await run(ids);
      for (const entry of result.entries.slice(0, 10)) {
        assert.ok(entry.status === 'failed');
        assert.equal(entry.error, failure);
      }
      assert.deepEqual(
        result.entries.slice(10).map((entry) => entry.status),
        Array.from({ length: 15 }, () => 'written'),
      );
      assert.deepEqual(result.counts, {
        written: 15,
        unchanged: 0,
        failed: 10,
        missing: 0,
        skipped: 0,
      });
      assert.equal(result.stoppedEarly, false);
      assert.equal(readManifestFile(manifestPath).count, 15);
    },
  );
});

test('Snapshots run: GraphQL-ошибка чанка — повтор по одному id, неудачные failed', async () => {
  const chunkFailure = graphqlFailure();
  const singleFailure = networkFailure();
  const items = [animeCard(1), animeCard(3)];
  const respond = respondWithItems(items);
  await withRun(
    {
      behavior: (request, index) => {
        if (index === 0) {
          throw chunkFailure;
        }
        if (request.ids.length === 1 && request.ids[0] === '2') {
          throw singleFailure;
        }
        return respond(request);
      },
    },
    async ({ run, requests }) => {
      const result = await run([1, 2, 3]);
      // чанк целиком + по одному id
      assert.equal(requests.length, 4);
      assert.deepEqual(
        result.entries.map((entry) => entry.status),
        ['written', 'failed', 'written'],
      );
      const failedEntry = result.entries[1];
      assert.ok(failedEntry?.status === 'failed');
      assert.equal(failedEntry.error, singleFailure);
      assert.deepEqual(result.counts, {
        written: 2,
        unchanged: 0,
        failed: 1,
        missing: 0,
        skipped: 0,
      });
    },
  );
});

test('Snapshots run: GraphQL-ошибка одиночного id — сразу failed', async () => {
  const failure = graphqlFailure();
  await withRun(
    {
      behavior: () => {
        throw failure;
      },
    },
    async ({ run }) => {
      const result = await run([5]);
      const failedEntry = result.entries[0];
      assert.ok(failedEntry?.status === 'failed');
      assert.equal(failedEntry.error, failure);
    },
  );
});

test('Snapshots run: отмена при повторе по одному id — манифест дозаписан, отклонение reason', async () => {
  const chunkFailure = graphqlFailure();
  const reason = new Error('cancelled during single retry');
  const controller = new AbortController();
  const items = [animeCard(1), animeCard(2), animeCard(3)];
  const respond = respondWithItems(items);
  await withRun(
    {
      behavior: (request, index) => {
        if (index === 0) {
          throw chunkFailure;
        }
        if (index === 2) {
          controller.abort(reason);
        }
        return respond(request);
      },
    },
    async ({ run, manifestPath }) => {
      await assert.rejects(
        run([1, 2, 3], { signal: controller.signal }),
        (error: unknown) => error === reason,
      );
      const manifest = readManifestFile(manifestPath);
      assert.equal(manifest.count, 1);
      assert.deepEqual(
        manifest.entries.map((entry) => entry.id),
        [1],
      );
    },
  );
});

test('Snapshots run: закрытие клиента при повторе по одному id — отклонение исходной ошибкой', async () => {
  const chunkFailure = graphqlFailure();
  const closed = new ShikimoriClientClosedError();
  const items = [animeCard(1), animeCard(2), animeCard(3)];
  const respond = respondWithItems(items);
  await withRun(
    {
      behavior: (request, index) => {
        if (index === 0) {
          throw chunkFailure;
        }
        if (index === 2) {
          throw closed;
        }
        return respond(request);
      },
    },
    async ({ run, manifestPath }) => {
      await assert.rejects(run([1, 2, 3]), (error: unknown) => error === closed);
      const manifest = readManifestFile(manifestPath);
      assert.equal(manifest.count, 1);
      assert.deepEqual(
        manifest.entries.map((entry) => entry.id),
        [1],
      );
    },
  );
});

test('Snapshots run: три страйка подряд — остальные skipped, манифест записан', async () => {
  const failure = networkFailure();
  const ids = Array.from({ length: 35 }, (_, index) => index + 1);
  const progress: AnimeSnapshotProgress[] = [];
  await withRun(
    {
      behavior: () => {
        throw failure;
      },
    },
    async ({ run, manifestPath }) => {
      const result = await run(ids, { onProgress: (event) => progress.push(event) });
      assert.deepEqual(
        result.entries.slice(0, 30).map((entry) => entry.status),
        Array.from({ length: 30 }, () => 'failed'),
      );
      assert.deepEqual(
        result.entries.slice(30).map((entry) => entry.status),
        Array.from({ length: 5 }, () => 'skipped'),
      );
      assert.equal(result.stoppedEarly, true);
      assert.deepEqual(result.counts, {
        written: 0,
        unchanged: 0,
        failed: 30,
        missing: 0,
        skipped: 5,
      });
      assert.equal(readManifestFile(manifestPath).count, 0);
      assert.equal(progress.at(-1)?.done, 35);
      assert.equal(progress.at(-1)?.total, 35);
    },
  );
});

test('Snapshots run: отмена после первого чанка — манифест дозаписан, отклонение reason', async () => {
  const ids = Array.from({ length: 20 }, (_, index) => index + 1);
  const items = ids.map((id) => animeCard(id));
  const reason = new Error('cancelled after first chunk');
  const controller = new AbortController();
  await withRun(
    { behavior: respondWithItems(items) },
    async ({ run, snapshotsDir, manifestPath }) => {
      await assert.rejects(
        run(ids, {
          signal: controller.signal,
          onProgress: (event) => {
            if (event.done === 10) {
              controller.abort(reason);
            }
          },
        }),
        (error: unknown) => error === reason,
      );
      const manifest = readManifestFile(manifestPath);
      assert.equal(manifest.count, 10);
      assert.equal(manifest.generatedAt, FETCHED_AT_1);
      await waitFor(
        () => !readdirSync(snapshotsDir).some((name) => name.endsWith('.tmp')),
        'temp files are still listed after cancellation',
      );
      assert.deepEqual(
        readdirSync(snapshotsDir).filter((name) => name.endsWith('.tmp')),
        [],
      );
    },
  );
});

test('Snapshots run: отмена во время вычитки async-источника — reason, ноль вызовов порта ФС', async () => {
  const reason = new Error('cancelled during id collection');
  const controller = new AbortController();
  await withRun(
    { behavior: respondWithItems([animeCard(1), animeCard(2)]) },
    async ({ run, requests, fsCalls }) => {
      async function* abortingIds(): AsyncGenerator<number> {
        yield 1;
        controller.abort(reason);
        await Promise.resolve();
        yield 2;
      }
      await assert.rejects(
        run(abortingIds(), { signal: controller.signal }),
        (error: unknown) => error === reason,
      );
      assert.equal(requests.length, 0);
      assert.equal(fsCalls.length, 0);

      // уже отменённый сигнал: отклонение до любого обращения к ФС
      const early = new AbortController();
      const earlyReason = new Error('cancelled before start');
      early.abort(earlyReason);
      await assert.rejects(
        run([1], { signal: early.signal }),
        (error: unknown) => error === earlyReason,
      );
      assert.equal(fsCalls.length, 0);
    },
  );
});

test('Snapshots run: отмена при сбое записи манифеста — отклонение reason, сбой проглочен', async () => {
  const ids = Array.from({ length: 20 }, (_, index) => index + 1);
  const items = ids.map((id) => animeCard(id));
  const reason = new Error('cancelled mid-run');
  const manifestFailure = new Error('av holds the manifest');
  const controller = new AbortController();
  await withRun(
    {
      behavior: respondWithItems(items),
      inject: (method, path) =>
        method === 'writeAtomic' && path.endsWith('manifest.json') ? manifestFailure : undefined,
    },
    async ({ run, snapshotsDir }) => {
      await assert.rejects(
        run(ids, {
          signal: controller.signal,
          onProgress: (event) => {
            if (event.done === 10) {
              controller.abort(reason);
            }
          },
        }),
        (error: unknown) => error === reason,
      );
      assert.ok(!readdirSync(snapshotsDir).includes('manifest.json'));
      assert.ok(readdirSync(snapshotsDir).includes('1.shiki'));
    },
  );
});

test('Snapshots run: отмена во время записи файла — без события failed, отклонение reason', async () => {
  const items = [animeCard(1), animeCard(2), animeCard(3)];
  const reason = new Error('cancelled during write');
  const writeFailure = new Error('write interrupted by abort');
  const controller = new AbortController();
  const progress: AnimeSnapshotProgress[] = [];
  await withRun(
    {
      behavior: respondWithItems(items),
      inject: (method, path) => {
        if (method === 'writeAtomic' && path.endsWith('2.shiki')) {
          controller.abort(reason);
          return writeFailure;
        }
        return undefined;
      },
    },
    async ({ run, manifestPath }) => {
      await assert.rejects(
        run([1, 2, 3], {
          signal: controller.signal,
          onProgress: (event) => progress.push(event),
        }),
        (error: unknown) => error === reason,
      );
      assert.deepEqual(
        progress.map((event) => event.id),
        [1],
      );
      assert.ok(progress.every((event) => event.status !== 'failed'));
      assert.equal(readManifestFile(manifestPath).count, 1);
    },
  );
});

test('Snapshots run: закрытие клиента — отклонение исходной ошибкой после дозаписи манифеста', async () => {
  const ids = Array.from({ length: 20 }, (_, index) => index + 1);
  const items = ids.map((id) => animeCard(id));
  const respond = respondWithItems(items);
  const closed = new ShikimoriClientClosedError();
  await withRun(
    {
      behavior: (request, index) => {
        if (index === 1) {
          throw closed;
        }
        return respond(request);
      },
    },
    async ({ run, manifestPath }) => {
      await assert.rejects(run(ids), (error: unknown) => error === closed);
      assert.equal(readManifestFile(manifestPath).count, 10);
    },
  );
});

test('Snapshots run: слияние манифеста — прежние записи сохранены, failed и missing не обновляются', async () => {
  const items = [animeCard(1), animeCard(2), animeCard(4)];
  const chunkFailure = graphqlFailure();
  const singleFailure = networkFailure();
  const mode = { failChunk: false, changeItem2: false };
  const respond = respondWithItems(items);
  await withRun(
    {
      behavior: (request) => {
        if (mode.failChunk && request.ids.length > 1) {
          throw chunkFailure;
        }
        if (mode.failChunk && request.ids.length === 1 && request.ids[0] === '1') {
          throw singleFailure;
        }
        if (mode.changeItem2) {
          const changed = items.map((item) =>
            item['id'] === '2' ? { ...item, name: 'Changed' } : item,
          );
          return respondWithItems(changed)(request);
        }
        return respond(request);
      },
    },
    async ({ run, snapshotsDir, manifestPath, timers }) => {
      await run([1, 2, 4]);
      const before = readManifestFile(manifestPath);
      assert.deepEqual(
        before.entries.map((entry) => entry.id),
        [1, 2, 4],
      );

      timers.tick(60_000);
      mode.failChunk = true;
      mode.changeItem2 = true;
      const second = await run([1, 2, 3]);
      assert.deepEqual(
        second.entries.map((entry) => entry.status),
        ['failed', 'written', 'missing'],
      );

      const after = readManifestFile(manifestPath);
      assert.deepEqual(
        after.entries.map((entry) => entry.id),
        [1, 2, 4],
      );
      // прежние fetchedAt у нетронутых, новые — у перезаписанного
      assert.equal(after.entries[0]?.fetchedAt, FETCHED_AT_1);
      assert.equal(after.entries[1]?.fetchedAt, FETCHED_AT_2);
      assert.equal(after.entries[2]?.fetchedAt, FETCHED_AT_1);
      const rewritten = after.entries[1];
      assert.ok(rewritten !== undefined);
      assert.equal(
        manifestEntryText(rewritten, snapshotsDir),
        snapshotText(2, { ...animeCard(2), name: 'Changed' }, 'details', FETCHED_AT_2),
      );
      assert.equal(after.generatedAt, FETCHED_AT_2);
    },
  );
});

test('Snapshots run: битый манифест — manifest_corrupt до запросов, файл не тронут', async () => {
  const items = [animeCard(1)];
  await withRun(
    { behavior: respondWithItems(items) },
    async ({ run, snapshotsDir, manifestPath, requests, fsCalls }) => {
      mkdirSync(snapshotsDir, { recursive: true });
      writeFileSync(manifestPath, 'not json at all');
      await assert.rejects(run([1]), (error: unknown) => {
        assert.ok(error instanceof ShikimoriSnapshotError);
        assert.equal(error.kind, 'manifest_corrupt');
        assert.equal(error.path, manifestPath);
        return true;
      });
      assert.equal(requests.length, 0);
      assert.equal(readFileSync(manifestPath, 'utf8'), 'not json at all');
      assert.ok(fsCalls.every((call) => !call.startsWith('writeAtomic')));
    },
  );
});

test('Snapshots run: чужая версия манифеста — manifest_unsupported', async () => {
  const items = [animeCard(1)];
  await withRun(
    { behavior: respondWithItems(items) },
    async ({ run, snapshotsDir, manifestPath, requests }) => {
      mkdirSync(snapshotsDir, { recursive: true });
      const manifest = JSON.parse(
        serializeManifest(
          createManifest({
            generatedAt: FETCHED_AT_1,
            generator: `shikimori-client/${version}`,
            projection: 'details',
            entries: [],
          }),
        ),
      ) as Record<string, unknown>;
      manifest['formatVersion'] = 2;
      writeFileSync(manifestPath, `${JSON.stringify(manifest)}\n`);
      await assert.rejects(run([1]), (error: unknown) => {
        assert.ok(error instanceof ShikimoriSnapshotError);
        assert.equal(error.kind, 'manifest_unsupported');
        return true;
      });
      assert.equal(requests.length, 0);
    },
  );
});

test('Snapshots run: проекция манифеста другая — projection_mismatch', async () => {
  const items = [animeCard(1)];
  await withRun(
    { behavior: respondWithItems(items) },
    async ({ run, snapshotsDir, manifestPath, requests }) => {
      mkdirSync(snapshotsDir, { recursive: true });
      writeFileSync(
        manifestPath,
        serializeManifest(
          createManifest({
            generatedAt: FETCHED_AT_1,
            generator: `shikimori-client/${version}`,
            projection: 'card',
            entries: [],
          }),
        ),
      );
      await assert.rejects(run([1]), (error: unknown) => {
        assert.ok(error instanceof ShikimoriSnapshotError);
        assert.equal(error.kind, 'projection_mismatch');
        return true;
      });
      assert.equal(requests.length, 0);
    },
  );
});

test('Snapshots run: несовпадение проекций details и characters — projection_mismatch в обе стороны', async () => {
  const items = [animeCharactersItem(1)];
  await withRun(
    { behavior: respondWithItems(items) },
    async ({ run, snapshotsDir, manifestPath, requests }) => {
      mkdirSync(snapshotsDir, { recursive: true });
      writeFileSync(
        manifestPath,
        serializeManifest(
          createManifest({
            generatedAt: FETCHED_AT_1,
            generator: `shikimori-client/${version}`,
            projection: 'details',
            entries: [],
          }),
        ),
      );
      await assert.rejects(run([1], { projection: 'characters' }), (error: unknown) => {
        assert.ok(error instanceof ShikimoriSnapshotError);
        assert.equal(error.kind, 'projection_mismatch');
        return true;
      });
      assert.equal(requests.length, 0);

      writeFileSync(
        manifestPath,
        serializeManifest(
          createManifest({
            generatedAt: FETCHED_AT_1,
            generator: `shikimori-client/${version}`,
            projection: 'characters',
            entries: [],
          }),
        ),
      );
      await assert.rejects(run([1], { projection: 'details' }), (error: unknown) => {
        assert.ok(error instanceof ShikimoriSnapshotError);
        assert.equal(error.kind, 'projection_mismatch');
        return true;
      });
      assert.equal(requests.length, 0);
    },
  );
});

test('Snapshots run: папка без манифеста с образцом characters — прогон characters проходит', async () => {
  const items = [animeCharactersItem(3), animeCharactersItem(7)];
  const pastFetchedAt = '2026-12-25T00:00:00.000Z';
  await withRun(
    { behavior: respondWithItems(items) },
    async ({ run, snapshotsDir, manifestPath }) => {
      mkdirSync(snapshotsDir, { recursive: true });
      writeFileSync(
        join(snapshotsDir, '3.shiki'),
        snapshotText(3, animeCharactersItem(3), 'characters', pastFetchedAt),
      );
      const result = await run([3, 7], { projection: 'characters' });
      assert.equal(result.projection, 'characters');
      assert.deepEqual(
        result.entries.map((entry) => entry.status),
        ['unchanged', 'written'],
      );
      assert.equal(readManifestFile(manifestPath).projection, 'characters');
      assert.equal(
        readFileSync(join(snapshotsDir, '7.shiki'), 'utf8'),
        snapshotText(7, items[1] as Record<string, unknown>, 'characters'),
      );
    },
  );
});

test('Snapshots run: папка без манифеста с образцом неизвестной проекции — manifest_unsupported до запросов', async () => {
  const items = [animeCard(3)];
  const pastFetchedAt = '2026-12-25T00:00:00.000Z';
  await withRun({ behavior: respondWithItems(items) }, async ({ run, snapshotsDir, requests }) => {
    mkdirSync(snapshotsDir, { recursive: true });
    const planted = Buffer.from(
      serializeSnapshot({
        format: ANIME_SNAPSHOT_FORMAT,
        formatVersion: ANIME_SNAPSHOT_FORMAT_VERSION,
        id: 3,
        projection: 'staff' as unknown as AnimeProjection,
        fetchedAt: pastFetchedAt,
        data: { id: '3', name: 'Staff' },
      }),
    );
    const samplePath = join(snapshotsDir, '3.shiki');
    writeFileSync(samplePath, planted);
    await assert.rejects(run([3]), (error: unknown) => {
      assert.ok(error instanceof ShikimoriSnapshotError);
      assert.equal(error.kind, 'manifest_unsupported');
      assert.equal(error.path, samplePath);
      return true;
    });
    assert.equal(requests.length, 0);
    assert.equal(readFileSync(samplePath).compare(planted), 0);
  });
});

test('Snapshots run: образец с чужой проекцией — projection_mismatch; sample — младший id', async () => {
  const items = [animeCard(1)];
  await withRun({ behavior: respondWithItems(items) }, async ({ run, snapshotsDir, requests }) => {
    mkdirSync(snapshotsDir, { recursive: true });
    // 7.shiki — details, 3.shiki — card: образцом объявляет себя младший id
    writeFileSync(join(snapshotsDir, '7.shiki'), snapshotText(7, animeCard(7), 'details'));
    writeFileSync(join(snapshotsDir, '3.shiki'), snapshotText(3, animeCard(3), 'card'));
    await assert.rejects(run([1]), (error: unknown) => {
      assert.ok(error instanceof ShikimoriSnapshotError);
      assert.equal(error.kind, 'projection_mismatch');
      assert.equal(error.path, resolve(snapshotsDir));
      return true;
    });
    assert.equal(requests.length, 0);
  });
});

test('Snapshots run: образец чужой версии — manifest_unsupported; битый образец перезаписывается', async () => {
  const items = [animeCard(3), animeCard(7)];
  const pastFetchedAt = '2026-12-25T00:00:00.000Z';
  await withRun({ behavior: respondWithItems(items) }, async ({ run, snapshotsDir, requests }) => {
    mkdirSync(snapshotsDir, { recursive: true });
    writeFileSync(
      join(snapshotsDir, '3.shiki'),
      serializeSnapshot({
        format: ANIME_SNAPSHOT_FORMAT,
        formatVersion: ANIME_SNAPSHOT_FORMAT_VERSION + 1,
        id: 3,
        projection: 'card',
        fetchedAt: pastFetchedAt,
        data: animeCard(3),
      }),
    );
    writeFileSync(join(snapshotsDir, '7.shiki'), 'broken beyond repair\n');
    await assert.rejects(run([3]), (error: unknown) => {
      assert.ok(error instanceof ShikimoriSnapshotError);
      assert.equal(error.kind, 'manifest_unsupported');
      return true;
    });
    assert.equal(requests.length, 0);

    // без неподдерживаемого образца битый файл — чужой: прогон идёт и переписывает его
    writeFileSync(
      join(snapshotsDir, '3.shiki'),
      serializeSnapshot({
        format: ANIME_SNAPSHOT_FORMAT,
        formatVersion: ANIME_SNAPSHOT_FORMAT_VERSION,
        id: 3,
        projection: 'details',
        fetchedAt: pastFetchedAt,
        data: { ...animeCard(3), name: 'Old name' },
      }),
    );
    const result = await run([3, 7]);
    assert.deepEqual(
      result.entries.map((entry) => entry.status),
      ['written', 'written'],
    );
    assert.equal(
      readFileSync(join(snapshotsDir, '7.shiki'), 'utf8'),
      snapshotText(7, items[1] as Record<string, unknown>),
    );
  });
});

test('Snapshots run: битый образец — единственный файл папки без манифеста, ограничений нет', async () => {
  const items = [animeCard(7)];
  await withRun(
    { behavior: respondWithItems(items) },
    async ({ run, snapshotsDir, manifestPath }) => {
      mkdirSync(snapshotsDir, { recursive: true });
      writeFileSync(join(snapshotsDir, '7.shiki'), 'broken beyond repair\n');
      const result = await run([7]);
      assert.deepEqual(
        result.entries.map((entry) => entry.status),
        ['written'],
      );
      assert.equal(
        readFileSync(join(snapshotsDir, '7.shiki'), 'utf8'),
        snapshotText(7, items[0] as Record<string, unknown>),
      );
      const manifest = readManifestFile(manifestPath);
      assert.equal(manifest.projection, 'details');
      assert.deepEqual(
        manifest.entries.map((entry) => entry.file),
        ['7.shiki'],
      );
    },
  );
});

test('Snapshots run: образец исчез между readdir и чтением — прогон без ограничения проекции', async () => {
  const items = [animeCard(7)];
  await withRun(
    {
      behavior: respondWithItems(items),
      // образец удаляется на попытке чтения: readdir его видел, readFile даёт undefined
      inject: (method, path) => {
        if (method === 'readFile' && path.endsWith('7.shiki')) {
          rmSync(path, { force: true });
        }
        return undefined;
      },
    },
    async ({ run, snapshotsDir, manifestPath }) => {
      mkdirSync(snapshotsDir, { recursive: true });
      // валидный образец проекции card: будь он прочитан, прогон отвергся бы projection_mismatch
      writeFileSync(join(snapshotsDir, '7.shiki'), snapshotText(7, animeCard(7), 'card'));
      const result = await run([7]);
      assert.deepEqual(
        result.entries.map((entry) => entry.status),
        ['written'],
      );
      assert.equal(
        readFileSync(join(snapshotsDir, '7.shiki'), 'utf8'),
        snapshotText(7, items[0] as Record<string, unknown>),
      );
      assert.equal(readManifestFile(manifestPath).projection, 'details');
    },
  );
});

test('Snapshots run: dir — файл — io/mkdir; несуществующий путь с родителями создаётся', async () => {
  const items = [animeCard(1), animeCard(2)];
  await withRun({ behavior: respondWithItems(items) }, async ({ run, dir, requests }) => {
    const file = join(dir, 'not-a-dir');
    writeFileSync(file, 'occupied');
    await assert.rejects(run([1], undefined, file), (error: unknown) => {
      assert.ok(error instanceof ShikimoriSnapshotError);
      assert.equal(error.kind, 'io');
      assert.equal(error.operation, 'mkdir');
      return true;
    });
    assert.equal(requests.length, 0);

    const nested = join(dir, 'deep', 'nested');
    const result = await run([1, 2], undefined, nested);
    assert.deepEqual(
      result.entries.map((entry) => entry.status),
      ['written', 'written'],
    );
    assert.equal(result.dir, resolve(nested));
  });
});

test('Snapshots run: чужие файлы и чужие расширения не читаются и не трогаются', async () => {
  const items = [animeCard(1)];
  await withRun(
    { behavior: respondWithItems(items) },
    async ({ run, snapshotsDir, manifestPath, fsCalls }) => {
      mkdirSync(snapshotsDir, { recursive: true });
      const foreign: readonly [string, string][] = [
        ['notes.txt', 'keep me'],
        ['5114.json', '{}'],
        ['abc.shiki', 'not a snapshot name'],
        ['09.shiki', 'leading zero is not an id'],
        ['franchise-frieren.shiki', 'franchise file is not a title snapshot'],
      ];
      for (const [name, text] of foreign) {
        writeFileSync(join(snapshotsDir, name), text);
      }
      const result = await run([1]);
      assert.deepEqual(
        result.entries.map((entry) => entry.status),
        ['written'],
      );
      // читаются только манифест и цель записи; чужие файлы не открываются
      const reads = fsCalls.filter((call) => call.startsWith('readFile'));
      assert.equal(reads.length, 2);
      assert.ok(reads.every((call) => call.endsWith('manifest.json') || call.endsWith('1.shiki')));
      for (const [name, text] of foreign) {
        assert.equal(readFileSync(join(snapshotsDir, name), 'utf8'), text);
      }
      const manifest = readManifestFile(manifestPath);
      assert.deepEqual(
        manifest.entries.map((entry) => entry.file),
        ['1.shiki'],
      );
    },
  );
});

test('Snapshots run: ошибка записи одного файла — failed только у него', async () => {
  const items = [animeCard(1), animeCard(2), animeCard(3)];
  const failure = new Error('disk full');
  await withRun(
    {
      behavior: respondWithItems(items),
      inject: (method, path) =>
        method === 'writeAtomic' && path.endsWith('3.shiki') ? failure : undefined,
    },
    async ({ run, snapshotsDir, manifestPath }) => {
      const result = await run([1, 2, 3]);
      assert.deepEqual(
        result.entries.map((entry) => entry.status),
        ['written', 'written', 'failed'],
      );
      assert.equal(
        result.entries[2]?.status === 'failed' ? result.entries[2].error : undefined,
        failure,
      );
      assert.equal(readManifestFile(manifestPath).count, 2);
      assert.ok(!readdirSync(snapshotsDir).includes('3.shiki'));
    },
  );
});

test('Snapshots run: сбой чтения существующего снапшота — failed у него, файл не тронут', async () => {
  const items = [animeCard(1), animeCard(2), animeCard(3)];
  const failure = new ShikimoriSnapshotError({
    kind: 'io',
    operation: 'read',
    cause: new Error('av locked the file'),
  });
  await withRun(
    {
      behavior: respondWithItems(items),
      inject: (method, path) =>
        method === 'readFile' && path.endsWith('2.shiki') ? failure : undefined,
    },
    async ({ run, snapshotsDir, manifestPath }) => {
      mkdirSync(snapshotsDir, { recursive: true });
      // манифест объявляет папку: иначе 2.shiki читался бы как образец до прогона
      writeFileSync(
        manifestPath,
        serializeManifest(
          createManifest({
            generatedAt: FETCHED_AT_1,
            generator: `shikimori-client/${version}`,
            projection: 'details',
            entries: [],
          }),
        ),
      );
      const oldBytes = Buffer.from('previous run bytes');
      writeFileSync(join(snapshotsDir, '2.shiki'), oldBytes);
      const result = await run([1, 2, 3]);
      assert.deepEqual(
        result.entries.map((entry) => entry.status),
        ['written', 'failed', 'written'],
      );
      const failedEntry = result.entries[1];
      assert.ok(failedEntry?.status === 'failed');
      assert.equal(failedEntry.error, failure);
      assert.equal(readFileSync(join(snapshotsDir, '2.shiki')).compare(oldBytes), 0);
      assert.deepEqual(
        readManifestFile(manifestPath).entries.map((entry) => entry.id),
        [1, 3],
      );
    },
  );
});

test('Snapshots run: подложенный глубоко вложенный файл — перезаписан, прогон доходит до конца', async () => {
  const items = [animeCard(1), animeCard(2)];
  await withRun(
    { behavior: respondWithItems(items) },
    async ({ run, snapshotsDir, manifestPath, requests }) => {
      mkdirSync(snapshotsDir, { recursive: true });
      const planted = `{"format":"${ANIME_SNAPSHOT_FORMAT}","formatVersion":${ANIME_SNAPSHOT_FORMAT_VERSION},"id":1,"projection":"details","fetchedAt":"2026-06-01T00:00:00.000Z","data":${deepDataText(6000)}}\n`;
      writeFileSync(join(snapshotsDir, '1.shiki'), planted);
      const result = await run([2, 1]);
      assert.deepEqual(
        result.entries.map((entry) => entry.status),
        ['written', 'written'],
      );
      assert.equal(result.stoppedEarly, false);
      assert.deepEqual(result.counts, {
        written: 2,
        unchanged: 0,
        failed: 0,
        missing: 0,
        skipped: 0,
      });
      assert.equal(
        readFileSync(join(snapshotsDir, '1.shiki'), 'utf8'),
        snapshotText(1, items[0] as Record<string, unknown>),
      );
      const manifest = readManifestFile(manifestPath);
      assert.equal(manifest.count, 2);
      assert.deepEqual(
        manifest.entries.map((entry) => entry.id),
        [1, 2],
      );
      assert.equal(requests.length, 1);
    },
  );
});

test('Snapshots run: данные тайтла выше потолка размера — failed с format_limit/write, файл не записан', async () => {
  const items = [
    animeCard(1),
    animeCard(2, { payload: 'x'.repeat(65 * 1024 * 1024) }),
    animeCard(3),
  ];
  await withRun(
    { behavior: respondWithItems(items) },
    async ({ run, snapshotsDir, manifestPath }) => {
      const result = await run([1, 2, 3]);
      assert.deepEqual(
        result.entries.map((entry) => entry.status),
        ['written', 'failed', 'written'],
      );
      const failedEntry = result.entries[1];
      assert.ok(failedEntry?.status === 'failed');
      assert.ok(failedEntry.error instanceof ShikimoriSnapshotError);
      assert.equal(failedEntry.error.kind, 'format_limit');
      assert.equal(failedEntry.error.operation, 'write');
      assert.equal(failedEntry.error.path, resolve(join(snapshotsDir, '2.shiki')));
      assert.ok(!readdirSync(snapshotsDir).includes('2.shiki'));
      assert.deepEqual(
        readManifestFile(manifestPath).entries.map((entry) => entry.id),
        [1, 3],
      );
    },
  );
});

test('Snapshots run: граница потолка размера тайтла — ровно потолок written, +1 байт failed с format_limit/write', async () => {
  const exactCard = (id: number, targetBytes: number): Record<string, unknown> => {
    const base = animeCard(id, { payload: '' });
    const baseBytes = Buffer.byteLength(snapshotText(id, base), 'utf8');
    return animeCard(id, { payload: 'x'.repeat(targetBytes - baseBytes) });
  };
  const atLimit = exactCard(1, ANIME_SNAPSHOT_FILE_MAX_BYTES);
  const overLimit = exactCard(2, ANIME_SNAPSHOT_FILE_MAX_BYTES + 1);
  assert.equal(Buffer.byteLength(snapshotText(1, atLimit), 'utf8'), ANIME_SNAPSHOT_FILE_MAX_BYTES);
  assert.equal(
    Buffer.byteLength(snapshotText(2, overLimit), 'utf8'),
    ANIME_SNAPSHOT_FILE_MAX_BYTES + 1,
  );

  await withRun(
    { behavior: respondWithItems([atLimit, overLimit]) },
    async ({ run, snapshotsDir, manifestPath }) => {
      const result = await run([1, 2]);
      assert.deepEqual(
        result.entries.map((entry) => entry.status),
        ['written', 'failed'],
      );
      const writtenEntry = result.entries[0];
      assert.ok(writtenEntry?.status === 'written');
      assert.equal(writtenEntry.bytes, ANIME_SNAPSHOT_FILE_MAX_BYTES);
      assert.equal(statSync(join(snapshotsDir, '1.shiki')).size, ANIME_SNAPSHOT_FILE_MAX_BYTES);

      const failedEntry = result.entries[1];
      assert.ok(failedEntry?.status === 'failed');
      assert.ok(failedEntry.error instanceof ShikimoriSnapshotError);
      assert.equal(failedEntry.error.kind, 'format_limit');
      assert.equal(failedEntry.error.operation, 'write');
      assert.equal(failedEntry.error.path, resolve(join(snapshotsDir, '2.shiki')));
      assert.ok(!readdirSync(snapshotsDir).includes('2.shiki'));
      assert.deepEqual(
        readManifestFile(manifestPath).entries.map((entry) => entry.id),
        [1],
      );
    },
  );
});

test('Snapshots run: глубоко вложенный ответ сервера — id failed с format_limit, соседи обработаны', async () => {
  const items = [animeCard(1), animeCard(2, { deep: nestedObjects(100) }), animeCard(3)];
  await withRun(
    { behavior: respondWithItems(items) },
    async ({ run, snapshotsDir, manifestPath }) => {
      const result = await run([1, 2, 3]);
      assert.deepEqual(
        result.entries.map((entry) => entry.status),
        ['written', 'failed', 'written'],
      );
      const failedEntry = result.entries[1];
      assert.ok(failedEntry?.status === 'failed');
      assert.ok(failedEntry.error instanceof ShikimoriSnapshotError);
      assert.equal(failedEntry.error.kind, 'format_limit');
      assert.ok(!readdirSync(snapshotsDir).includes('2.shiki'));
      assert.deepEqual(
        readManifestFile(manifestPath).entries.map((entry) => entry.id),
        [1, 3],
      );
    },
  );
});

test('Snapshots run: существующий файл выше потолка размера — failed с format_limit, файл не тронут', async () => {
  const items = [animeCard(1), animeCard(2), animeCard(3)];
  const failure = new ShikimoriSnapshotError({
    kind: 'format_limit',
    operation: 'read',
    cause: new Error('file too large'),
  });
  await withRun(
    {
      behavior: respondWithItems(items),
      inject: (method, path) =>
        method === 'readFile' && path.endsWith('2.shiki') ? failure : undefined,
    },
    async ({ run, snapshotsDir, manifestPath }) => {
      mkdirSync(snapshotsDir, { recursive: true });
      // манифест объявляет папку: иначе 2.shiki читался бы как образец до прогона
      writeFileSync(
        manifestPath,
        serializeManifest(
          createManifest({
            generatedAt: FETCHED_AT_1,
            generator: `shikimori-client/${version}`,
            projection: 'details',
            entries: [],
          }),
        ),
      );
      const planted = Buffer.from(`{"padding":"${'x'.repeat(4096)}"}`);
      writeFileSync(join(snapshotsDir, '2.shiki'), planted);
      const result = await run([1, 2, 3]);
      assert.deepEqual(
        result.entries.map((entry) => entry.status),
        ['written', 'failed', 'written'],
      );
      const failedEntry = result.entries[1];
      assert.ok(failedEntry?.status === 'failed');
      assert.equal(failedEntry.error, failure);
      assert.equal(readFileSync(join(snapshotsDir, '2.shiki')).compare(planted), 0);
      assert.deepEqual(
        readManifestFile(manifestPath).entries.map((entry) => entry.id),
        [1, 3],
      );
    },
  );
});

test('Snapshots run: существующий файл чужой версии формата — failed с manifest_unsupported, файл не тронут', async () => {
  const items = [animeCard(1), animeCard(2), animeCard(3)];
  await withRun(
    { behavior: respondWithItems(items) },
    async ({ run, snapshotsDir, manifestPath }) => {
      mkdirSync(snapshotsDir, { recursive: true });
      writeFileSync(
        manifestPath,
        serializeManifest(
          createManifest({
            generatedAt: FETCHED_AT_1,
            generator: `shikimori-client/${version}`,
            projection: 'details',
            entries: [],
          }),
        ),
      );
      const planted = Buffer.from(
        serializeSnapshot({
          format: ANIME_SNAPSHOT_FORMAT,
          formatVersion: 99,
          id: 2,
          projection: 'details',
          fetchedAt: FETCHED_AT_1,
          data: { id: '2', future: true },
        }),
      );
      writeFileSync(join(snapshotsDir, '2.shiki'), planted);
      const result = await run([1, 2, 3]);
      assert.deepEqual(
        result.entries.map((entry) => entry.status),
        ['written', 'failed', 'written'],
      );
      const failedEntry = result.entries[1];
      assert.ok(failedEntry?.status === 'failed');
      assert.ok(failedEntry.error instanceof ShikimoriSnapshotError);
      assert.equal(failedEntry.error.kind, 'manifest_unsupported');
      assert.equal(failedEntry.error.path, join(snapshotsDir, '2.shiki'));
      assert.equal(readFileSync(join(snapshotsDir, '2.shiki')).compare(planted), 0);
      assert.deepEqual(
        readManifestFile(manifestPath).entries.map((entry) => entry.id),
        [1, 3],
      );
    },
  );
});

test('Snapshots run: существующий файл неизвестной проекции — failed с manifest_unsupported, файл не тронут', async () => {
  const items = [animeCard(1), animeCard(2), animeCard(3)];
  await withRun(
    { behavior: respondWithItems(items) },
    async ({ run, snapshotsDir, manifestPath }) => {
      mkdirSync(snapshotsDir, { recursive: true });
      writeFileSync(
        manifestPath,
        serializeManifest(
          createManifest({
            generatedAt: FETCHED_AT_1,
            generator: `shikimori-client/${version}`,
            projection: 'details',
            entries: [],
          }),
        ),
      );
      const planted = Buffer.from(
        serializeSnapshot({
          format: ANIME_SNAPSHOT_FORMAT,
          formatVersion: ANIME_SNAPSHOT_FORMAT_VERSION,
          id: 2,
          projection: 'staff' as unknown as AnimeProjection,
          fetchedAt: FETCHED_AT_1,
          data: { id: '2', name: 'Staff' },
        }),
      );
      writeFileSync(join(snapshotsDir, '2.shiki'), planted);
      const result = await run([1, 2, 3]);
      assert.deepEqual(
        result.entries.map((entry) => entry.status),
        ['written', 'failed', 'written'],
      );
      const failedEntry = result.entries[1];
      assert.ok(failedEntry?.status === 'failed');
      assert.ok(failedEntry.error instanceof ShikimoriSnapshotError);
      assert.equal(failedEntry.error.kind, 'manifest_unsupported');
      assert.equal(failedEntry.error.path, join(snapshotsDir, '2.shiki'));
      assert.equal(readFileSync(join(snapshotsDir, '2.shiki')).compare(planted), 0);
      assert.deepEqual(
        readManifestFile(manifestPath).entries.map((entry) => entry.id),
        [1, 3],
      );
    },
  );
});

test('Snapshots run: разреженный манифест выше потолка — format_limit до запросов, файл не тронут', async () => {
  const sparseBytes = 65 * 1024 * 1024;
  await withRun(
    { behavior: respondWithItems([animeCard(1)]) },
    async ({ run, requests, snapshotsDir, manifestPath }) => {
      mkdirSync(snapshotsDir, { recursive: true });
      writeFileSync(manifestPath, '');
      truncateSync(manifestPath, sparseBytes);
      await assert.rejects(run([1]), (error: unknown) => {
        assert.ok(error instanceof ShikimoriSnapshotError);
        assert.equal(error.kind, 'format_limit');
        assert.equal(error.operation, 'read');
        assert.equal(error.path, resolve(manifestPath));
        return true;
      });
      assert.equal(requests.length, 0);
      assert.equal(statSync(manifestPath).size, sparseBytes);

      const direct = createNodeFs(new ManualTimers());
      await assert.rejects(direct.readFile(manifestPath), (error: unknown) => {
        assert.ok(error instanceof ShikimoriSnapshotError);
        assert.equal(error.kind, 'format_limit');
        assert.equal(error.operation, 'read');
        return true;
      });
      assert.equal(statSync(manifestPath).size, sparseBytes);
    },
  );
});

test('Snapshots run: посторонняя ошибка в середине прогона — манифест дозаписан, отклонение исходной ошибкой', async () => {
  const items = [animeCard(1), animeCard(2), animeCard(3)];
  const boom = new Error('logger exploded');
  const logger: ShikimoriLogger = {
    error: () => {
      throw boom;
    },
  };
  await withRun(
    { behavior: respondWithItems(items), logger },
    async ({ run, snapshotsDir, manifestPath }) => {
      await assert.rejects(
        run([1, 2, 3], {
          onProgress: () => {
            throw new Error('listener boom');
          },
        }),
        (error: unknown) => error === boom,
      );
      const manifest = readManifestFile(manifestPath);
      assert.equal(manifest.count, 1);
      assert.deepEqual(
        manifest.entries.map((entry) => entry.id),
        [1],
      );
      assert.ok(readdirSync(snapshotsDir).includes('1.shiki'));
    },
  );
});

test('Snapshots run: onProgress — последовательность done/total; исключение слушателя проглатывается и логируется', async () => {
  const items = [animeCard(1), animeCard(2)];
  const events: AnimeSnapshotProgress[] = [];
  const logged: string[] = [];
  const logger: ShikimoriLogger = {
    error: (message) => {
      logged.push(message);
    },
  };
  await withRun(
    {
      behavior: respondWithItems(items),
      logger,
    },
    async ({ run }) => {
      const result = await run([1, 2], {
        onProgress: (event) => {
          events.push(event);
          throw new Error('listener boom');
        },
      });
      assert.deepEqual(
        result.entries.map((entry) => entry.status),
        ['written', 'written'],
      );
      assert.deepEqual(events, [
        { id: 1, status: 'written', done: 1, total: 2 },
        { id: 2, status: 'written', done: 2, total: 2 },
      ]);
      assert.deepEqual(logged, [
        'snapshot onProgress listener failed',
        'snapshot onProgress listener failed',
      ]);
    },
  );
});

test('Snapshots run: ошибки аргументов — отклонение до любого вызова порта и Requester', async () => {
  const items = [animeCard(1)];
  await withRun({ behavior: respondWithItems(items) }, async ({ run, requests, fsCalls }) => {
    const bad: readonly [string, () => Promise<unknown>][] = [
      ['источник — число', () => run(42 as unknown as AnimeIdSource)],
      ['источник без итератора', () => run({} as unknown as AnimeIdSource)],
      ['пустой источник', () => run([])],
      ['options — null', () => run([1], null)],
      ['dir — пустая строка', () => run([1], { dir: '' })],
      ['dir с нулевым байтом', () => run([1], { dir: 'a\0b' })],
      [
        'чужая проекция',
        () => run([1], { projection: 'tv' as unknown as AnimeSnapshotOptions['projection'] }),
      ],
      [
        'чужой приоритет',
        () => run([1], { priority: 'urgent' as unknown as AnimeSnapshotOptions['priority'] }),
      ],
      ['signal — строка', () => run([1], { signal: 'nope' as unknown as AbortSignal })],
      [
        'onProgress — число',
        () => run([1], { onProgress: 5 as unknown as AnimeSnapshotOptions['onProgress'] }),
      ],
      ['archive — false', () => run([1], { archive: false as never })],
      ['archive — пустая строка', () => run([1], { archive: '' })],
      ['archive — число', () => run([1], { archive: 5 as never })],
    ];
    for (const [name, attempt] of bad) {
      await assert.rejects(attempt(), ShikimoriArgumentError, name);
    }
    assert.equal(requests.length, 0);
    assert.equal(fsCalls.length, 0);
  });
});

test('Snapshots run: ошибка записи манифеста — io/write, файлы снапшотов целы', async () => {
  const items = [animeCard(1), animeCard(2)];
  const raw = new Error('av holds the manifest');
  await withRun(
    {
      behavior: respondWithItems(items),
      inject: (method, path) =>
        method === 'writeAtomic' && path.endsWith('manifest.json') ? raw : undefined,
    },
    async ({ run, snapshotsDir, manifestPath }) => {
      await assert.rejects(run([1, 2]), (error: unknown) => {
        assert.ok(error instanceof ShikimoriSnapshotError);
        assert.equal(error.kind, 'io');
        assert.equal(error.operation, 'write');
        assert.equal(error.path, manifestPath);
        return true;
      });
      // файлы прогона целы, манифеста нет
      assert.equal(
        readFileSync(join(snapshotsDir, '1.shiki'), 'utf8'),
        snapshotText(1, items[0] as Record<string, unknown>),
      );
      assert.equal(
        readFileSync(join(snapshotsDir, '2.shiki'), 'utf8'),
        snapshotText(2, items[1] as Record<string, unknown>),
      );
      assert.ok(!readdirSync(snapshotsDir).includes('manifest.json'));
    },
  );
});

test('Snapshots run: ошибка порта манифеста уже ShikimoriSnapshotError — пробрасывается как есть', async () => {
  const items = [animeCard(1)];
  const failure = new ShikimoriSnapshotError({
    kind: 'io',
    operation: 'write',
    cause: new Error('io'),
  });
  await withRun(
    {
      behavior: respondWithItems(items),
      inject: (method, path) =>
        method === 'writeAtomic' && path.endsWith('manifest.json') ? failure : undefined,
    },
    async ({ run }) => {
      await assert.rejects(run([1]), (error: unknown) => error === failure);
    },
  );
});

test('Snapshots run: archive true — архив <dir>.tar.gz рядом, manifest.json первой записью', async () => {
  const ids = [1, 2, 3];
  const items = ids.map((id) => animeCard(id));
  const byId = new Map(items.map((item) => [Number(item['id']), item]));
  await withRun({ behavior: respondWithItems(items) }, async ({ run, dir, snapshotsDir }) => {
    const result = await run(ids, { archive: true });
    const archivePath = join(dir, 'snapshots.tar.gz');
    assert.ok(result.archive !== undefined);
    assert.equal(result.archive.path, resolve(archivePath));
    assert.equal(result.archive.entries, 4);
    assert.equal(result.archive.bytes, statSync(archivePath).size);
    const entries = readTar(gunzipSync(await readFile(archivePath)));
    assert.deepEqual(
      entries.map((entry) => entry.name),
      ['manifest.json', '1.shiki', '2.shiki', '3.shiki'],
    );
    for (const entry of entries.slice(1)) {
      const expected = snapshotText(
        Number(entry.name.slice(0, -'.shiki'.length)),
        byId.get(Number(entry.name.slice(0, -'.shiki'.length))) as Record<string, unknown>,
      );
      assert.equal(entry.data.toString('utf8'), expected);
    }
    // файлы снапшотов и манифест остались на диске
    assert.ok(readdirSync(snapshotsDir).includes('manifest.json'));
    assert.ok(readdirSync(snapshotsDir).includes('2.shiki'));
  });
});

test('Snapshots run: archive строкой — архив по явному пути', async () => {
  const items = [animeCard(1)];
  await withRun({ behavior: respondWithItems(items) }, async ({ run, dir }) => {
    const custom = join(dir, 'custom-name.tar.gz');
    const result = await run([1], { archive: custom });
    assert.ok(result.archive !== undefined);
    assert.equal(result.archive.path, resolve(custom));
    const entries = readTar(gunzipSync(await readFile(custom)));
    assert.deepEqual(
      entries.map((entry) => entry.name),
      ['manifest.json', '1.shiki'],
    );
  });
});

test('Snapshots run: archive true при dir — корне ФС — ошибка аргумента до I/O', async () => {
  const items = [animeCard(1)];
  await withRun({ behavior: respondWithItems(items) }, async ({ run, requests, fsCalls }) => {
    await assert.rejects(run([1], { dir: sep, archive: true }), ShikimoriArgumentError);
    assert.equal(requests.length, 0);
    assert.equal(fsCalls.length, 0);
  });
});

test('Snapshots run: ошибка архивации — отклонение, файлы и манифест целы', async () => {
  const items = [animeCard(1), animeCard(2)];
  const failure = new Error('no descriptor left');
  await withRun(
    {
      behavior: respondWithItems(items),
      inject: (method) => (method === 'createFile' ? failure : undefined),
    },
    async ({ run, snapshotsDir, manifestPath, dir }) => {
      await assert.rejects(run([1, 2], { archive: true }), (error: unknown) => {
        assert.ok(error instanceof ShikimoriSnapshotError);
        assert.equal(error.kind, 'io');
        assert.equal(error.operation, 'archive');
        return true;
      });
      assert.equal(
        readFileSync(join(snapshotsDir, '1.shiki'), 'utf8'),
        snapshotText(1, items[0] as Record<string, unknown>),
      );
      assert.equal(readManifestFile(manifestPath).count, 2);
      assert.ok(!readdirSync(dir).includes('snapshots.tar.gz'));
    },
  );
});

test('Snapshots run: на пути отмены архив не собирается', async () => {
  const ids = Array.from({ length: 20 }, (_, index) => index + 1);
  const items = ids.map((id) => animeCard(id));
  const reason = new Error('cancelled before archive');
  const controller = new AbortController();
  await withRun({ behavior: respondWithItems(items) }, async ({ run, dir, manifestPath }) => {
    await assert.rejects(
      run(ids, {
        archive: true,
        signal: controller.signal,
        onProgress: (event) => {
          if (event.done === 10) {
            controller.abort(reason);
          }
        },
      }),
      (error: unknown) => error === reason,
    );
    assert.equal(readManifestFile(manifestPath).count, 10);
    assert.ok(!readdirSync(dir).includes('snapshots.tar.gz'));
    await waitFor(
      () => !readdirSync(dir).some((name) => name.endsWith('.tmp')),
      'temp files are still listed after cancellation',
    );
    assert.deepEqual(
      readdirSync(dir).filter((name) => name.endsWith('.tar.gz') || name.endsWith('.tmp')),
      [],
    );
  });
});
