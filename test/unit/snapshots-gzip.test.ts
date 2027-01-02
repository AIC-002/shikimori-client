// Контейнер gzip поверх tar-потока: рамка, трейлер, стабильность выхода
// и независимость от пауз генератора записей; приёмник — память.

import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { crc32, gunzipSync } from 'node:zlib';

import { GZIP_HEADER, TAR_GZ, gzipTrailer } from '../../src/snapshots/archive/gzip.ts';
import type { ArchiveEntry, ByteSink } from '../../src/snapshots/archive/format.ts';
import { readGzip } from '../helpers/archive-reader.ts';

const FIXTURES_DIR = fileURLToPath(new URL('../fixtures/archive/', import.meta.url));
const GOLDEN_GNU_TAR = readFileSync(join(FIXTURES_DIR, 'golden-gnu.tar'));

function memorySink(): { sink: ByteSink; chunks: Buffer[] } {
  const chunks: Buffer[] = [];
  return {
    chunks,
    sink: {
      write: (chunk: Buffer): Promise<void> => {
        chunks.push(chunk);
        return Promise.resolve();
      },
    },
  };
}

function fixtureEntries(): ArchiveEntry[] {
  return ['1.shiki', '5114.shiki', 'manifest.json'].map((name) => ({
    name,
    data: readFileSync(join(FIXTURES_DIR, 'entries', name)),
  }));
}

async function writeArchive(
  entries: readonly ArchiveEntry[],
  signal?: AbortSignal,
): Promise<{ output: Buffer; stats: Awaited<ReturnType<typeof TAR_GZ.write>> }> {
  const { sink, chunks } = memorySink();
  const stats = await TAR_GZ.write(
    (async function* () {
      for (const entry of entries) {
        yield await Promise.resolve(entry);
      }
    })(),
    sink,
    signal,
  );
  return { output: Buffer.concat(chunks), stats };
}

test('Snapshots gzip: заголовок ровно 1f8b08000000000000ff', async () => {
  assert.deepEqual([...GZIP_HEADER], [0x1f, 0x8b, 0x08, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0xff]);
  const { output } = await writeArchive(fixtureEntries());
  assert.equal(output.subarray(0, 10).toString('hex'), '1f8b08000000000000ff');
});

test('Snapshots gzip: трейлер равен crc32 и длине tar-потока из теста', async () => {
  const { output, stats } = await writeArchive(fixtureEntries());
  const info = readGzip(output);
  assert.equal(info.cm, 8);
  assert.equal(info.flg, 0);
  assert.equal(info.mtime, 0);
  assert.equal(info.xfl, 0);
  assert.equal(info.os, 0xff);
  assert.equal(info.crc32, crc32(GOLDEN_GNU_TAR));
  assert.equal(info.isize, GOLDEN_GNU_TAR.length);
  assert.deepEqual(
    [...gzipTrailer(info.crc32, info.isize)],
    [...output.subarray(output.length - 8)],
  );
  assert.equal(stats.entries, 3);
  assert.equal(stats.bytes, output.length);
  assert.equal(stats.unpackedBytes, GOLDEN_GNU_TAR.length);
});

test('Snapshots gzip: gunzipSync выхода побайтово равен golden-gnu.tar', async () => {
  const { output } = await writeArchive(fixtureEntries());
  assert.equal(gunzipSync(output).compare(GOLDEN_GNU_TAR), 0);
});

test('Snapshots gzip: два прогона на одинаковых входах идентичны', async () => {
  const first = await writeArchive(fixtureEntries());
  const second = await writeArchive(fixtureEntries());
  assert.equal(first.output.compare(second.output), 0);
});

test('Snapshots gzip: выход не зависит от пауз между записями', async () => {
  const noPause = await writeArchive(fixtureEntries());
  const { sink, chunks } = memorySink();
  const stats = await TAR_GZ.write(
    (async function* () {
      for (const entry of fixtureEntries()) {
        // паузы меняют ритм подачи, но не байты
        await new Promise((resolve) => {
          setImmediate(resolve);
        });
        await new Promise((resolve) => {
          setImmediate(resolve);
        });
        yield entry;
      }
    })(),
    sink,
  );
  const withPauses = Buffer.concat(chunks);
  assert.equal(withPauses.compare(noPause.output), 0);
  assert.deepEqual(stats, noPause.stats);
});

test('Snapshots gzip: пустой список — рамка, два нулевых блока, трейлер', async () => {
  const { output, stats } = await writeArchive([]);
  const tar = gunzipSync(output);
  assert.equal(tar.length, 1024);
  assert.ok(tar.every((byte) => byte === 0));
  assert.deepEqual(stats, { entries: 0, bytes: output.length, unpackedBytes: 1024 });
  const info = readGzip(output);
  assert.equal(info.crc32, crc32(tar));
  assert.equal(info.isize, 1024);
});

test('Snapshots gzip: несжимаемые данные проходят потоком, статистика сходится', async () => {
  const first = { name: 'big1.shiki', data: randomBytes(300_000) };
  const second = { name: 'big2.shiki', data: randomBytes(300_000) };
  const { output, stats } = await writeArchive([first, second]);
  const tar = gunzipSync(output);
  assert.equal(stats.entries, 2);
  assert.equal(stats.unpackedBytes, tar.length);
  assert.equal(stats.bytes, output.length);
  assert.equal(
    createHash('sha256').update(tar).digest('hex'),
    createHash('sha256').update(gunzipSync(output)).digest('hex'),
  );
});
