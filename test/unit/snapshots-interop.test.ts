// Живая проверка системным tar: архив нашего писателя читается внешним
// инструментом. Гарант формата — золотые фикстуры, поэтому отсутствие tar
// в системе — пропуск, а не провал.

import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { packSnapshotDir } from '../../src/snapshots/archive/pack.ts';
import { createNodeFs } from '../../src/snapshots/fs.ts';
import { ManualTimers } from '../helpers/manual-timers.ts';
import { makeTempDir, removeTempDir } from '../helpers/snapshots.ts';

const MANIFEST_TEXT = '{"count":1}';

test('Snapshots interop: системный tar читает архив упаковщика', async (t) => {
  const probe = spawnSync('tar', ['--version'], { timeout: 10_000, shell: false });
  if (probe.error !== undefined || probe.status !== 0) {
    const cause =
      probe.error !== undefined ? String(probe.error) : `exit status ${String(probe.status)}`;
    t.skip(`system tar is unavailable (${cause}); golden fixtures remain the format guarantee`);
    return;
  }
  const tarVersion = probe.stdout.toString('utf8').split(/\r?\n/, 1)[0]?.trim() ?? '';
  t.diagnostic(`tar: ${tarVersion}`);

  const dir = makeTempDir();
  try {
    const snapshotsDir = join(dir, 'snapshots');
    const output = join(dir, 'snapshots.tar.gz');
    mkdirSync(snapshotsDir);
    writeFileSync(join(snapshotsDir, '7.shiki'), 'interop payload');
    writeFileSync(join(snapshotsDir, 'manifest.json'), MANIFEST_TEXT);
    await packSnapshotDir({
      dir: snapshotsDir,
      output,
      fs: createNodeFs(new ManualTimers()),
      timers: new ManualTimers(),
    });

    // Относительное имя и cwd: GNU tar считает путь с двоеточием диска
    // адресом удалённого хоста, bsdtar требует только локальный путь
    const archiveName = 'snapshots.tar.gz';
    const listed = spawnSync('tar', ['-tzf', archiveName], {
      cwd: dir,
      timeout: 15_000,
      maxBuffer: 16 * 1024 * 1024,
      shell: false,
      encoding: 'utf8',
    });
    assert.equal(listed.status, 0, `tar -tzf failed: ${listed.stderr}`);
    // bsdtar в Windows печатает построчно с CRLF, GNU tar — с LF
    assert.deepEqual(
      listed.stdout
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => line !== ''),
      ['manifest.json', '7.shiki'],
      `${tarVersion}: unexpected entry list`,
    );

    const extracted = spawnSync('tar', ['-xOzf', archiveName], {
      cwd: dir,
      timeout: 15_000,
      maxBuffer: 16 * 1024 * 1024,
      shell: false,
      encoding: 'buffer',
    });
    assert.equal(extracted.status, 0, `tar -xOzf failed: ${extracted.stderr?.toString('utf8')}`);
    // содержимое записей печатается подряд в порядке перечисления
    assert.equal(extracted.stdout.toString('utf8'), `${MANIFEST_TEXT}interop payload`);
  } finally {
    removeTempDir(dir);
  }
});
