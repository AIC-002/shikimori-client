// Валидация аргументов client.snapshots.archive(): отклонения до любого
// обращения к порту ФС; валидный вызов доходит до упаковки реальной ФС
// во временной папке.

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';

import { ShikimoriArgumentError } from '../../src/errors.ts';
import { noopLogger } from '../../src/observability.ts';
import { createBoundSnapshots } from '../../src/snapshots/client.ts';
import { createNodeFs } from '../../src/snapshots/fs.ts';
import type { AnimeArchiveOptions, ShikimoriSnapshots } from '../../src/snapshots/types.ts';
import { ManualTimers } from '../helpers/manual-timers.ts';
import { fakeRequester, makeTempDir, removeTempDir, wrapFs } from '../helpers/snapshots.ts';
import { waitFor } from '../helpers/wait.ts';

interface ArchiveContext {
  readonly snapshots: ShikimoriSnapshots;
  readonly fsCalls: string[];
  readonly dir: string;
  readonly snapshotsDir: string;
}

function withArchive(body: (context: ArchiveContext) => Promise<void>): Promise<void> {
  const dir = makeTempDir();
  const snapshotsDir = join(dir, 'snapshots');
  mkdirSync(snapshotsDir);
  writeFileSync(join(snapshotsDir, '1.shiki'), 'one');
  writeFileSync(join(snapshotsDir, 'manifest.json'), '{"count":1}');
  const timers = new ManualTimers();
  const { requester } = fakeRequester(() => ({}));
  const { fs, calls } = wrapFs(createNodeFs(timers));
  const snapshots = createBoundSnapshots({ requester, logger: noopLogger, timers, fs });
  return (async () => {
    try {
      await body({ snapshots, fsCalls: calls, dir, snapshotsDir });
    } finally {
      removeTempDir(dir);
    }
  })();
}

test('Snapshots archive: ошибки аргументов — ShikimoriArgumentError, ноль вызовов порта ФС', async () => {
  await withArchive(async ({ snapshots, fsCalls, dir }) => {
    const bad: readonly [string, () => Promise<unknown>][] = [
      ['dir — число', () => snapshots.archive(42 as unknown as string)],
      ['dir — пустая строка', () => snapshots.archive('')],
      ['dir с нулевым байтом', () => snapshots.archive('a\0b')],
      ['options — число', () => snapshots.archive(dir, 5 as unknown as AnimeArchiveOptions)],
      ['options — null', () => snapshots.archive(dir, null as unknown as AnimeArchiveOptions)],
      ['path — число', () => snapshots.archive(dir, { path: 5 as unknown as string })],
      ['path — пустая строка', () => snapshots.archive(dir, { path: '' })],
      ['path с нулевым байтом', () => snapshots.archive(dir, { path: 'a\0b' })],
      [
        'signal — строка',
        () => snapshots.archive(dir, { signal: 'nope' as unknown as AbortSignal }),
      ],
      [
        'signal — обычный объект',
        () => snapshots.archive(dir, { signal: {} as unknown as AbortSignal }),
      ],
      ['dir — корень ФС без path', () => snapshots.archive(sep)],
    ];
    for (const [name, attempt] of bad) {
      await assert.rejects(attempt(), ShikimoriArgumentError, name);
    }
    assert.deepEqual(fsCalls, []);
  });
});

test('Snapshots archive: валидный вызов доходит до упаковки — архив на диске, без .tmp', async () => {
  await withArchive(async ({ snapshots, dir, snapshotsDir, fsCalls }) => {
    const controller = new AbortController();
    const result = await snapshots.archive(snapshotsDir, { signal: controller.signal });
    const archivePath = join(dir, 'snapshots.tar.gz');
    assert.deepEqual(result, {
      path: resolve(archivePath),
      entries: 2,
      bytes: statSync(archivePath).size,
    });

    const custom = join(dir, 'custom-name.tar.gz');
    const named = await snapshots.archive(snapshotsDir, { path: custom });
    assert.equal(named.path, resolve(custom));
    assert.equal(named.entries, 2);
    assert.equal(named.bytes, statSync(custom).size);

    assert.ok(fsCalls.length > 0);
    await waitFor(
      () => !readdirSync(dir).some((name) => name.endsWith('.tmp')),
      'temp files are still listed after archive',
    );
    assert.deepEqual(
      readdirSync(dir).filter((name) => name.endsWith('.tmp')),
      [],
    );
  });
});
