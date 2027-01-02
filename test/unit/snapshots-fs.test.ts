// Порт файловой системы снапшотов: атомарная запись с ретреями rename — на
// реальной ФС во временной папке и через шов ops; чтение и каталог — реальные случаи.

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  closeSync,
  constants as fsConstants,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { rename as fsRename, rm, writeFile as fsWriteFile, open as fsOpen } from 'node:fs/promises';
import { join, resolve } from 'node:path';

import { ShikimoriSnapshotError, systemErrorCode } from '../../src/errors.ts';
import { ANIME_SNAPSHOT_FILE_MAX_BYTES } from '../../src/snapshots/format.ts';
import { createNodeFs, readOpenFlag } from '../../src/snapshots/fs.ts';
import type { NodeFileOps, SnapshotDirectoryEntry } from '../../src/snapshots/fs.ts';
import { ManualTimers, settleByManualTicks } from '../helpers/manual-timers.ts';
import { makeTempDir, removeTempDir } from '../helpers/snapshots.ts';
import { waitFor } from '../helpers/wait.ts';

function nodeError(code: string): NodeJS.ErrnoException {
  return Object.assign(new Error(`injected ${code}`), { code });
}

function assertSnapshotIo(
  error: unknown,
  operation: 'mkdir' | 'readdir' | 'read' | 'write' | 'rename' | 'archive',
  path: string,
): void {
  assert.ok(
    error instanceof ShikimoriSnapshotError,
    `expected ShikimoriSnapshotError, got ${String(error)}`,
  );
  assert.equal(error.kind, 'io');
  assert.equal(error.operation, operation);
  assert.equal(error.path, path);
}

// Реальные операции node:fs с подмешиваемыми сбоями; attempt — номер попытки
// операции (временное имя меняется между попытками writeFile).
function flakyOps(
  fail: (op: 'writeFile' | 'rename', path: string, attempt: number) => Error | undefined,
): { ops: NodeFileOps; log: string[] } {
  const log: string[] = [];
  const attempt = (op: string, path: string): number => {
    const number = 1 + log.filter((entry) => entry.startsWith(`${op} `)).length;
    log.push(`${op} ${path}`);
    return number;
  };
  const ops: NodeFileOps = {
    async writeFile(file, data, options) {
      const error = fail('writeFile', file, attempt('writeFile', file));
      if (error !== undefined) {
        throw error;
      }
      await fsWriteFile(file, data, options);
    },
    async open(file, options) {
      const handle = await fsOpen(file, options.flag);
      return {
        async write(data: Buffer): Promise<void> {
          await handle.write(data);
        },
        close(): Promise<void> {
          return handle.close();
        },
      };
    },
    async openForRead(file, options) {
      const handle = await fsOpen(file, options.flag);
      return {
        async stat() {
          return handle.stat();
        },
        async read(buffer: Buffer, offset: number, length: number, position: number) {
          const result = await handle.read(buffer, offset, length, position);
          return result.bytesRead;
        },
        close() {
          return handle.close();
        },
      };
    },
    async rename(from, to) {
      const error = fail('rename', to, attempt('rename', to));
      if (error !== undefined) {
        throw error;
      }
      await fsRename(from, to);
    },
    async remove(file) {
      log.push(`remove ${file}`);
      await rm(file, { force: true });
    },
  };
  return { ops, log };
}

// Шов чтения с поддельными атрибутами файла: проверки до чтения — без реальной ФС.
function readOps(stat: { isFile: boolean; size: number }): {
  ops: NodeFileOps;
  probe: { reads: number; closed: boolean };
} {
  const probe = { reads: 0, closed: false };
  const ops: NodeFileOps = {
    writeFile() {
      throw new Error('unexpected writeFile');
    },
    open() {
      throw new Error('unexpected open');
    },
    openForRead() {
      return Promise.resolve({
        stat() {
          return Promise.resolve({ isFile: () => stat.isFile, size: stat.size });
        },
        read() {
          probe.reads += 1;
          throw new Error('read must not run');
        },
        close() {
          probe.closed = true;
          return Promise.resolve();
        },
      });
    },
    rename() {
      throw new Error('unexpected rename');
    },
    remove() {
      throw new Error('unexpected remove');
    },
  };
  return { ops, probe };
}

// Шов чтения, где дескриптор отдаёт content независимо от size из stat:
// расхождение размеров на реальном обычном файле не воспроизвести.
function sizedReadOps(
  stat: { isFile: boolean; size: number },
  content: Buffer,
): {
  ops: NodeFileOps;
  probe: { reads: number; closed: boolean };
  flags: (number | string)[];
} {
  const probe = { reads: 0, closed: false };
  const flags: (number | string)[] = [];
  const ops: NodeFileOps = {
    writeFile() {
      throw new Error('unexpected writeFile');
    },
    open() {
      throw new Error('unexpected open');
    },
    openForRead(_file, options) {
      flags.push(options.flag);
      return Promise.resolve({
        stat() {
          return Promise.resolve({ isFile: () => stat.isFile, size: stat.size });
        },
        read(buffer, offset, length, position) {
          probe.reads += 1;
          const end = Math.min(position + length, content.length);
          const count = Math.max(end - position, 0);
          content.copy(buffer, offset, position, end);
          return Promise.resolve(count);
        },
        close() {
          probe.closed = true;
          return Promise.resolve();
        },
      });
    },
    rename() {
      throw new Error('unexpected rename');
    },
    remove() {
      throw new Error('unexpected remove');
    },
  };
  return { ops, probe, flags };
}

function tmpFiles(dir: string): string[] {
  return readdirSync(dir).filter((name) => name.endsWith('.tmp'));
}

test('Snapshots fs: writeAtomic заменяет существующий файл и не оставляет .tmp', async () => {
  const dir = makeTempDir();
  try {
    const fs = createNodeFs(new ManualTimers());
    const target = join(dir, '1.shiki');
    writeFileSync(target, 'old');
    await fs.writeAtomic(target, Buffer.from('new'));
    assert.equal(readFileSync(target, 'utf8'), 'new');
    await waitFor(
      () => tmpFiles(dir).length === 0,
      'temp files are still listed after atomic write',
    );
    assert.deepEqual(tmpFiles(dir), []);
  } finally {
    removeTempDir(dir);
  }
});

test('Snapshots fs: mkdir создаёт путь с родителями, поверх файла — io/mkdir', async () => {
  const dir = makeTempDir();
  try {
    const fs = createNodeFs(new ManualTimers());
    const nested = join(dir, 'a', 'b', 'c');
    await fs.mkdir(nested);
    assert.ok(existsSync(nested));
    // повторный mkdir существующего каталога — не ошибка
    await fs.mkdir(nested);

    const file = join(dir, 'occupied');
    writeFileSync(file, 'x');
    await assert.rejects(fs.mkdir(file), (error: unknown) => {
      assertSnapshotIo(error, 'mkdir', file);
      return true;
    });
  } finally {
    removeTempDir(dir);
  }
});

test('Snapshots fs: readFile при ENOENT — undefined, на каталоге — io/read', async () => {
  const dir = makeTempDir();
  try {
    const fs = createNodeFs(new ManualTimers());
    assert.equal(await fs.readFile(join(dir, 'nope.shiki')), undefined);
    await assert.rejects(fs.readFile(dir), (error: unknown) => {
      assertSnapshotIo(error, 'read', dir);
      return true;
    });
  } finally {
    removeTempDir(dir);
  }
});

test('Snapshots fs: файл выше потолка размера — format_limit, чтения не было', async () => {
  const dir = makeTempDir();
  try {
    const target = join(dir, '1.shiki');
    writeFileSync(target, 'x');
    const { ops, probe } = readOps({ isFile: true, size: ANIME_SNAPSHOT_FILE_MAX_BYTES + 1 });
    const fs = createNodeFs(new ManualTimers(), ops);
    await assert.rejects(fs.readFile(target), (error: unknown) => {
      assert.ok(error instanceof ShikimoriSnapshotError);
      assert.equal(error.kind, 'format_limit');
      assert.equal(error.operation, 'read');
      assert.equal(error.path, resolve(target));
      assert.equal(error.retryable, false);
      assert.equal(systemErrorCode(error), 'ERR_SNAPSHOT_FILE_TOO_LARGE');
      return true;
    });
    assert.equal(probe.reads, 0);
    assert.equal(probe.closed, true);
  } finally {
    removeTempDir(dir);
  }
});

test('Snapshots fs: не обычный файл — io/read с кодом первопричины', async () => {
  const dir = makeTempDir();
  try {
    const target = join(dir, '1.shiki');
    const { ops, probe } = readOps({ isFile: false, size: 8 });
    const fs = createNodeFs(new ManualTimers(), ops);
    await assert.rejects(fs.readFile(target), (error: unknown) => {
      assertSnapshotIo(error, 'read', resolve(target));
      assert.equal(systemErrorCode(error), 'ERR_SNAPSHOT_NOT_REGULAR_FILE');
      return true;
    });
    assert.equal(probe.reads, 0);
    assert.equal(probe.closed, true);
  } finally {
    removeTempDir(dir);
  }
});

// Значение сверяется с константами текущего рантайма: на POSIX это настоящая
// проверка величины флага, на Windows — исполнение ветки.
test('Snapshots fs: флаг чтения — r на win32, O_RDONLY|O_NONBLOCK на POSIX', () => {
  assert.equal(readOpenFlag('win32'), 'r');
  assert.equal(readOpenFlag('linux'), fsConstants.O_RDONLY | fsConstants.O_NONBLOCK);
  assert.equal(readOpenFlag('darwin'), fsConstants.O_RDONLY | fsConstants.O_NONBLOCK);
});

test('Snapshots fs: readFile открывает файл с флагом readOpenFlag своей платформы', async () => {
  const dir = makeTempDir();
  try {
    const target = join(dir, '1.shiki');
    const { ops, flags } = sizedReadOps({ isFile: true, size: 7 }, Buffer.from('payload'));
    const fs = createNodeFs(new ManualTimers(), ops);
    const bytes = await fs.readFile(target);
    assert.deepEqual(flags, [readOpenFlag(process.platform)]);
    assert.equal(bytes?.toString('utf8'), 'payload');
    assert.equal(flags.length, 1);
  } finally {
    removeTempDir(dir);
  }
});

test('Snapshots fs: файл вырос после fstat — дочитывается ровно size из fstat', async () => {
  const dir = makeTempDir();
  try {
    const target = join(dir, '1.shiki');
    const { ops, probe } = sizedReadOps({ isFile: true, size: 4 }, Buffer.from('12345678'));
    const fs = createNodeFs(new ManualTimers(), ops);
    const bytes = await fs.readFile(target);
    assert.equal(bytes?.length, 4);
    assert.equal(bytes?.toString('utf8'), '1234');
    assert.equal(probe.reads, 1);
    assert.equal(probe.closed, true);
  } finally {
    removeTempDir(dir);
  }
});

test('Snapshots fs: файл уменьшился после fstat — отдаются фактические байты', async () => {
  const dir = makeTempDir();
  try {
    const target = join(dir, '1.shiki');
    const { ops, probe } = sizedReadOps({ isFile: true, size: 8 }, Buffer.from('123'));
    const fs = createNodeFs(new ManualTimers(), ops);
    const bytes = await fs.readFile(target);
    assert.equal(bytes?.length, 3);
    assert.equal(bytes?.toString('utf8'), '123');
    assert.equal(probe.reads, 2);

    const empty = sizedReadOps({ isFile: true, size: 8 }, Buffer.alloc(0));
    const fsEmpty = createNodeFs(new ManualTimers(), empty.ops);
    const emptyBytes = await fsEmpty.readFile(target);
    assert.equal(emptyBytes?.length, 0);
    assert.equal(empty.probe.reads, 1);
  } finally {
    removeTempDir(dir);
  }
});

test('Snapshots fs: readdir на файле — io/readdir, записи каталога — name и isFile', async () => {
  const dir = makeTempDir();
  try {
    const fs = createNodeFs(new ManualTimers());
    writeFileSync(join(dir, '1.shiki'), 'x');
    mkdirSync(join(dir, 'sub'));
    const entries: readonly SnapshotDirectoryEntry[] = await fs.readdir(dir);
    assert.deepEqual(
      entries.map((entry) => `${entry.isFile ? 'f' : 'd'}:${entry.name}`),
      ['f:1.shiki', 'd:sub'],
    );
    await assert.rejects(fs.readdir(join(dir, '1.shiki')), (error: unknown) => {
      assertSnapshotIo(error, 'readdir', join(dir, '1.shiki'));
      return true;
    });
  } finally {
    removeTempDir(dir);
  }
});

test('Snapshots fs: отменённый до вызова signal — reason как есть, файла нет', async () => {
  const dir = makeTempDir();
  try {
    const fs = createNodeFs(new ManualTimers());
    const target = join(dir, '1.shiki');
    const reason = new Error('aborted before write');
    const controller = new AbortController();
    controller.abort(reason);
    await assert.rejects(
      fs.writeAtomic(target, Buffer.from('new'), controller.signal),
      (error: unknown) => error === reason,
    );
    await waitFor(
      () => readdirSync(dir).length === 0,
      'directory is not empty after aborted write',
    );
    assert.deepEqual(readdirSync(dir), []);
  } finally {
    removeTempDir(dir);
  }
});

test('Snapshots fs: EPERM на rename — паузы 20 и 50 мс по tick(), успех с третьей попытки', async () => {
  const dir = makeTempDir();
  try {
    const timers = new ManualTimers();
    const { ops } = flakyOps((op, _path, attempt) =>
      op === 'rename' && attempt <= 2 ? nodeError('EPERM') : undefined,
    );
    const fs = createNodeFs(timers, ops);
    const target = join(dir, '1.shiki');
    const pending = fs.writeAtomic(target, Buffer.from('new'));
    let settled = false;
    pending.then(
      () => {
        settled = true;
      },
      () => {
        settled = true;
      },
    );
    await waitFor(() => timers.pending > 0, 'first rename pause did not register');
    // пауза 20 мс: без тиков промис не двигается
    for (let round = 0; round < 20; round += 1) {
      await new Promise((resolve) => {
        setImmediate(resolve);
      });
    }
    assert.equal(settled, false);
    timers.tick(20);
    await waitFor(() => timers.pending > 0, 'second rename pause did not register');
    timers.tick(50);
    await pending;
    assert.equal(readFileSync(target, 'utf8'), 'new');
    await waitFor(
      () => tmpFiles(dir).length === 0,
      'temp files are still listed after atomic write',
    );
    assert.deepEqual(tmpFiles(dir), []);
  } finally {
    removeTempDir(dir);
  }
});

test('Snapshots fs: EACCES на rename — ретреи исчерпаны, io/rename и удалённый .tmp', async () => {
  const dir = makeTempDir();
  try {
    const timers = new ManualTimers();
    const { ops, log } = flakyOps((op) => (op === 'rename' ? nodeError('EACCES') : undefined));
    const fs = createNodeFs(timers, ops);
    const target = join(dir, '1.shiki');
    await assert.rejects(
      settleByManualTicks(timers, fs.writeAtomic(target, Buffer.from('new'))),
      (error: unknown) => {
        assertSnapshotIo(error, 'rename', target);
        return true;
      },
    );
    // четыре попытки rename: первая и три повтора
    assert.equal(log.filter((entry) => entry.startsWith('rename ')).length, 4);
    await waitFor(
      () => tmpFiles(dir).length === 0,
      'temp files are still listed after failed write',
    );
    assert.deepEqual(tmpFiles(dir), []);
  } finally {
    removeTempDir(dir);
  }
});

test('Snapshots fs: сбой записи временного файла — io/write без rename', async () => {
  const dir = makeTempDir();
  try {
    const timers = new ManualTimers();
    const { ops } = flakyOps((op) => (op === 'writeFile' ? nodeError('EACCES') : undefined));
    const fs = createNodeFs(timers, ops);
    const target = join(dir, '1.shiki');
    await assert.rejects(fs.writeAtomic(target, Buffer.from('new')), (error: unknown) => {
      assertSnapshotIo(error, 'write', target);
      return true;
    });
    await waitFor(() => readdirSync(dir).length === 0, 'directory is not empty after failed write');
    assert.deepEqual(readdirSync(dir), []);
  } finally {
    removeTempDir(dir);
  }
});

test('Snapshots fs: коллизия имени временного файла — новая попытка с новым именем', async () => {
  const dir = makeTempDir();
  try {
    const timers = new ManualTimers();
    const { ops, log } = flakyOps((op, _path, attempt) =>
      op === 'writeFile' && attempt <= 2 ? nodeError('EEXIST') : undefined,
    );
    const fs = createNodeFs(timers, ops);
    const target = join(dir, '1.shiki');
    await fs.writeAtomic(target, Buffer.from('new'));
    assert.equal(readFileSync(target, 'utf8'), 'new');
    assert.equal(log.filter((entry) => entry.startsWith('writeFile ')).length, 3);
    await waitFor(
      () => tmpFiles(dir).length === 0,
      'temp files are still listed after atomic write',
    );
    assert.deepEqual(tmpFiles(dir), []);
  } finally {
    removeTempDir(dir);
  }
});

test('Snapshots fs: исчерпание попыток EEXIST — io/write, чужой временный файл не удаляется', async () => {
  const dir = makeTempDir();
  try {
    const timers = new ManualTimers();
    // каждый путь занят чужим файлом: 'wx' даёт EEXIST, попытки исчерпываются
    const { ops, log } = flakyOps((op) => (op === 'writeFile' ? nodeError('EEXIST') : undefined));
    const fs = createNodeFs(timers, ops);
    const target = join(dir, '1.shiki');
    await assert.rejects(fs.writeAtomic(target, Buffer.from('new')), (error: unknown) => {
      assertSnapshotIo(error, 'write', target);
      return true;
    });
    assert.equal(log.filter((entry) => entry.startsWith('writeFile ')).length, 3);
    assert.equal(log.filter((entry) => entry.startsWith('remove')).length, 0);
  } finally {
    removeTempDir(dir);
  }
});

test('Snapshots fs: отмена во время паузы rename — reason и чистый каталог', async () => {
  const dir = makeTempDir();
  try {
    const timers = new ManualTimers();
    const { ops } = flakyOps((op) => (op === 'rename' ? nodeError('EPERM') : undefined));
    const fs = createNodeFs(timers, ops);
    const target = join(dir, '1.shiki');
    const controller = new AbortController();
    const reason = new Error('aborted mid retry');
    const observed = fs.writeAtomic(target, Buffer.from('new'), controller.signal).then(
      () => assert.fail('write must reject after abort'),
      (error: unknown) => error,
    );
    await waitFor(() => timers.pending > 0, 'rename pause did not register');
    controller.abort(reason);
    assert.equal(await observed, reason);
    await waitFor(
      () => readdirSync(dir).length === 0,
      'directory is not empty after aborted write',
    );
    assert.deepEqual(readdirSync(dir), []);
  } finally {
    removeTempDir(dir);
  }
});

test(
  'Snapshots fs: Windows — цель, открытая с r+, держит rename до финальной ошибки',
  { skip: process.platform !== 'win32' },
  async () => {
    const dir = makeTempDir();
    try {
      const timers = new ManualTimers();
      const fs = createNodeFs(timers);
      const target = join(dir, '1.shiki');
      writeFileSync(target, 'old');
      const handle = openSync(target, 'r+');
      try {
        await assert.rejects(
          settleByManualTicks(timers, fs.writeAtomic(target, Buffer.from('new'))),
          (error: unknown) => {
            assertSnapshotIo(error, 'rename', target);
            return true;
          },
        );
        await waitFor(
          () => tmpFiles(dir).length === 0,
          'temp files are still listed after failed write',
        );
        assert.deepEqual(tmpFiles(dir), []);
      } finally {
        closeSync(handle);
      }
      await fs.writeAtomic(target, Buffer.from('new'));
      assert.equal(readFileSync(target, 'utf8'), 'new');
    } finally {
      removeTempDir(dir);
    }
  },
);

test('Snapshots fs: createFile пишет чанки, rename переносит, remove удаляет', async () => {
  const dir = makeTempDir();
  try {
    const fs = createNodeFs(new ManualTimers());
    const temp = join(dir, 'archive.tar.gz.tmp');
    const sink = await fs.createFile(temp);
    await sink.write(Buffer.from('chunk1'));
    await sink.write(Buffer.from('chunk2'));
    await sink.close();
    await fs.rename(temp, join(dir, 'archive.tar.gz'));
    assert.equal(readFileSync(join(dir, 'archive.tar.gz'), 'utf8'), 'chunk1chunk2');
    await fs.remove(join(dir, 'archive.tar.gz'));
    await waitFor(() => readdirSync(dir).length === 0, 'directory is not empty after remove');
    assert.deepEqual(readdirSync(dir), []);
    await fs.remove(join(dir, 'missing-file')); // force: отсутствие — не ошибка
  } finally {
    removeTempDir(dir);
  }
});

test('Snapshots fs: createFile на существующем пути — io/archive (EEXIST через wx)', async () => {
  const dir = makeTempDir();
  try {
    const fs = createNodeFs(new ManualTimers());
    const target = join(dir, 'occupied.tmp');
    writeFileSync(target, 'old');
    await assert.rejects(fs.createFile(target), (error: unknown) => {
      assertSnapshotIo(error, 'archive', target);
      return true;
    });
    assert.equal(readFileSync(target, 'utf8'), 'old');
  } finally {
    removeTempDir(dir);
  }
});

test('Snapshots fs: rename с EPERM — ретраи по tick(), затем io/rename', async () => {
  const dir = makeTempDir();
  try {
    const timers = new ManualTimers();
    let failuresLeft = 1;
    const { ops } = flakyOps((op) =>
      op === 'rename' && failuresLeft-- > 0 ? nodeError('EPERM') : undefined,
    );
    const fs = createNodeFs(timers, ops);
    const temp = join(dir, 'from.tmp');
    const target = join(dir, 'to.tar.gz');
    writeFileSync(temp, 'payload');
    const pending = fs.rename(temp, target);
    let settled = false;
    pending.then(
      () => {
        settled = true;
      },
      () => {
        settled = true;
      },
    );
    await waitFor(() => timers.pending > 0, 'rename pause did not register');
    // без тика ретрай не происходит
    for (let round = 0; round < 20; round += 1) {
      await new Promise((resolve) => {
        setImmediate(resolve);
      });
    }
    assert.equal(settled, false);
    timers.tick(20);
    await pending;
    assert.equal(readFileSync(target, 'utf8'), 'payload');
    await waitFor(
      () => !readdirSync(dir).some((name) => name.endsWith('.tmp')),
      'temp files are still listed after rename',
    );
    assert.deepEqual(readdirSync(dir), ['to.tar.gz']);
  } finally {
    removeTempDir(dir);
  }
});
