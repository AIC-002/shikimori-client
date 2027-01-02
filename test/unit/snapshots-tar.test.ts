// Заголовок ustar побайтово против таблицы формата и золотых фикстур
// GNU tar/bsdtar; паддинг, конец архива и лимиты полей.

import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { ShikimoriSnapshotError } from '../../src/errors.ts';
import {
  TAR_BLOCK_BYTES,
  TAR_ENTRY_MAX_BYTES,
  TAR_NAME_MAX_BYTES,
  tarChunks,
  tarHeader,
} from '../../src/snapshots/archive/tar.ts';
import type { ArchiveEntry } from '../../src/snapshots/archive/format.ts';
import { readTar } from '../helpers/archive-reader.ts';

const FIXTURES_DIR = fileURLToPath(new URL('../fixtures/archive/', import.meta.url));
const FIXTURE_FILES = ['1.shiki', '5114.shiki', 'manifest.json'] as const;

// sha256 зафиксированы в test/fixtures/archive/README.md
const GOLDEN_GNU_SHA256 = 'd1b8c0d72d768711a70a58bb53926fa91fbc4e0d180a71bb823e1c791cf54497';
const GOLDEN_BSDTAR_SHA256 = '0e63a4f4b76f319d638ae90a26b38cdd6d1b21166cc915048c420295cf07c829';
// bsdtar в сборке Windows берёт mode из ФС; фактическое значение фикстуры
const BSDTAR_MODE = 0o666;

function fixtureEntries(): ArchiveEntry[] {
  return FIXTURE_FILES.map((name) => ({
    name,
    data: readFileSync(join(FIXTURES_DIR, 'entries', name)),
  }));
}

function sha256(data: Buffer): string {
  return createHash('sha256').update(data).digest('hex');
}

async function collectTar(entries: readonly ArchiveEntry[]): Promise<Buffer[]> {
  const chunks: Buffer[] = [];
  for await (const chunk of tarChunks(
    (async function* () {
      for (const entry of entries) {
        yield await Promise.resolve(entry);
      }
    })(),
  )) {
    chunks.push(chunk);
  }
  return chunks;
}

function expectedChecksum(header: Buffer): string {
  const copy = Buffer.from(header);
  copy.fill(0x20, 148, 156);
  let sum = 0;
  for (const byte of copy) {
    sum += byte;
  }
  return `${sum.toString(8).padStart(6, '0')}\0 `;
}

test('Snapshots tar: каждое поле заголовка равно значению из таблицы формата', () => {
  const header = tarHeader('1.shiki', 3);
  assert.equal(header.length, TAR_BLOCK_BYTES);
  assert.equal(header.subarray(0, 100).toString('utf8'), `1.shiki${'\0'.repeat(93)}`);
  assert.equal(header.subarray(100, 108).toString('latin1'), '0000644\0');
  assert.equal(header.subarray(108, 116).toString('latin1'), '0000000\0');
  assert.equal(header.subarray(116, 124).toString('latin1'), '0000000\0');
  assert.equal(header.subarray(124, 136).toString('latin1'), '00000000003\0');
  assert.equal(header.subarray(136, 148).toString('latin1'), '00000000000\0');
  // контрольная сумма пересчитана в тесте независимо от писателя
  assert.equal(header.subarray(148, 156).toString('latin1'), expectedChecksum(header));
  assert.equal(header.subarray(156, 157).toString('latin1'), '0');
  assert.ok(
    header.subarray(157, 257).every((byte) => byte === 0),
    'linkname must be NUL',
  );
  assert.equal(header.subarray(257, 262).toString('latin1'), 'ustar');
  assert.equal(header[262], 0);
  assert.equal(header.subarray(263, 265).toString('latin1'), '00');
  assert.ok(
    header.subarray(265, 329).every((byte) => byte === 0),
    'uname/gname must be NUL',
  );
  assert.ok(
    header.subarray(329, 345).every((byte) => byte === 0),
    'devmajor/devminor must be NUL',
  );
  assert.ok(
    header.subarray(345, 512).every((byte) => byte === 0),
    'prefix and padding must be NUL',
  );
});

test('Snapshots tar: поле size вмещает потолок записи одиннадцатью цифрами', () => {
  const header = tarHeader('big.shiki', TAR_ENTRY_MAX_BYTES);
  assert.equal(header.subarray(124, 136).toString('latin1'), '77777777777\0');
});

test('Snapshots tar: имя ровно 100 октетов допустимо, UTF-8 сохраняется', () => {
  const name = 'ю'.repeat(50); // 50 × 2 октета UTF-8
  assert.equal(Buffer.byteLength(name), TAR_NAME_MAX_BYTES);
  const header = tarHeader(name, 0);
  assert.equal(header.subarray(0, 100).toString('utf8'), name);
});

test('Snapshots tar: паддинг — 0 байт без блока, 513 → 511 NUL, 1024 → без паддинга', async () => {
  const empty = await collectTar([{ name: '1.shiki', data: Buffer.alloc(0) }]);
  // запись размера 0 — только заголовок; конец — два нулевых блока
  assert.equal(empty.length, 3);
  assert.ok(empty.every((chunk) => chunk.length === TAR_BLOCK_BYTES));

  const odd = await collectTar([{ name: '1.shiki', data: Buffer.alloc(513, 7) }]);
  const oddFlat = Buffer.concat(odd);
  assert.equal(oddFlat.length, 512 + 1024 + 1024);
  const padding = oddFlat.subarray(512 + 513, 512 + 1024);
  assert.equal(padding.length, 511);
  assert.ok(
    padding.every((byte) => byte === 0),
    'padding after 513 bytes must be NUL',
  );

  const even = await collectTar([{ name: '1.shiki', data: Buffer.alloc(1024, 7) }]);
  const evenFlat = Buffer.concat(even);
  assert.equal(evenFlat.length, 512 + 1024 + 1024);
  // после кратных 512 данным сразу нулевые блоки конца
  assert.ok(evenFlat.subarray(1536).every((byte) => byte === 0));
});

test('Snapshots tar: конец архива — ровно два нулевых блока без паддинга до 10 240', async () => {
  const chunks = await collectTar([{ name: '1.shiki', data: Buffer.alloc(0) }]);
  const flat = Buffer.concat(chunks);
  assert.equal(flat.length, 512 + 1024);
  assert.ok(flat.subarray(512).every((byte) => byte === 0));
  readTar(flat);
});

test('Snapshots tar: лимиты — имя 101 октет, NUL в имени, размер 8^11 → archive_limit до записи', async () => {
  assert.throws(() => tarHeader('a'.repeat(101), 0), ShikimoriSnapshotError, 'long name');
  assert.throws(() => tarHeader('a\0b', 0), ShikimoriSnapshotError, 'name with NUL');
  assert.throws(
    () => tarHeader('1.shiki', TAR_ENTRY_MAX_BYTES + 1),
    ShikimoriSnapshotError,
    'size',
  );
  for (const bad of [
    { name: 'a'.repeat(101), data: Buffer.alloc(1) },
    { name: 'a\0b', data: Buffer.alloc(1) },
    { name: '1.shiki', data: Buffer.alloc(TAR_ENTRY_MAX_BYTES + 1, 1) },
  ]) {
    await assert.rejects(
      collectTar([bad]),
      (error: unknown) => error instanceof ShikimoriSnapshotError && error.kind === 'archive_limit',
    );
  }
});

test('Snapshots tar: tarChunks побайтово равен golden-gnu.tar', async () => {
  const golden = readFileSync(join(FIXTURES_DIR, 'golden-gnu.tar'));
  assert.equal(
    sha256(golden),
    GOLDEN_GNU_SHA256,
    'fixture golden-gnu.tar does not match its recorded sha256',
  );
  const flat = Buffer.concat(await collectTar(fixtureEntries()));
  assert.equal(flat.compare(golden), 0);
});

test('Snapshots tar: парсер читает оба golden с ожидаемыми полями', () => {
  const gnu = readTar(readFileSync(join(FIXTURES_DIR, 'golden-gnu.tar')));
  assert.deepEqual(
    gnu.map((entry) => entry.name),
    [...FIXTURE_FILES],
  );
  const entries = fixtureEntries();
  assert.deepEqual(
    gnu.map((entry) => [entry.size, entry.mode, entry.uid, entry.gid, entry.mtime]),
    entries.map((entry) => [entry.data.length, 0o644, 0, 0, 0]),
  );
  assert.ok(
    gnu.every(
      (entry) => entry.typeflag === '0' && entry.magic === 'ustar' && entry.version === '00',
    ),
  );
  assert.ok(
    gnu.every((entry, index) => entry.data.compare(entries[index]?.data ?? Buffer.alloc(0)) === 0),
  );

  const bsdtarBytes = readFileSync(join(FIXTURES_DIR, 'golden-bsdtar.tar'));
  assert.equal(sha256(bsdtarBytes), GOLDEN_BSDTAR_SHA256, 'bsdtar fixture sha256 mismatch');
  const bsdtar = readTar(bsdtarBytes);
  assert.deepEqual(
    bsdtar.map((entry) => [entry.name, entry.mode]),
    entries.map((entry) => [entry.name, BSDTAR_MODE]),
  );
});

test('Snapshots tar: испорченная контрольная сумма отклоняется парсером', () => {
  const flat = Buffer.concat([tarHeader('1.shiki', 3), ...[Buffer.alloc(512)], Buffer.alloc(1024)]);
  flat[101] = 0x37; // битая цифра mode без пересчёта chksum
  assert.throws(() => readTar(flat), /checksum/u);
});
