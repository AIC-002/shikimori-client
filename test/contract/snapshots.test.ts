// Контрактные сценарии подгруппы snapshots: реальный клиент против дубля сервера.
// Время — шов Timers: одни ManualTimers у планировщика клиента и у фабрики
// снапшотов (создание файлов и fetchedAt).

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { gunzipSync } from 'node:zlib';
import { join } from 'node:path';

import { ShikimoriClient } from '../../src/client.ts';
import { noopLogger } from '../../src/observability.ts';
import { animesOrderedById } from '../../src/public/operations.ts';
import { ShikimoriScheduler } from '../../src/scheduler/scheduler.ts';
import { createBoundSnapshots } from '../../src/snapshots/client.ts';
import { serializeFranchiseSnapshot, serializeSnapshot } from '../../src/snapshots/format.ts';
import { parseManifest } from '../../src/snapshots/manifest.ts';
import type { FranchiseSnapshotEnvelope, ShikimoriSnapshots } from '../../src/snapshots/types.ts';
import { ManualTimers, settleByManualTicks, tickUntil } from '../helpers/manual-timers.ts';
import { readTar } from '../helpers/archive-reader.ts';
import { makeTempDir, removeTempDir, snapshotPaths } from '../helpers/snapshots.ts';
import { waitFor } from '../helpers/wait.ts';
import { startMockServer } from './mock-server.ts';

// Указание владельца: агентские клиенты в тестах представляют себя так
const USER_AGENT = 'AnimeMediacenter';
const NOW_START = Date.UTC(2027, 0, 1);

function animesBody(ids: readonly string[]): string {
  return JSON.stringify({
    data: { animes: ids.map((id) => ({ id, name: `Anime ${id}` })) },
  });
}

interface Harness {
  readonly client: ShikimoriClient;
  readonly timers: ManualTimers;
  readonly snapshots: ShikimoriSnapshots;
}

function harnessOn(serverBaseUrl: string, options: { retries?: number } = {}): Harness {
  const timers = new ManualTimers({ now: NOW_START });
  const scheduler = new ShikimoriScheduler({ minIntervalMs: 50 }, timers);
  const client = new ShikimoriClient({
    userAgent: USER_AGENT,
    baseUrl: serverBaseUrl,
    scheduler,
    retries: options.retries ?? 0,
  });
  const snapshots = createBoundSnapshots({ requester: client, logger: noopLogger, timers });
  return { client, timers, snapshots };
}

test('Contract snapshots: 3 id — один запрос, файлы на диске, fetchedAt из шва часов', async () => {
  const server = await startMockServer([{ body: animesBody(['1', '2', '3']) }]);
  const dir = makeTempDir();
  const { dir: snapshotsDir, manifestPath } = snapshotPaths(dir);
  const { client, timers, snapshots } = harnessOn(server.baseUrl);
  try {
    const result = await settleByManualTicks(
      timers,
      snapshots.anime([1, 2, 3], { dir: snapshotsDir }),
    );
    assert.equal(server.requests.length, 1);
    // fetchedAt — из ManualTimers: близко к старту часов, не к реальному времени
    const offsetMs = Date.parse(result.fetchedAt) - NOW_START;
    assert.ok(offsetMs >= 0 && offsetMs < 60_000, `unexpected fetchedAt ${result.fetchedAt}`);
    for (const id of [1, 2, 3]) {
      const text = readFileSync(join(snapshotsDir, `${id}.shiki`), 'utf8');
      assert.equal(
        text,
        serializeSnapshot({
          format: 'shikimori-anime-snapshot',
          formatVersion: 1,
          id,
          projection: 'details',
          fetchedAt: result.fetchedAt,
          data: { id: String(id), name: `Anime ${id}` },
        }),
      );
    }
    const manifest = parseManifest(readFileSync(manifestPath, 'utf8'));
    assert.ok(manifest.ok);
    assert.equal(manifest.manifest.count, 3);
    assert.deepEqual(
      result.entries.map((entry) => entry.status),
      ['written', 'written', 'written'],
    );
  } finally {
    await client.close();
    await server.close();
    removeTempDir(dir);
  }
});

test('Contract snapshots: 60 id card — два запроса по границе чанка', async () => {
  const firstChunk = Array.from({ length: 50 }, (_, index) => String(index + 1));
  const secondChunk = Array.from({ length: 10 }, (_, index) => String(index + 51));
  const server = await startMockServer([
    { body: animesBody(firstChunk) },
    { body: animesBody(secondChunk) },
  ]);
  const dir = makeTempDir();
  const { dir: snapshotsDir } = snapshotPaths(dir);
  const { client, timers, snapshots } = harnessOn(server.baseUrl);
  try {
    const ids = [...firstChunk, ...secondChunk].map(Number);
    const result = await settleByManualTicks(
      timers,
      snapshots.anime(ids, { dir: snapshotsDir, projection: 'card' }),
    );
    assert.equal(server.requests.length, 2);
    assert.deepEqual(result.counts, {
      written: 60,
      unchanged: 0,
      failed: 0,
      missing: 0,
      skipped: 0,
    });
  } finally {
    await client.close();
    await server.close();
    removeTempDir(dir);
  }
});

test('Contract snapshots: projection characters — запрос AnimeCharacters, файл с ролями', async () => {
  const item = {
    id: '7',
    characterRoles: [
      {
        id: '1',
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
  const server = await startMockServer([{ body: JSON.stringify({ data: { animes: [item] } }) }]);
  const dir = makeTempDir();
  const { dir: snapshotsDir, manifestPath } = snapshotPaths(dir);
  const { client, timers, snapshots } = harnessOn(server.baseUrl);
  try {
    const result = await settleByManualTicks(
      timers,
      snapshots.anime([7], { dir: snapshotsDir, projection: 'characters' }),
    );
    assert.equal(server.requests.length, 1);
    const recorded = JSON.parse(server.requests[0]?.body ?? '{}') as {
      operationName?: string;
      variables?: Record<string, unknown>;
    };
    assert.equal(recorded.operationName, 'AnimeCharacters');
    assert.equal(recorded.variables?.ids, '7');

    const text = readFileSync(join(snapshotsDir, '7.shiki'), 'utf8');
    assert.equal(
      text,
      serializeSnapshot({
        format: 'shikimori-anime-snapshot',
        formatVersion: 1,
        id: 7,
        projection: 'characters',
        fetchedAt: result.fetchedAt,
        data: item,
      }),
    );
    const manifest = parseManifest(readFileSync(manifestPath, 'utf8'));
    assert.ok(manifest.ok);
    assert.equal(manifest.manifest.projection, 'characters');
    assert.equal(manifest.manifest.count, 1);
    assert.equal(result.projection, 'characters');
  } finally {
    await client.close();
    await server.close();
    removeTempDir(dir);
  }
});

test('Contract snapshots: сервер не вернул id — статус missing, прогон цел', async () => {
  const server = await startMockServer([{ body: animesBody(['1', '3']) }]);
  const dir = makeTempDir();
  const { dir: snapshotsDir } = snapshotPaths(dir);
  const { client, timers, snapshots } = harnessOn(server.baseUrl);
  try {
    const result = await settleByManualTicks(
      timers,
      snapshots.anime([1, 2, 3], { dir: snapshotsDir }),
    );
    assert.deepEqual(
      result.entries.map((entry) => entry.status),
      ['written', 'missing', 'written'],
    );
    assert.ok(readdirSync(snapshotsDir).includes('manifest.json'));
  } finally {
    await client.close();
    await server.close();
    removeTempDir(dir);
  }
});

test('Contract snapshots: 500 на оба чанка — все failed, прогон не падает', async () => {
  const server = await startMockServer([
    { status: 500, body: '' },
    { status: 500, body: '' },
  ]);
  const dir = makeTempDir();
  const { dir: snapshotsDir, manifestPath } = snapshotPaths(dir);
  const { client, timers, snapshots } = harnessOn(server.baseUrl);
  try {
    const ids = Array.from({ length: 11 }, (_, index) => index + 1);
    const result = await settleByManualTicks(timers, snapshots.anime(ids, { dir: snapshotsDir }));
    assert.equal(server.requests.length, 2);
    assert.deepEqual(
      result.entries.map((entry) => entry.status),
      ids.map(() => 'failed'),
    );
    assert.equal(result.stoppedEarly, false);
    const manifest = parseManifest(readFileSync(manifestPath, 'utf8'));
    assert.ok(manifest.ok);
    assert.equal(manifest.manifest.count, 0);
  } finally {
    await client.close();
    await server.close();
    removeTempDir(dir);
  }
});

test('Contract snapshots: 429 с Retry-After — пауза по тикам, прогон продолжен', async () => {
  const server = await startMockServer([
    { status: 429, headers: { 'retry-after': '1' }, body: '' },
    { body: animesBody(['1', '2']) },
  ]);
  const dir = makeTempDir();
  const { dir: snapshotsDir } = snapshotPaths(dir);
  const { client, timers, snapshots } = harnessOn(server.baseUrl, { retries: 1 });
  try {
    const result = await settleByManualTicks(
      timers,
      snapshots.anime([1, 2], { dir: snapshotsDir }),
    );
    assert.equal(server.requests.length, 2);
    assert.deepEqual(
      result.entries.map((entry) => entry.status),
      ['written', 'written'],
    );
  } finally {
    await client.close();
    await server.close();
    removeTempDir(dir);
  }
});

test('Contract snapshots: отмена удержанного ответа — дозапись манифеста и reason', async () => {
  let releaseHold: () => void = () => {};
  const hold = new Promise<void>((resolve) => {
    releaseHold = resolve;
  });
  const firstChunk = Array.from({ length: 10 }, (_, index) => String(index + 1));
  const server = await startMockServer([
    { body: animesBody(firstChunk) },
    { hold, body: animesBody(['11']) },
  ]);
  const dir = makeTempDir();
  const { dir: snapshotsDir, manifestPath } = snapshotPaths(dir);
  const { client, timers, snapshots } = harnessOn(server.baseUrl);
  const controller = new AbortController();
  const reason = new Error('cancelled by test');
  let pending: ReturnType<ShikimoriSnapshots['anime']> | undefined;
  try {
    pending = snapshots.anime([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], {
      dir: snapshotsDir,
      signal: controller.signal,
    });
    // ранний отказ прогона ждёт своей проверки, а не unhandledRejection раннера
    void pending.catch(() => undefined);
    // запрос второго чанка стоит в интервале планировщика: едет только по тикам
    await tickUntil(
      timers,
      () => server.requests.length >= 2,
      'second chunk request did not arrive',
    );
    assert.equal(server.requests.length, 2, 'second chunk request did not arrive');
    controller.abort(reason);
    await assert.rejects(
      settleByManualTicks(timers, pending),
      (error: unknown) => error === reason,
    );
    const manifest = parseManifest(readFileSync(manifestPath, 'utf8'));
    assert.ok(manifest.ok);
    assert.equal(manifest.manifest.count, 10);
    await waitFor(
      () => !readdirSync(snapshotsDir).some((name) => name.endsWith('.tmp')),
      'temp files are still listed after cancellation',
    );
    assert.deepEqual(
      readdirSync(snapshotsDir).filter((name) => name.endsWith('.tmp')),
      [],
    );
  } finally {
    // на пути провала прогон ещё в полёте: гасим его до закрытия клиента, иначе
    // отказ всплывёт асинхронной активностью после конца теста
    if (pending !== undefined) {
      controller.abort(reason);
      await settleByManualTicks(timers, pending).catch(() => undefined);
    }
    releaseHold();
    await client.close();
    await server.close();
    removeTempDir(dir);
  }
});

test('Contract snapshots: конвейер animesOrderedById → источник id → прогон', async () => {
  const server = await startMockServer([
    { body: animesBody(['5114', '5115', '5116']) },
    { body: animesBody(['5114', '5115', '5116']) },
  ]);
  const dir = makeTempDir();
  const { dir: snapshotsDir } = snapshotPaths(dir);
  const { client, timers, snapshots } = harnessOn(server.baseUrl);
  try {
    async function* catalogIds(): AsyncGenerator<number> {
      for await (const page of animesOrderedById(client, {})) {
        for (const anime of page) {
          yield Number(anime.id);
        }
      }
    }
    const result = await settleByManualTicks(
      timers,
      snapshots.anime(catalogIds(), { dir: snapshotsDir, projection: 'card' }),
    );
    assert.equal(server.requests.length, 2);
    assert.deepEqual(
      result.entries.map((entry) => entry.id),
      [5114, 5115, 5116],
    );
    assert.deepEqual(
      result.entries.map((entry) => entry.status),
      ['written', 'written', 'written'],
    );
  } finally {
    await client.close();
    await server.close();
    removeTempDir(dir);
  }
});

test('Contract snapshots: привязанный client.snapshots — структура без опоры на время', async () => {
  const server = await startMockServer([{ body: animesBody(['7']) }]);
  const dir = makeTempDir();
  const { dir: snapshotsDir, manifestPath } = snapshotPaths(dir);
  const client = new ShikimoriClient({
    userAgent: USER_AGENT,
    baseUrl: server.baseUrl,
    retries: 0,
  });
  try {
    // у фабрики клиента — реальные часы: проверяется структура, а не время
    const result = await client.snapshots.anime([7], { dir: snapshotsDir });
    assert.equal(server.requests.length, 1);
    assert.ok(!Number.isNaN(Date.parse(result.fetchedAt)));
    assert.deepEqual(
      result.entries.map((entry) => entry.status),
      ['written'],
    );
    const stored = result.entries[0];
    assert.ok(stored?.status === 'written');
    assert.equal(stored.file, join(snapshotsDir, '7.shiki'));
    assert.ok(stored.bytes > 0);
    const manifest = parseManifest(readFileSync(manifestPath, 'utf8'));
    assert.ok(manifest.ok);
    assert.equal(manifest.manifest.count, 1);
    assert.equal(manifest.manifest.generator.startsWith('shikimori-client/'), true);
  } finally {
    await client.close();
    await server.close();
    removeTempDir(dir);
  }
});

test('Contract snapshots: прогон с archive true — архив рядом с папкой, манифест первой записью', async () => {
  const server = await startMockServer([{ body: animesBody(['1', '2']) }]);
  const dir = makeTempDir();
  const { dir: snapshotsDir } = snapshotPaths(dir);
  const { client, timers, snapshots } = harnessOn(server.baseUrl);
  try {
    const result = await settleByManualTicks(
      timers,
      snapshots.anime([1, 2], { dir: snapshotsDir, archive: true }),
    );
    assert.equal(server.requests.length, 1);
    const archivePath = join(dir, 'snapshots.tar.gz');
    assert.ok(result.archive !== undefined);
    assert.equal(result.archive.path, archivePath);
    assert.equal(result.archive.entries, 3);
    assert.equal(result.archive.bytes, statSync(archivePath).size);
    const entries = readTar(gunzipSync(await readFile(archivePath)));
    assert.deepEqual(
      entries.map((entry) => entry.name),
      ['manifest.json', '1.shiki', '2.shiki'],
    );
    const manifest = parseManifest(entries[0]?.data.toString('utf8') ?? '');
    assert.ok(manifest.ok);
    assert.equal(manifest.manifest.count, 2);
  } finally {
    await client.close();
    await server.close();
    removeTempDir(dir);
  }
});

test('Contract snapshots: client.snapshots.archive по готовой папке — без новых запросов', async () => {
  const server = await startMockServer([{ body: animesBody(['7']) }]);
  const dir = makeTempDir();
  const { dir: snapshotsDir } = snapshotPaths(dir);
  const client = new ShikimoriClient({
    userAgent: USER_AGENT,
    baseUrl: server.baseUrl,
    retries: 0,
  });
  try {
    await client.snapshots.anime([7], { dir: snapshotsDir });
    const requestsAfterRun = server.requests.length;
    const customPath = join(dir, 'manual.tar.gz');
    const result = await client.snapshots.archive(snapshotsDir, { path: customPath });
    assert.equal(server.requests.length, requestsAfterRun);
    assert.equal(result.path, customPath);
    const entries = readTar(gunzipSync(await readFile(customPath)));
    assert.deepEqual(
      entries.map((entry) => entry.name),
      ['manifest.json', '7.shiki'],
    );
    // папка не изменилась: архив — аддитивный артефакт
    assert.ok(!readdirSync(snapshotsDir).includes('manual.tar.gz'));
  } finally {
    await client.close();
    await server.close();
    removeTempDir(dir);
  }
});

function franchisePage(ids: readonly string[]): string {
  return JSON.stringify({
    data: { animes: ids.map((id) => ({ id, name: `Anime ${id}` })) },
  });
}

test('Contract snapshots: franchise — две страницы, запрос AnimesOrderedById, файл побайтово', async () => {
  const firstPage = Array.from({ length: 50 }, (_, index) => String(index + 1));
  const secondPage = ['51', '52', '53'];
  const server = await startMockServer([
    { body: franchisePage(firstPage) },
    { body: franchisePage(secondPage) },
  ]);
  const dir = makeTempDir();
  const { dir: snapshotsDir } = snapshotPaths(dir);
  const { client, timers, snapshots } = harnessOn(server.baseUrl);
  try {
    const result = await settleByManualTicks(
      timers,
      snapshots.franchise('frieren', { dir: snapshotsDir, censored: false }),
    );
    assert.equal(server.requests.length, 2);
    const variables = [
      JSON.parse(server.requests[0]?.body ?? '{}') as Record<string, unknown>,
      JSON.parse(server.requests[1]?.body ?? '{}') as Record<string, unknown>,
    ];
    for (const body of variables) {
      assert.equal(body['operationName'], 'AnimesOrderedById');
      const requestVariables = body['variables'] as Record<string, unknown>;
      assert.equal(requestVariables['order'], 'id');
      assert.equal(requestVariables['limit'], 50);
      assert.equal(requestVariables['franchise'], 'frieren');
      assert.equal(requestVariables['censored'], false);
    }
    assert.equal((variables[0]?.['variables'] as Record<string, unknown>)['page'], 1);
    assert.equal((variables[1]?.['variables'] as Record<string, unknown>)['page'], 2);

    assert.ok(result.status === 'written');
    assert.equal(result.count, 53);
    const envelope: FranchiseSnapshotEnvelope = {
      format: 'shikimori-franchise-snapshot',
      formatVersion: 1,
      franchise: 'frieren',
      censored: false,
      fetchedAt: result.fetchedAt,
      data: {
        animes: [...firstPage, ...secondPage].map((id) => ({ id, name: `Anime ${id}` })),
      },
    };
    assert.equal(
      readFileSync(join(snapshotsDir, 'franchise-frieren.shiki'), 'utf8'),
      serializeFranchiseSnapshot(envelope),
    );
    // файл франшизы не порождает манифест папки
    assert.ok(!readdirSync(snapshotsDir).includes('manifest.json'));
  } finally {
    await client.close();
    await server.close();
    removeTempDir(dir);
  }
});

test('Contract snapshots: franchise — отмена удержанной второй страницы, файла нет', async () => {
  let releaseHold: () => void = () => {};
  const hold = new Promise<void>((resolve) => {
    releaseHold = resolve;
  });
  const firstPage = Array.from({ length: 50 }, (_, index) => String(index + 1));
  const server = await startMockServer([
    { body: franchisePage(firstPage) },
    { hold, body: franchisePage(['51']) },
  ]);
  const dir = makeTempDir();
  const { dir: snapshotsDir } = snapshotPaths(dir);
  const { client, timers, snapshots } = harnessOn(server.baseUrl);
  const controller = new AbortController();
  const reason = new Error('cancelled by test');
  let pending: ReturnType<ShikimoriSnapshots['franchise']> | undefined;
  try {
    pending = snapshots.franchise('frieren', { dir: snapshotsDir, signal: controller.signal });
    // ранний отказ ждёт своей проверки, а не unhandledRejection раннера
    void pending.catch(() => undefined);
    await tickUntil(
      timers,
      () => server.requests.length >= 2,
      'second page request did not arrive',
    );
    controller.abort(reason);
    await assert.rejects(
      settleByManualTicks(timers, pending),
      (error: unknown) => error === reason,
    );
    assert.ok(!readdirSync(snapshotsDir).includes('franchise-frieren.shiki'));
    await waitFor(
      () => !readdirSync(snapshotsDir).some((name) => name.endsWith('.tmp')),
      'temp files are still listed after cancellation',
    );
    assert.deepEqual(
      readdirSync(snapshotsDir).filter((name) => name.endsWith('.tmp')),
      [],
    );
  } finally {
    // на пути провала вызов ещё в полёте: гасим его до закрытия клиента
    if (pending !== undefined) {
      controller.abort(reason);
      await settleByManualTicks(timers, pending).catch(() => undefined);
    }
    releaseHold();
    await client.close();
    await server.close();
    removeTempDir(dir);
  }
});

test('Contract snapshots: прогон с archive true — файл франшизы последней записью архива', async () => {
  const server = await startMockServer([{ body: animesBody(['1']) }]);
  const dir = makeTempDir();
  const { dir: snapshotsDir } = snapshotPaths(dir);
  const { client, timers, snapshots } = harnessOn(server.baseUrl);
  try {
    mkdirSync(snapshotsDir, { recursive: true });
    writeFileSync(join(snapshotsDir, 'franchise-x.shiki'), 'franchise payload');
    const result = await settleByManualTicks(
      timers,
      snapshots.anime([1], { dir: snapshotsDir, archive: true }),
    );
    assert.equal(server.requests.length, 1);
    const archivePath = join(dir, 'snapshots.tar.gz');
    assert.ok(result.archive !== undefined);
    assert.equal(result.archive.entries, 3);
    assert.equal(result.archive.bytes, statSync(archivePath).size);
    const entries = readTar(gunzipSync(await readFile(archivePath)));
    assert.deepEqual(
      entries.map((entry) => entry.name),
      ['manifest.json', '1.shiki', 'franchise-x.shiki'],
    );
    assert.equal(entries[2]?.data.toString('utf8'), 'franchise payload');
  } finally {
    await client.close();
    await server.close();
    removeTempDir(dir);
  }
});
