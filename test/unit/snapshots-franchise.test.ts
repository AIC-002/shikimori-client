// Оркестратор файла франшизы: фейковый Requester, ManualTimers, реальная
// временная папка; сбои порта ФС — инъекцией через обёртку.

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  truncateSync,
  writeFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';

import {
  ShikimoriArgumentError,
  ShikimoriClientClosedError,
  ShikimoriNetworkError,
  ShikimoriSnapshotError,
} from '../../src/errors.ts';
import {
  ANIME_SNAPSHOT_FILE_MAX_BYTES,
  ANIME_SNAPSHOT_FORMAT,
  ANIME_SNAPSHOT_FORMAT_VERSION,
  FRANCHISE_SNAPSHOT_FORMAT,
  FRANCHISE_SNAPSHOT_FORMAT_VERSION,
  serializeFranchiseSnapshot,
  serializeSnapshot,
  sha256Hex,
} from '../../src/snapshots/format.ts';
import { runFranchiseSnapshot } from '../../src/snapshots/franchise.ts';
import { createNodeFs } from '../../src/snapshots/fs.ts';
import type {
  FranchiseSnapshotEnvelope,
  FranchiseSnapshotOptions,
  FranchiseSnapshotResult,
} from '../../src/snapshots/types.ts';
import { ManualTimers } from '../helpers/manual-timers.ts';
import {
  animeCard,
  fakeRequester,
  makeTempDir,
  removeTempDir,
  wrapFs,
  type FakeSnapshotRequest,
  type FsInject,
} from '../helpers/snapshots.ts';
import { waitFor } from '../helpers/wait.ts';

const NOW_START = Date.UTC(2027, 0, 1);
const FETCHED_AT_1 = new Date(NOW_START).toISOString();
const FETCHED_AT_2 = new Date(NOW_START + 60_000).toISOString();

interface FranchiseContext {
  // свойство-функция: деструктуризация в тестах не отрывает метод от объекта
  readonly run: (
    slug?: string,
    options?: Partial<FranchiseSnapshotOptions> | null,
    dir?: string,
  ) => Promise<FranchiseSnapshotResult>;
  readonly dir: string;
  readonly snapshotsDir: string;
  readonly timers: ManualTimers;
  readonly requests: FakeSnapshotRequest[];
  readonly fsCalls: string[];
}

function withFranchise(
  config: {
    behavior: (request: FakeSnapshotRequest, index: number) => object;
    inject?: FsInject | undefined;
  },
  body: (context: FranchiseContext) => Promise<void>,
): Promise<void> {
  const dir = makeTempDir();
  const snapshotsDir = join(dir, 'snapshots');
  const timers = new ManualTimers({ now: NOW_START });
  const { requester, requests } = fakeRequester(config.behavior);
  const { fs, calls } = wrapFs(createNodeFs(timers), config.inject);
  const run = (
    slug: string = 'frieren',
    options?: Partial<FranchiseSnapshotOptions> | null,
    dirOverride?: string,
  ): Promise<FranchiseSnapshotResult> =>
    runFranchiseSnapshot({
      requester,
      fs,
      timers,
      slug,
      options:
        options === undefined
          ? { dir: dirOverride ?? snapshotsDir }
          : options === null
            ? (options as unknown as FranchiseSnapshotOptions)
            : { ...options, dir: options.dir ?? dirOverride ?? snapshotsDir },
    });
  return (async () => {
    try {
      await body({
        run,
        dir,
        snapshotsDir,
        timers,
        requests,
        fsCalls: calls,
      });
    } finally {
      removeTempDir(dir);
    }
  })();
}

function franchiseFile(snapshotsDir: string, slug = 'frieren'): string {
  return join(snapshotsDir, `franchise-${slug}.shiki`);
}

function envelopeOf(
  animes: readonly Record<string, unknown>[],
  options: { slug?: string; censored?: boolean | null; fetchedAt?: string } = {},
): FranchiseSnapshotEnvelope {
  return {
    format: FRANCHISE_SNAPSHOT_FORMAT,
    formatVersion: FRANCHISE_SNAPSHOT_FORMAT_VERSION,
    franchise: options.slug ?? 'frieren',
    censored: options.censored ?? null,
    fetchedAt: options.fetchedAt ?? FETCHED_AT_1,
    data: { animes },
  };
}

function page(items: readonly Record<string, unknown>[]): object {
  return { animes: items };
}

function fullPage(): Record<string, unknown>[] {
  return Array.from({ length: 50 }, (_, index) => animeCard(index + 1));
}

// Цепочка вложенных объектов-контейнеров заданной глубины: 1 — сам объект.
function nestedObjects(depth: number): Record<string, unknown> {
  let value: Record<string, unknown> = {};
  for (let level = 1; level < depth; level += 1) {
    value = { a: value };
  }
  return value;
}

function networkFailure(): ShikimoriNetworkError {
  return new ShikimoriNetworkError({
    cause: new Error('socket hang up'),
    url: 'http://127.0.0.1:1',
  });
}

test('Snapshots franchise: короткая страница — один запрос, файл побайтово, без манифеста', async () => {
  const items = [animeCard(1), animeCard(2), animeCard(3)];
  await withFranchise({ behavior: () => page(items) }, async ({ run, snapshotsDir, requests }) => {
    const result = await run();
    assert.equal(requests.length, 1);
    assert.ok(String(requests[0]?.document).trim().startsWith('query AnimesOrderedById('));
    const variables = requests[0]?.variables;
    assert.equal(variables?.['franchise'], 'frieren');
    assert.equal(variables?.['page'], 1);
    assert.equal(variables?.['limit'], 50);
    assert.equal(variables?.['censored'], undefined);
    assert.equal(variables?.['order'], 'id');
    assert.equal(requests[0]?.options?.priority, 'background');
    assert.equal(requests[0]?.options?.signal, undefined);

    const expected = serializeFranchiseSnapshot(envelopeOf(items));
    assert.equal(readFileSync(franchiseFile(snapshotsDir), 'utf8'), expected);
    assert.ok(result.status === 'written');
    assert.equal(result.franchise, 'frieren');
    assert.equal(result.dir, resolve(snapshotsDir));
    assert.equal(result.file, resolve(franchiseFile(snapshotsDir)));
    assert.equal(result.count, 3);
    assert.equal(result.bytes, Buffer.byteLength(expected));
    assert.equal(result.sha256, sha256Hex(expected));
    assert.equal(result.fetchedAt, FETCHED_AT_1);
    assert.ok(!readdirSync(snapshotsDir).includes('manifest.json'));
  });
});

test('Snapshots franchise: 60 участников — страницы 1 и 2, порядок сервера в файле', async () => {
  const first = fullPage();
  const second = Array.from({ length: 10 }, (_, index) => animeCard(index + 51));
  await withFranchise(
    { behavior: (_request, index) => page(index === 0 ? first : second) },
    async ({ run, snapshotsDir, requests }) => {
      const result = await run();
      assert.equal(requests.length, 2);
      assert.deepEqual(
        requests.map((request) => request.variables['page']),
        [1, 2],
      );
      assert.ok(result.status === 'written');
      assert.equal(result.count, 60);
      assert.equal(
        readFileSync(franchiseFile(snapshotsDir), 'utf8'),
        serializeFranchiseSnapshot(envelopeOf([...first, ...second])),
      );
    },
  );
});

test('Snapshots franchise: пустой ответ сервера — missing, существующий файл не тронут', async () => {
  const planted = Buffer.from(serializeFranchiseSnapshot(envelopeOf([animeCard(1)])));
  await withFranchise({ behavior: () => page([]) }, async ({ run, snapshotsDir, fsCalls }) => {
    mkdirSync(snapshotsDir, { recursive: true });
    writeFileSync(franchiseFile(snapshotsDir), planted);
    const result = await run();
    assert.ok(result.status === 'missing');
    assert.equal(result.count, 0);
    assert.equal(result.franchise, 'frieren');
    assert.equal(result.file, resolve(franchiseFile(snapshotsDir)));
    assert.equal(result.fetchedAt, FETCHED_AT_1);
    assert.equal(fsCalls.filter((call) => call.startsWith('writeAtomic')).length, 0);
    assert.equal(readFileSync(franchiseFile(snapshotsDir)).compare(planted), 0);
  });
});

test('Snapshots franchise: повторный вызов без изменений — unchanged без перезаписи', async () => {
  const items = [animeCard(1), animeCard(2)];
  await withFranchise({ behavior: () => page(items) }, async ({ run, timers, fsCalls }) => {
    const first = await run();
    assert.ok(first.status === 'written');
    timers.tick(60_000);
    fsCalls.length = 0;

    const second = await run();
    assert.ok(second.status === 'unchanged');
    assert.equal(second.fetchedAt, FETCHED_AT_1);
    assert.equal(second.count, 2);
    assert.equal(second.bytes, first.bytes);
    assert.equal(second.sha256, first.sha256);
    assert.equal(second.file, first.file);
    assert.equal(fsCalls.filter((call) => call.startsWith('writeAtomic')).length, 0);
  });
});

test('Snapshots franchise: байтово иной, но канонически равный файл — unchanged с фактами файла', async () => {
  const items = [animeCard(1), animeCard(2)];
  await withFranchise({ behavior: () => page(items) }, async ({ run, snapshotsDir, fsCalls }) => {
    mkdirSync(snapshotsDir, { recursive: true });
    // минифицированный JSON без завершающего перевода строки и с другой меткой
    const planted = Buffer.from(JSON.stringify(envelopeOf(items, { fetchedAt: FETCHED_AT_2 })));
    writeFileSync(franchiseFile(snapshotsDir), planted);
    const result = await run();
    assert.ok(result.status === 'unchanged');
    assert.equal(result.fetchedAt, FETCHED_AT_2);
    assert.equal(result.count, 2);
    assert.equal(result.bytes, planted.length);
    assert.equal(result.sha256, sha256Hex(planted));
    assert.equal(fsCalls.filter((call) => call.startsWith('writeAtomic')).length, 0);
    assert.equal(readFileSync(franchiseFile(snapshotsDir)).compare(planted), 0);
  });
});

test('Snapshots franchise: файл другой версии, появившийся во время пагинации — manifest_unsupported, файл не тронут', async () => {
  const first = fullPage();
  const second = [animeCard(51), animeCard(52)];
  const planted = Buffer.from(serializeFranchiseSnapshot({ ...envelopeOf([]), formatVersion: 2 }));
  let target: string | undefined;
  await withFranchise(
    {
      behavior: (_request, index) => {
        if (index === 1 && target !== undefined) {
          writeFileSync(target, planted);
        }
        return page(index === 0 ? first : second);
      },
    },
    async ({ run, snapshotsDir, requests }) => {
      target = franchiseFile(snapshotsDir);
      await assert.rejects(run(), (error: unknown) => {
        assert.ok(error instanceof ShikimoriSnapshotError);
        assert.equal(error.kind, 'manifest_unsupported');
        assert.equal(error.path, resolve(franchiseFile(snapshotsDir)));
        return true;
      });
      assert.equal(requests.length, 2);
      assert.equal(readFileSync(franchiseFile(snapshotsDir)).compare(planted), 0);
      assert.ok(!readdirSync(snapshotsDir).some((name) => name.endsWith('.tmp')));
    },
  );
});

test('Snapshots franchise: мусорный файл, появившийся во время пагинации — manifest_corrupt, файл не тронут', async () => {
  const first = fullPage();
  const second = [animeCard(51)];
  const planted = Buffer.from('planted while paginating\n');
  let target: string | undefined;
  await withFranchise(
    {
      behavior: (_request, index) => {
        if (index === 1 && target !== undefined) {
          writeFileSync(target, planted);
        }
        return page(index === 0 ? first : second);
      },
    },
    async ({ run, snapshotsDir, requests }) => {
      target = franchiseFile(snapshotsDir);
      await assert.rejects(run(), (error: unknown) => {
        assert.ok(error instanceof ShikimoriSnapshotError);
        assert.equal(error.kind, 'manifest_corrupt');
        assert.equal(error.path, resolve(franchiseFile(snapshotsDir)));
        return true;
      });
      assert.equal(requests.length, 2);
      assert.equal(readFileSync(franchiseFile(snapshotsDir)).compare(planted), 0);
      assert.ok(!readdirSync(snapshotsDir).some((name) => name.endsWith('.tmp')));
    },
  );
});

test('Snapshots franchise: равный конверт, появившийся во время пагинации — unchanged по фактическим байтам', async () => {
  const first = fullPage();
  const second = [animeCard(51)];
  const planted = Buffer.from(
    serializeFranchiseSnapshot(envelopeOf([...first, ...second], { fetchedAt: FETCHED_AT_2 })),
  );
  let target: string | undefined;
  await withFranchise(
    {
      behavior: (_request, index) => {
        if (index === 1 && target !== undefined) {
          writeFileSync(target, planted);
        }
        return page(index === 0 ? first : second);
      },
    },
    async ({ run, snapshotsDir, requests, fsCalls }) => {
      target = franchiseFile(snapshotsDir);
      const result = await run();
      assert.equal(requests.length, 2);
      assert.ok(result.status === 'unchanged');
      assert.equal(result.fetchedAt, FETCHED_AT_2);
      assert.equal(result.count, 51);
      assert.equal(result.bytes, planted.length);
      assert.equal(result.sha256, sha256Hex(planted));
      assert.equal(fsCalls.filter((call) => call.startsWith('writeAtomic')).length, 0);
      assert.equal(readFileSync(franchiseFile(snapshotsDir)).compare(planted), 0);
    },
  );
});

test('Snapshots franchise: изменение участника — written с новым fetchedAt', async () => {
  const items = [animeCard(1), animeCard(2)];
  await withFranchise({ behavior: () => page(items) }, async ({ run, timers }) => {
    await run();
    timers.tick(60_000);
    const changed = items[1];
    assert.ok(changed !== undefined);
    Object.assign(changed, { name: 'Changed' });
    const second = await run();
    assert.ok(second.status === 'written');
    assert.equal(second.fetchedAt, FETCHED_AT_2);
    assert.equal(second.count, 2);
  });
});

test('Snapshots franchise: censored передаётся серверу и переключение перезаписывает файл', async () => {
  const items = [animeCard(1)];
  await withFranchise({ behavior: () => page(items) }, async ({ run, snapshotsDir, requests }) => {
    const unset = await run();
    assert.ok(unset.status === 'written');
    assert.equal(requests[0]?.variables['censored'], undefined);
    assert.equal(
      readFileSync(franchiseFile(snapshotsDir), 'utf8'),
      serializeFranchiseSnapshot(envelopeOf(items)),
    );

    const withFalse = await run('frieren', { censored: false });
    assert.ok(withFalse.status === 'written');
    assert.equal(requests[1]?.variables['censored'], false);
    assert.equal(
      readFileSync(franchiseFile(snapshotsDir), 'utf8'),
      serializeFranchiseSnapshot(envelopeOf(items, { censored: false })),
    );

    const switched = await run('frieren', { censored: true });
    assert.equal(requests[2]?.variables['censored'], true);
    assert.ok(switched.status === 'written');
    assert.equal(
      readFileSync(franchiseFile(snapshotsDir), 'utf8'),
      serializeFranchiseSnapshot(envelopeOf(items, { censored: true })),
    );
  });
});

test('Snapshots franchise: priority передаётся в запрос', async () => {
  await withFranchise({ behavior: () => page([animeCard(1)]) }, async ({ run, requests }) => {
    await run('frieren', { priority: 'user' });
    assert.equal(requests[0]?.options?.priority, 'user');
  });
});

test('Snapshots franchise: существующий файл другой версии — manifest_unsupported до запросов', async () => {
  const items = [animeCard(1)];
  await withFranchise({ behavior: () => page(items) }, async ({ run, snapshotsDir, requests }) => {
    mkdirSync(snapshotsDir, { recursive: true });
    const planted = Buffer.from(
      serializeFranchiseSnapshot({ ...envelopeOf([]), formatVersion: 2 }),
    );
    writeFileSync(franchiseFile(snapshotsDir), planted);
    await assert.rejects(run(), (error: unknown) => {
      assert.ok(error instanceof ShikimoriSnapshotError);
      assert.equal(error.kind, 'manifest_unsupported');
      assert.equal(error.path, resolve(franchiseFile(snapshotsDir)));
      return true;
    });
    assert.equal(requests.length, 0);
    assert.equal(readFileSync(franchiseFile(snapshotsDir)).compare(planted), 0);
  });
});

test('Snapshots franchise: чужой файл — manifest_corrupt до запросов, файл не тронут', async () => {
  const items = [animeCard(1)];
  const animeText = serializeSnapshot({
    format: ANIME_SNAPSHOT_FORMAT,
    formatVersion: ANIME_SNAPSHOT_FORMAT_VERSION,
    id: 1,
    projection: 'details',
    fetchedAt: FETCHED_AT_1,
    data: animeCard(1),
  });
  const foreign: readonly [string, Buffer][] = [
    ['мусор', Buffer.from('broken beyond repair\n')],
    ['снапшот аниме', Buffer.from(animeText)],
    [
      'конверт другого слага',
      Buffer.from(serializeFranchiseSnapshot(envelopeOf([animeCard(1)], { slug: 'other' }))),
    ],
    [
      'метка времени без миллисекунд',
      Buffer.from(
        serializeFranchiseSnapshot(
          envelopeOf([animeCard(1)], { fetchedAt: '2027-01-01T12:00:00Z' }),
        ),
      ),
    ],
  ];
  await withFranchise({ behavior: () => page(items) }, async ({ run, snapshotsDir, requests }) => {
    mkdirSync(snapshotsDir, { recursive: true });
    for (const [name, planted] of foreign) {
      writeFileSync(franchiseFile(snapshotsDir), planted);
      await assert.rejects(
        run(),
        (error: unknown) => {
          assert.ok(error instanceof ShikimoriSnapshotError);
          assert.equal(error.kind, 'manifest_corrupt');
          assert.equal(error.path, resolve(franchiseFile(snapshotsDir)));
          return true;
        },
        name,
      );
      assert.equal(requests.length, 0, name);
      assert.equal(readFileSync(franchiseFile(snapshotsDir)).compare(planted), 0, name);
    }
  });
});

test('Snapshots franchise: слишком глубокий существующий файл — format_limit/read до запросов, файл не тронут', async () => {
  const deep = '{"a":'.repeat(7000) + '{}' + '}'.repeat(7000);
  const planted = Buffer.from(
    `{"format":"${FRANCHISE_SNAPSHOT_FORMAT}","formatVersion":${FRANCHISE_SNAPSHOT_FORMAT_VERSION},"franchise":"frieren","censored":null,"fetchedAt":"${FETCHED_AT_1}","data":{"animes":[${deep}]}}\n`,
  );
  await withFranchise(
    { behavior: () => page([animeCard(1)]) },
    async ({ run, snapshotsDir, requests }) => {
      mkdirSync(snapshotsDir, { recursive: true });
      writeFileSync(franchiseFile(snapshotsDir), planted);
      await assert.rejects(run(), (error: unknown) => {
        assert.ok(error instanceof ShikimoriSnapshotError);
        assert.equal(error.kind, 'format_limit');
        assert.equal(error.operation, 'read');
        assert.equal(error.path, resolve(franchiseFile(snapshotsDir)));
        return true;
      });
      assert.equal(requests.length, 0);
      assert.equal(readFileSync(franchiseFile(snapshotsDir)).compare(planted), 0);
    },
  );
});

test('Snapshots franchise: отмена между страницами — reason, ни файла, ни .tmp', async () => {
  const first = fullPage();
  const reason = new Error('cancelled between pages');
  const controller = new AbortController();
  await withFranchise(
    {
      behavior: (_request, index) => {
        if (index === 1) {
          controller.abort(reason);
          throw reason;
        }
        return page(first);
      },
    },
    async ({ run, snapshotsDir, requests }) => {
      await assert.rejects(
        run('frieren', { signal: controller.signal }),
        (error: unknown) => error === reason,
      );
      assert.equal(requests.length, 2);
      assert.ok(!readdirSync(snapshotsDir).includes('franchise-frieren.shiki'));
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

test('Snapshots franchise: отмена при повторной проверке файла — reason, без unchanged и без записи', async () => {
  const reasonBeforeSerialize = new Error('cancelled on re-read before serialize');
  const controllerBeforeSerialize = new AbortController();
  let absentReads = 0;
  await withFranchise(
    {
      behavior: () => page([animeCard(1, { deep: nestedObjects(100) })]),
      inject: (method, path) => {
        if (method === 'readFile' && path.endsWith('franchise-frieren.shiki')) {
          absentReads += 1;
          if (absentReads === 2) {
            controllerBeforeSerialize.abort(reasonBeforeSerialize);
          }
        }
        return undefined;
      },
    },
    async ({ run, snapshotsDir, fsCalls }) => {
      await assert.rejects(
        run('frieren', { signal: controllerBeforeSerialize.signal }),
        (error: unknown) => error === reasonBeforeSerialize,
      );
      assert.equal(absentReads, 2);
      assert.equal(fsCalls.filter((call) => call.startsWith('writeAtomic')).length, 0);
      assert.ok(!readdirSync(snapshotsDir).includes('franchise-frieren.shiki'));
      assert.ok(!readdirSync(snapshotsDir).some((name) => name.endsWith('.tmp')));
    },
  );

  const items = [animeCard(1)];
  const reasonBeforeUnchanged = new Error('cancelled on re-read before unchanged');
  const controllerBeforeUnchanged = new AbortController();
  let existingReads = 0;
  await withFranchise(
    {
      behavior: () => page(items),
      inject: (method, path) => {
        if (method === 'readFile' && path.endsWith('franchise-frieren.shiki')) {
          existingReads += 1;
          if (existingReads === 2) {
            controllerBeforeUnchanged.abort(reasonBeforeUnchanged);
          }
        }
        return undefined;
      },
    },
    async ({ run, snapshotsDir, fsCalls }) => {
      mkdirSync(snapshotsDir, { recursive: true });
      const planted = Buffer.from(
        serializeFranchiseSnapshot(envelopeOf(items, { fetchedAt: FETCHED_AT_2 })),
      );
      writeFileSync(franchiseFile(snapshotsDir), planted);
      await assert.rejects(
        run('frieren', { signal: controllerBeforeUnchanged.signal }),
        (error: unknown) => error === reasonBeforeUnchanged,
      );
      assert.equal(existingReads, 2);
      assert.equal(fsCalls.filter((call) => call.startsWith('writeAtomic')).length, 0);
      assert.equal(readFileSync(franchiseFile(snapshotsDir)).compare(planted), 0);
      assert.ok(!readdirSync(snapshotsDir).some((name) => name.endsWith('.tmp')));
    },
  );
});

test('Snapshots franchise: уже отменённый сигнал — reason, ноль обращений к ФС и запросов', async () => {
  const reason = new Error('cancelled before start');
  const controller = new AbortController();
  controller.abort(reason);
  await withFranchise(
    { behavior: () => page([animeCard(1)]) },
    async ({ run, requests, fsCalls }) => {
      await assert.rejects(
        run('frieren', { signal: controller.signal }),
        (error: unknown) => error === reason,
      );
      assert.equal(requests.length, 0);
      assert.equal(fsCalls.length, 0);
    },
  );
});

test('Snapshots franchise: закрытие клиента на второй странице — исходная ошибка, без файла', async () => {
  const first = fullPage();
  const closed = new ShikimoriClientClosedError();
  await withFranchise(
    {
      behavior: (_request, index) => {
        if (index === 1) {
          throw closed;
        }
        return page(first);
      },
    },
    async ({ run, snapshotsDir }) => {
      await assert.rejects(run(), (error: unknown) => error === closed);
      assert.ok(!readdirSync(snapshotsDir).includes('franchise-frieren.shiki'));
    },
  );
});

test('Snapshots franchise: сетевой сбой на второй странице — исходная ошибка, без файла', async () => {
  const first = fullPage();
  const failure = networkFailure();
  await withFranchise(
    {
      behavior: (_request, index) => {
        if (index === 1) {
          throw failure;
        }
        return page(first);
      },
    },
    async ({ run, snapshotsDir }) => {
      await assert.rejects(run(), (error: unknown) => error === failure);
      assert.ok(!readdirSync(snapshotsDir).includes('franchise-frieren.shiki'));
    },
  );
});

test('Snapshots franchise: 101 непустая страница — ошибка аргумента, файл не записан', async () => {
  const full = fullPage();
  await withFranchise({ behavior: () => page(full) }, async ({ run, snapshotsDir, requests }) => {
    await assert.rejects(run(), (error: unknown) => {
      assert.ok(error instanceof ShikimoriArgumentError);
      assert.equal(error.message, 'Franchise response exceeded 100 pages');
      return true;
    });
    assert.equal(requests.length, 101);
    assert.ok(!readdirSync(snapshotsDir).includes('franchise-frieren.shiki'));
  });
});

test('Snapshots franchise: сумма страниц выше потолка размера — ранняя остановка и format_limit до записи', async () => {
  // 50 участников × 512 КиБ ≈ 25 МиБ на страницу: каждая ниже потолка, сумма трёх выше
  const payload = 'x'.repeat(512 * 1024);
  const heavyPage = (pageIndex: number): Record<string, unknown>[] =>
    Array.from({ length: 50 }, (_, index) => ({
      ...animeCard(pageIndex * 50 + index + 1),
      payload,
    }));
  const onePageBytes = Buffer.byteLength(JSON.stringify(heavyPage(0)), 'utf8');
  assert.ok(onePageBytes < ANIME_SNAPSHOT_FILE_MAX_BYTES);
  assert.ok(onePageBytes * 2 < ANIME_SNAPSHOT_FILE_MAX_BYTES);
  assert.ok(onePageBytes * 3 > ANIME_SNAPSHOT_FILE_MAX_BYTES);

  const readyPages = 11;
  await withFranchise(
    {
      behavior: (_request, index) => page(index < readyPages - 1 ? heavyPage(index) : []),
    },
    async ({ run, snapshotsDir, requests, fsCalls }) => {
      await assert.rejects(run(), (error: unknown) => {
        assert.ok(error instanceof ShikimoriSnapshotError);
        assert.equal(error.kind, 'format_limit');
        assert.equal(error.operation, 'write');
        assert.equal(error.path, resolve(franchiseFile(snapshotsDir)));
        return true;
      });
      assert.ok(requests.length < readyPages);
      assert.equal(requests.length, 3);
      assert.equal(fsCalls.filter((call) => call.startsWith('writeAtomic')).length, 0);
      assert.ok(!readdirSync(snapshotsDir).includes('franchise-frieren.shiki'));
      assert.ok(!readdirSync(snapshotsDir).some((name) => name.endsWith('.tmp')));
    },
  );
});

test('Snapshots franchise: компактная оценка в пределах потолка, но канонический JSON выше — format_limit до записи', async () => {
  const dense = Array.from({ length: 1_500 }, () => 1);
  const makeItem = (id: number, pad: string): Record<string, unknown> => ({
    ...animeCard(id),
    pad,
    meta: { dense },
  });
  const buildPages = (
    pad: string,
  ): { readonly first: Record<string, unknown>[]; readonly second: Record<string, unknown>[] } => ({
    first: Array.from({ length: 50 }, (_, index) => makeItem(index + 1, pad)),
    second: [makeItem(51, pad)],
  });

  const basePages = buildPages('');
  const baseCompact =
    Buffer.byteLength(JSON.stringify(page(basePages.first)), 'utf8') +
    Buffer.byteLength(JSON.stringify(page(basePages.second)), 'utf8');
  const basePretty = Buffer.byteLength(
    serializeFranchiseSnapshot(envelopeOf([...basePages.first, ...basePages.second])),
    'utf8',
  );
  const totalItems = basePages.first.length + basePages.second.length;
  const minPad = Math.floor((ANIME_SNAPSHOT_FILE_MAX_BYTES - basePretty) / totalItems) + 1;
  const maxPad = Math.floor((ANIME_SNAPSHOT_FILE_MAX_BYTES - baseCompact) / totalItems);
  assert.ok(minPad <= maxPad);
  const pad = 'x'.repeat(Math.floor((minPad + maxPad) / 2));

  const pages = buildPages(pad);
  {
    const compact =
      Buffer.byteLength(JSON.stringify(page(pages.first)), 'utf8') +
      Buffer.byteLength(JSON.stringify(page(pages.second)), 'utf8');
    const pretty = serializeFranchiseSnapshot(envelopeOf([...pages.first, ...pages.second]));
    const prettyBytes = Buffer.byteLength(pretty, 'utf8');
    assert.ok(compact <= ANIME_SNAPSHOT_FILE_MAX_BYTES);
    assert.ok(prettyBytes > ANIME_SNAPSHOT_FILE_MAX_BYTES);
  }

  await withFranchise(
    {
      behavior: (_request, index) =>
        page(index === 0 ? pages.first : index === 1 ? pages.second : []),
    },
    async ({ run, snapshotsDir, requests, fsCalls }) => {
      await assert.rejects(run(), (error: unknown) => {
        assert.ok(error instanceof ShikimoriSnapshotError);
        assert.equal(error.kind, 'format_limit');
        assert.equal(error.operation, 'write');
        assert.equal(error.path, resolve(franchiseFile(snapshotsDir)));
        return true;
      });
      assert.deepEqual(
        requests.map((request) => request.variables['page']),
        [1, 2],
      );
      assert.equal(fsCalls.filter((call) => call.startsWith('readFile')).length, 2);
      assert.equal(fsCalls.filter((call) => call.startsWith('writeAtomic')).length, 0);
      assert.ok(!readdirSync(snapshotsDir).includes('franchise-frieren.shiki'));
      assert.ok(!readdirSync(snapshotsDir).some((name) => name.endsWith('.tmp')));
    },
  );
});

test('Snapshots franchise: 100 полных страниц и пустая — 5000 участников записаны', async () => {
  const full = fullPage();
  await withFranchise(
    { behavior: (_request, index) => page(index === 100 ? [] : full) },
    async ({ run, requests }) => {
      const result = await run();
      assert.equal(requests.length, 101);
      assert.ok(result.status === 'written');
      assert.equal(result.count, 5000);
    },
  );
});

test('Snapshots franchise: ошибки аргументов — отклонение до любого вызова порта и Requester', async () => {
  await withFranchise(
    { behavior: () => page([animeCard(1)]) },
    async ({ run, requests, fsCalls }) => {
      const bad: readonly [string, () => Promise<unknown>][] = [
        ['пустой слаг', () => run('')],
        ['слаг 65 символов', () => run('a'.repeat(65))],
        ['верхний регистр', () => run('Frieren')],
        ['дефис в слаге', () => run('fri-en')],
        ['слаг — число', () => run(42 as unknown as string)],
        ['options — null', () => run('frieren', null)],
        ['dir — пустая строка', () => run('frieren', { dir: '' })],
        ['dir с нулевым байтом', () => run('frieren', { dir: 'a\0b' })],
        ['censored — строка', () => run('frieren', { censored: 'no' as unknown as boolean })],
        [
          'чужой приоритет',
          () =>
            run('frieren', {
              priority: 'urgent' as unknown as FranchiseSnapshotOptions['priority'],
            }),
        ],
        ['signal — строка', () => run('frieren', { signal: 'nope' as unknown as AbortSignal })],
      ];
      for (const [name, attempt] of bad) {
        await assert.rejects(attempt(), ShikimoriArgumentError, name);
      }
      assert.equal(requests.length, 0);
      assert.equal(fsCalls.length, 0);
    },
  );
});

test('Snapshots franchise: dir — файл — io/mkdir; несуществующий путь с родителями создаётся', async () => {
  await withFranchise({ behavior: () => page([animeCard(1)]) }, async ({ run, dir, requests }) => {
    const file = join(dir, 'not-a-dir');
    writeFileSync(file, 'occupied');
    await assert.rejects(run('frieren', undefined, file), (error: unknown) => {
      assert.ok(error instanceof ShikimoriSnapshotError);
      assert.equal(error.kind, 'io');
      assert.equal(error.operation, 'mkdir');
      return true;
    });
    assert.equal(requests.length, 0);

    const nested = join(dir, 'deep', 'nested');
    const result = await run('frieren', undefined, nested);
    assert.ok(result.status === 'written');
    assert.equal(result.dir, resolve(nested));
    assert.ok(readFileSync(franchiseFile(nested), 'utf8').includes('"franchise": "frieren"'));
  });
});

test('Snapshots franchise: сбой записи — ошибка, временного имени нет', async () => {
  const failure = new Error('disk full');
  await withFranchise(
    {
      behavior: () => page([animeCard(1)]),
      inject: (method, path) =>
        method === 'writeAtomic' && path.endsWith('franchise-frieren.shiki') ? failure : undefined,
    },
    async ({ run, snapshotsDir }) => {
      await assert.rejects(run(), (error: unknown) => error === failure);
      await waitFor(
        () => !readdirSync(snapshotsDir).some((name) => name.endsWith('.tmp')),
        'temp files are still listed after failure',
      );
      assert.ok(!readdirSync(snapshotsDir).includes('franchise-frieren.shiki'));
    },
  );
});

test('Snapshots franchise: глубоко вложенный ответ — format_limit, файл не записан', async () => {
  const items = [animeCard(1, { deep: nestedObjects(100) })];
  await withFranchise({ behavior: () => page(items) }, async ({ run, snapshotsDir }) => {
    await assert.rejects(run(), (error: unknown) => {
      assert.ok(error instanceof ShikimoriSnapshotError);
      assert.equal(error.kind, 'format_limit');
      return true;
    });
    assert.ok(!readdirSync(snapshotsDir).includes('franchise-frieren.shiki'));
  });
});

test('Snapshots franchise: существующий файл выше потолка размера — format_limit, файл не тронут', async () => {
  const sparseBytes = 65 * 1024 * 1024;
  await withFranchise(
    { behavior: () => page([animeCard(1)]) },
    async ({ run, snapshotsDir, requests }) => {
      mkdirSync(snapshotsDir, { recursive: true });
      writeFileSync(franchiseFile(snapshotsDir), '');
      truncateSync(franchiseFile(snapshotsDir), sparseBytes);
      await assert.rejects(run(), (error: unknown) => {
        assert.ok(error instanceof ShikimoriSnapshotError);
        assert.equal(error.kind, 'format_limit');
        assert.equal(error.operation, 'read');
        assert.equal(error.path, resolve(franchiseFile(snapshotsDir)));
        return true;
      });
      assert.equal(requests.length, 0);
      assert.equal(statSync(franchiseFile(snapshotsDir)).size, sparseBytes);
    },
  );
});
