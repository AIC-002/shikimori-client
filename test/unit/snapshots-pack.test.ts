// Упаковка папки снапшотов: порядок записей, фильтр лишних файлов, пути по
// умолчанию, атомарная замена, ошибки приёмника и чтения, отмена. Реальная ФС
// во временной папке; оркестрация — подменой format, сбои — обёрткой порта.

import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdirSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { gunzipSync } from 'node:zlib';
import { dirname, join, resolve, sep } from 'node:path';

import { ShikimoriArgumentError, ShikimoriSnapshotError } from '../../src/errors.ts';
import { noopLogger } from '../../src/observability.ts';
import type { ArchiveEntry, ArchiveFormat, ByteSink } from '../../src/snapshots/archive/format.ts';
import { defaultArchivePath, packSnapshotDir } from '../../src/snapshots/archive/pack.ts';
import { createBoundSnapshots } from '../../src/snapshots/client.ts';
import { createNodeFs } from '../../src/snapshots/fs.ts';
import type { SnapshotFs, WriteSink } from '../../src/snapshots/fs.ts';
import { ManualTimers } from '../helpers/manual-timers.ts';
import { fakeRequester, makeTempDir, removeTempDir, wrapFs } from '../helpers/snapshots.ts';
import { waitFor } from '../helpers/wait.ts';
import { readTar } from '../helpers/archive-reader.ts';

interface PackContext {
  readonly snapshotsDir: string;
  readonly output: string;
  readonly timers: ManualTimers;
}

function withSnapshotsDir(files: readonly [string, string][]): PackContext {
  const dir = makeTempDir();
  const snapshotsDir = join(dir, 'snapshots');
  mkdirSync(snapshotsDir);
  for (const [name, text] of files) {
    writeFileSync(join(snapshotsDir, name), text);
  }
  return { snapshotsDir, output: join(dir, 'snapshots.tar.gz'), timers: new ManualTimers() };
}

function namesFormat(into: string[]): ArchiveFormat {
  return {
    extension: '.tar.gz',
    async write(entries) {
      for await (const entry of entries) {
        into.push(entry.name);
      }
      return { entries: into.length, bytes: 0, unpackedBytes: 0 };
    },
  };
}

function noTmpFiles(near: string): string[] {
  return readdirSync(dirname(near)).filter((name) => name.endsWith('.tmp'));
}

// Антивирус на Windows держит дескриптор свежего файла: запись каталога видна
// ещё короткое время после rm, поэтому отсутствие .tmp ждём по факту
async function waitForNoTmp(near: string): Promise<void> {
  await waitFor(() => noTmpFiles(near).length === 0, 'temp files are still listed after removal');
  assert.deepEqual(noTmpFiles(near), []);
}

async function readFileText(path: string): Promise<string> {
  return readFile(path, 'utf8');
}

async function readFileBytes(path: string): Promise<Buffer> {
  return readFile(path);
}

test('Snapshots pack: порядок — manifest.json первым, далее по возрастанию числового id', async () => {
  const context = withSnapshotsDir([
    ['5114.shiki', 'five thousand one hundred fourteen'],
    ['7.shiki', 'seven'],
    ['1.shiki', 'one'],
    ['manifest.json', '{"count":3}'],
  ]);
  try {
    const names: string[] = [];
    const result = await packSnapshotDir({
      dir: context.snapshotsDir,
      output: context.output,
      fs: createNodeFs(context.timers),
      timers: context.timers,
      format: namesFormat(names),
    });
    assert.deepEqual(names, ['manifest.json', '1.shiki', '7.shiki', '5114.shiki']);
    assert.deepEqual(result, {
      path: resolve(context.output),
      entries: 4,
      bytes: 0,
    });
  } finally {
    removeTempDir(dirname(context.snapshotsDir));
  }
});

test('Snapshots pack: файлы франшиз — после снапшотов тайтлов, по возрастанию слага', async () => {
  const context = withSnapshotsDir([
    ['manifest.json', '{"count":2}'],
    ['5114.shiki', 'five thousand one hundred fourteen'],
    ['1.shiki', 'one'],
    ['franchise-b.shiki', 'franchise b'],
    ['franchise-a.shiki', 'franchise a'],
    ['franchise-A.shiki', 'uppercase slug is foreign'],
    ['franchise-a.b.shiki', 'dot in slug is foreign'],
    ['franchise-x.txt', 'wrong extension is foreign'],
  ]);
  const dir = dirname(context.snapshotsDir);
  try {
    const names: string[] = [];
    const result = await packSnapshotDir({
      dir: context.snapshotsDir,
      output: context.output,
      fs: createNodeFs(context.timers),
      timers: context.timers,
      format: namesFormat(names),
    });
    assert.deepEqual(names, [
      'manifest.json',
      '1.shiki',
      '5114.shiki',
      'franchise-a.shiki',
      'franchise-b.shiki',
    ]);
    assert.deepEqual(result, {
      path: resolve(context.output),
      entries: 5,
      bytes: 0,
    });
  } finally {
    removeTempDir(dir);
  }
});

test('Snapshots pack: чужие файлы, каталоги и симлинки в архив не попадают', async () => {
  const context = withSnapshotsDir([
    ['1.shiki', 'one'],
    ['manifest.json', '{}'],
    ['notes.txt', 'keep me'],
    ['abc.shiki', 'not a snapshot name'],
    ['09.shiki', 'leading zero is not an id'],
    ['5114.json', '{}'],
  ]);
  const dir = dirname(context.snapshotsDir);
  try {
    mkdirSync(join(context.snapshotsDir, 'nested'));
    writeFileSync(join(dir, 'symlink-target.txt'), 'target');
    let hasSymlink = true;
    try {
      symlinkSync(
        join(dir, 'symlink-target.txt'),
        join(context.snapshotsDir, 'linked.shiki'),
        'file',
      );
    } catch (error) {
      // Windows без режима разработчика запрещает файловые симлинки (EPERM)
      if ((error as NodeJS.ErrnoException).code === 'EPERM') {
        hasSymlink = false;
      } else {
        throw error;
      }
    }
    const names: string[] = [];
    await packSnapshotDir({
      dir: context.snapshotsDir,
      output: context.output,
      fs: createNodeFs(context.timers),
      timers: context.timers,
      format: namesFormat(names),
    });
    assert.deepEqual(names, ['manifest.json', '1.shiki']);
    // соседние файлы не тронуты
    assert.equal(await readFileText(join(context.snapshotsDir, 'notes.txt')), 'keep me');
    if (hasSymlink) {
      assert.ok(!names.includes('linked.shiki'));
    }
  } finally {
    removeTempDir(dir);
  }
});

test('Snapshots pack: defaultArchivePath — <dir>.tar.gz рядом; корень ФС — undefined', () => {
  const dir = makeTempDir();
  try {
    const snapshotsDir = join(dir, 'snapshots');
    assert.equal(defaultArchivePath(snapshotsDir), join(dir, 'snapshots.tar.gz'));
    assert.equal(defaultArchivePath(resolve(snapshotsDir)), join(dir, 'snapshots.tar.gz'));
  } finally {
    removeTempDir(dir);
  }
  assert.equal(defaultArchivePath(sep), undefined);
});

test('Snapshots pack: archive корня ФС без явного пути — ошибка аргумента до I/O', async () => {
  const { requester } = fakeRequester(() => ({}));
  const snapshots = createBoundSnapshots({
    requester,
    logger: noopLogger,
    timers: new ManualTimers(),
  });
  await assert.rejects(
    snapshots.archive(sep),
    (error: unknown) => error instanceof ShikimoriArgumentError,
  );
});

test('Snapshots pack: пустая папка — архив без записей, поток — два нулевых блока', async () => {
  const context = withSnapshotsDir([]);
  const dir = dirname(context.snapshotsDir);
  try {
    const result = await packSnapshotDir({
      dir: context.snapshotsDir,
      output: context.output,
      fs: createNodeFs(context.timers),
      timers: context.timers,
    });
    assert.equal(result.entries, 0);
    const unpacked = gunzipSync(await readFileBytes(context.output));
    assert.equal(unpacked.length, 1024);
    assert.ok(
      unpacked.every((byte) => byte === 0),
      'unpacked stream must be two zero blocks',
    );
    assert.equal(result.bytes, statSync(context.output).size);
    assert.equal(result.path, resolve(context.output));
    await waitForNoTmp(context.output);
  } finally {
    removeTempDir(dir);
  }
});

test('Snapshots pack: TAR_GZ — архив читается парсером, манифест первым, существующий файл заменён', async () => {
  const context = withSnapshotsDir([
    ['1.shiki', 'one'],
    ['manifest.json', '{"count":1}'],
  ]);
  const dir = dirname(context.snapshotsDir);
  try {
    writeFileSync(context.output, 'stale archive bytes');
    const result = await packSnapshotDir({
      dir: context.snapshotsDir,
      output: context.output,
      fs: createNodeFs(context.timers),
      timers: context.timers,
    });
    const entries = readTar(gunzipSync(await readFileBytes(context.output)));
    assert.deepEqual(
      entries.map((entry) => [entry.name, entry.data.toString('utf8')]),
      [
        ['manifest.json', '{"count":1}'],
        ['1.shiki', 'one'],
      ],
    );
    assert.equal(result.entries, 2);
    assert.equal(result.bytes, statSync(context.output).size);
    assert.equal(result.path, resolve(context.output));
    await waitForNoTmp(context.output);
  } finally {
    removeTempDir(dir);
  }
});

test('Snapshots pack: ошибка приёмника — io/archive, временное имя удалено', async () => {
  const context = withSnapshotsDir([
    ['1.shiki', 'one'],
    ['manifest.json', '{}'],
  ]);
  const dir = dirname(context.snapshotsDir);
  try {
    const boom = new Error('sink failed after first chunk');
    const failingFormat: ArchiveFormat = {
      extension: '.tar.gz',
      async write(entries, sink: ByteSink) {
        void entries;
        await sink.write(Buffer.from('partial bytes'));
        throw boom;
      },
    };
    await assert.rejects(
      packSnapshotDir({
        dir: context.snapshotsDir,
        output: context.output,
        fs: createNodeFs(context.timers),
        timers: context.timers,
        format: failingFormat,
      }),
      (error: unknown) => {
        assert.ok(error instanceof ShikimoriSnapshotError);
        assert.equal(error.kind, 'io');
        assert.equal(error.operation, 'archive');
        assert.equal(error.path, resolve(context.output));
        assert.equal(error.cause, boom);
        return true;
      },
    );
    await waitForNoTmp(context.output);
    assert.ok(!readdirSync(dir).includes('snapshots.tar.gz'));
  } finally {
    removeTempDir(dir);
  }
});

test('Snapshots pack: createFile с EEXIST — io/archive, чужой временный файл не удаляется', async () => {
  const context = withSnapshotsDir([
    ['1.shiki', 'one'],
    ['manifest.json', '{}'],
  ]);
  const dir = dirname(context.snapshotsDir);
  try {
    // путь занят чужим файлом: 'wx' даёт EEXIST до создания приёмника
    const eexist = Object.assign(new Error('EEXIST: temp path is occupied'), { code: 'EEXIST' });
    const { fs, calls } = wrapFs(createNodeFs(context.timers), (method) =>
      method === 'createFile' ? eexist : undefined,
    );
    await assert.rejects(
      packSnapshotDir({
        dir: context.snapshotsDir,
        output: context.output,
        fs,
        timers: context.timers,
      }),
      (error: unknown) => {
        assert.ok(error instanceof ShikimoriSnapshotError);
        assert.equal(error.kind, 'io');
        assert.equal(error.operation, 'archive');
        assert.equal(error.path, resolve(context.output));
        assert.equal(error.cause, eexist);
        return true;
      },
    );
    assert.equal(calls.filter((entry) => entry.startsWith('remove')).length, 0);
    await waitForNoTmp(context.output);
    assert.ok(!readdirSync(dir).includes('snapshots.tar.gz'));
  } finally {
    removeTempDir(dir);
  }
});

test('Snapshots pack: файл исчез между листингом и чтением — io/read, не пропуск', async () => {
  const context = withSnapshotsDir([
    ['1.shiki', 'one'],
    ['manifest.json', '{}'],
  ]);
  const dir = dirname(context.snapshotsDir);
  try {
    const { fs } = wrapFs(createNodeFs(context.timers), (method, path) => {
      if (method === 'readFile' && path.endsWith('1.shiki')) {
        rmSync(path, { force: true });
      }
      return undefined;
    });
    const names: string[] = [];
    await assert.rejects(
      packSnapshotDir({
        dir: context.snapshotsDir,
        output: context.output,
        fs,
        timers: context.timers,
        format: namesFormat(names),
      }),
      (error: unknown) => {
        assert.ok(error instanceof ShikimoriSnapshotError);
        assert.equal(error.kind, 'io');
        assert.equal(error.operation, 'read');
        assert.equal(error.path, resolve(join(context.snapshotsDir, '1.shiki')));
        return true;
      },
    );
    // манифест успел прочитаться, сбойного файла в архиве нет
    assert.deepEqual(names, ['manifest.json']);
    await waitForNoTmp(context.output);
  } finally {
    removeTempDir(dir);
  }
});

test('Snapshots pack: уже отменённый signal — reason как есть, порта ФС не касались', async () => {
  const context = withSnapshotsDir([['1.shiki', 'one']]);
  const dir = dirname(context.snapshotsDir);
  try {
    const { fs, calls } = wrapFs(createNodeFs(context.timers));
    const reason = new Error('cancelled before pack');
    const controller = new AbortController();
    controller.abort(reason);
    await assert.rejects(
      packSnapshotDir({
        dir: context.snapshotsDir,
        output: context.output,
        fs,
        timers: context.timers,
        signal: controller.signal,
      }),
      (error: unknown) => error === reason,
    );
    assert.equal(calls.length, 0);
    assert.ok(!readdirSync(dir).includes('snapshots.tar.gz'));
  } finally {
    removeTempDir(dir);
  }
});

test('Snapshots pack: отмена на первом чанке приёмника — отклонение самим reason, .tmp удалён', async () => {
  const context = withSnapshotsDir([]);
  const dir = dirname(context.snapshotsDir);
  // несжимаемые данные: deflate выдаёт байты задолго до конца потока
  const payloads = [randomBytes(300_000), randomBytes(300_000), randomBytes(300_000)];
  const names = ['1.shiki', '2.shiki', '3.shiki'];
  try {
    for (const [index, name] of names.entries()) {
      writeFileSync(join(context.snapshotsDir, name), payloads[index] ?? Buffer.alloc(0));
    }
    const reason = new Error('cancelled mid archive');
    const controller = new AbortController();
    const base = createNodeFs(context.timers);
    let abortedYet = false;
    const fs: SnapshotFs = {
      mkdir: (target) => base.mkdir(target),
      readdir: (target) => base.readdir(target),
      readFile: (target) => base.readFile(target),
      writeAtomic: (target, data, signal) => base.writeAtomic(target, data, signal),
      rename: (temp, target, signal) => base.rename(temp, target, signal),
      remove: (target) => base.remove(target),
      async createFile(target) {
        const sink: WriteSink = await base.createFile(target);
        return {
          async write(chunk: Buffer): Promise<void> {
            if (!abortedYet) {
              abortedYet = true;
              controller.abort(reason);
            }
            return sink.write(chunk);
          },
          close: () => sink.close(),
        };
      },
    };
    await assert.rejects(
      packSnapshotDir({
        dir: context.snapshotsDir,
        output: context.output,
        fs,
        timers: context.timers,
        signal: controller.signal,
      }),
      (error: unknown) => {
        assert.equal(error, reason);
        assert.ok(
          !(error instanceof Error && (error as NodeJS.ErrnoException).code === 'ABORT_ERR'),
          'rejection must be the abort reason itself, not AbortError',
        );
        return true;
      },
    );
    await waitForNoTmp(context.output);
    assert.ok(!readdirSync(dir).includes('snapshots.tar.gz'));
  } finally {
    removeTempDir(dir);
  }
});

test('Snapshots pack: отмена между close приёмника и rename — reason, ни .tmp, ни архива', async () => {
  const context = withSnapshotsDir([
    ['1.shiki', 'one'],
    ['manifest.json', '{}'],
  ]);
  const dir = dirname(context.snapshotsDir);
  try {
    const reason = new Error('cancelled between close and rename');
    const controller = new AbortController();
    const base = createNodeFs(context.timers);
    let renames = 0;
    const fs: SnapshotFs = {
      mkdir: (target) => base.mkdir(target),
      readdir: (target) => base.readdir(target),
      readFile: (target) => base.readFile(target),
      writeAtomic: (target, data, signal) => base.writeAtomic(target, data, signal),
      // отмена приходит, когда приёмник уже закрыт, но проверка сигнала
      // упаковщика ещё не выполнена
      createFile: async (target) => {
        const sink = await base.createFile(target);
        return {
          write: (chunk) => sink.write(chunk),
          close: async () => {
            await sink.close();
            controller.abort(reason);
          },
        };
      },
      rename: (temp, target, signal) => {
        renames += 1;
        return base.rename(temp, target, signal);
      },
      remove: (target) => base.remove(target),
    };
    await assert.rejects(
      packSnapshotDir({
        dir: context.snapshotsDir,
        output: context.output,
        fs,
        timers: context.timers,
        signal: controller.signal,
      }),
      (error: unknown) => error === reason,
    );
    assert.equal(renames, 0, 'архив не должен быть переименован после отмены');
    await waitForNoTmp(context.output);
    assert.ok(!readdirSync(dir).includes('snapshots.tar.gz'));
  } finally {
    removeTempDir(dir);
  }
});

test('Snapshots pack: записи передаются формату как AsyncIterable, данные не искажаются', async () => {
  const context = withSnapshotsDir([
    ['1.shiki', 'one'],
    ['manifest.json', '{"count":1}'],
  ]);
  const dir = dirname(context.snapshotsDir);
  try {
    const seen: ArchiveEntry[] = [];
    const format: ArchiveFormat = {
      extension: '.tar.gz',
      async write(entries, sink) {
        for await (const entry of entries) {
          seen.push({ name: entry.name, data: Buffer.from(entry.data) });
        }
        await sink.write(Buffer.alloc(0));
        return { entries: seen.length, bytes: 0, unpackedBytes: 0 };
      },
    };
    await packSnapshotDir({
      dir: context.snapshotsDir,
      output: context.output,
      fs: createNodeFs(context.timers),
      timers: context.timers,
      format,
    });
    assert.deepEqual(
      seen.map((entry) => [entry.name, entry.data.toString('utf8')]),
      [
        ['manifest.json', '{"count":1}'],
        ['1.shiki', 'one'],
      ],
    );
  } finally {
    removeTempDir(dir);
  }
});
