import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  ANIME_SNAPSHOT_FORMAT,
  ANIME_SNAPSHOT_FORMAT_VERSION,
  ANIME_SNAPSHOT_MANIFEST_FORMAT,
  ANIME_SNAPSHOT_MAX_DEPTH,
  canonicalJson,
  parseSnapshot,
  parseSnapshotFileName,
  sameSnapshot,
  serializeSnapshot,
  sha256Hex,
  snapshotFileName,
} from '../../src/snapshots/format.ts';
import { createManifest, parseManifest, serializeManifest } from '../../src/snapshots/manifest.ts';
import { ShikimoriSnapshotError } from '../../src/errors.ts';
import type {
  AnimeProjection,
  AnimeSnapshotEnvelope,
  AnimeSnapshotManifestEntry,
} from '../../src/snapshots/types.ts';

const FIXTURES_DIR = fileURLToPath(new URL('../fixtures/snapshots/', import.meta.url));

// sha256 выходов зафиксированы в test/fixtures/snapshots/README.md
const FIXTURE_SNAPSHOT_1_SHA256 =
  '696384aa9928ff671ab5f2199eae5976ea5d87b4f668cb732e182fb65a777c3c';
const FIXTURE_SNAPSHOT_SHA256 = 'cba6b30d1060b2708cf61ca4143085cc82b69896c2dde3b71ee030224b97b304';
const FIXTURE_MANIFEST_SHA256 = 'c2cce25c5f26c949a4ac815f0f61cd42dbfa73a7a26c9c29ddf7573f025d5c95';

const BASE_ENVELOPE = {
  format: ANIME_SNAPSHOT_FORMAT,
  formatVersion: 1,
  id: 5114,
  projection: 'details' as AnimeProjection,
  fetchedAt: '2027-01-01T12:00:00.000Z',
  data: { id: '5114', name: 'Fullmetal Alchemist: Brotherhood', score: 9.01 },
};

const ENVELOPE: AnimeSnapshotEnvelope = BASE_ENVELOPE;

function envelopeText(patch: Record<string, unknown>): string {
  return `${JSON.stringify({ ...BASE_ENVELOPE, ...patch })}\n`;
}

test('Snapshots: canonicalJson сортирует ключи вложенных объектов, массивы не трогает', () => {
  const value = {
    b: 1,
    a: {
      d: 2,
      c: [3, 1],
    },
  };
  assert.equal(
    canonicalJson(value),
    '{\n  "a": {\n    "c": [\n      3,\n      1\n    ],\n    "d": 2\n  },\n  "b": 1\n}',
  );
});

test('Snapshots: canonicalJson оставляет кириллицу и экранирует как JSON.stringify', () => {
  assert.equal(canonicalJson({ name: 'Стальной алхимик' }), '{\n  "name": "Стальной алхимик"\n}');
  const control = { t: 'a\u0001b\nc\td' };
  assert.equal(canonicalJson(control), `{\n  "t": ${JSON.stringify(control.t)}\n}`);
});

test('Snapshots: canonicalJson экранирует одиночный суррогат well-formed-формой', () => {
  assert.equal(canonicalJson({ s: 'a\uD800b' }), '{\n  "s": "a\\ud800b"\n}');
});

test('Snapshots: ключ __proto__ не меняет прототип результата', () => {
  const hostile = JSON.parse('{"b":2,"__proto__":{"polluted":true},"a":1}') as Record<
    string,
    unknown
  >;
  assert.equal(
    canonicalJson(hostile),
    '{\n  "__proto__": {\n    "polluted": true\n  },\n  "a": 1,\n  "b": 2\n}',
  );

  const text = serializeSnapshot({ ...ENVELOPE, id: 7, data: hostile });
  const parsed = parseSnapshot(text);
  assert.ok(parsed.ok);
  assert.equal(Object.getPrototypeOf(parsed.envelope.data), Object.prototype);
  assert.equal((parsed.envelope.data as Record<string, unknown>)['a'], 1);
  assert.equal(({} as Record<string, unknown>).polluted, undefined);
});

test('Snapshots: serializeSnapshot завершает файл ровно одним переводом строки', () => {
  const text = serializeSnapshot(ENVELOPE);
  assert.ok(text.endsWith('\n'));
  assert.ok(!text.endsWith('\n\n'));
  assert.equal(text.lastIndexOf('\n'), text.length - 1);
});

test('Snapshots: parseSnapshot восстанавливает конверт (round-trip)', () => {
  const envelope: AnimeSnapshotEnvelope = {
    ...ENVELOPE,
    data: {
      id: '5114',
      russian: 'Стальной алхимик: Братство',
      genres: [{ id: '30', name: 'Adventure' }],
      poster: { id: '5114-01', mainUrl: 'https://img.shikiimg.com/animedbg8/anime/5114.jpg' },
      licenseNameRu: null,
      isCensored: false,
    },
  };
  const text = serializeSnapshot(envelope);
  const parsed = parseSnapshot(text);
  assert.ok(parsed.ok);
  // заморозка shallow: сам конверт заморожен, data — нет
  assert.equal(Object.isFrozen(parsed.envelope), true);
  assert.equal(Object.isFrozen(parsed.envelope.data), false);
  assert.deepEqual(parsed.envelope, envelope);
  assert.equal(serializeSnapshot(parsed.envelope), text);
});

test('Snapshots: parseSnapshot возвращает corrupt на битом или чужом файле', () => {
  const corrupt: readonly string[] = [
    'not json at all',
    '{"format":"shikimori-anime-snapshot"',
    '42',
    'null',
    '"text"',
    '[]',
    // чужой format — corrupt даже при нашей formatVersion
    envelopeText({ format: 'shikimori-anime-snapshot-x' }),
    envelopeText({ format: 'shikimori-anime-snapshot-manifest' }),
    envelopeText({ id: 0 }),
    envelopeText({ id: -7 }),
    envelopeText({ id: 7.5 }),
    envelopeText({ id: '5114' }),
    envelopeText({ projection: 'cardx' }),
    envelopeText({ projection: 'Details' }),
    envelopeText({ projection: 2 }),
    envelopeText({ fetchedAt: 5 }),
    envelopeText({ fetchedAt: null }),
    envelopeText({ data: null }),
    envelopeText({ data: [1, 2] }),
    envelopeText({ data: 'object' }),
    envelopeText({ data: 42 }),
    // отсутствие обязательных полей конверта
    JSON.stringify({
      formatVersion: 1,
      id: 5114,
      projection: 'details',
      fetchedAt: '2027-01-01T12:00:00.000Z',
      data: {},
    }),
    JSON.stringify({
      format: ANIME_SNAPSHOT_FORMAT,
      formatVersion: 1,
      projection: 'details',
      fetchedAt: '2027-01-01T12:00:00.000Z',
      data: {},
    }),
    JSON.stringify({
      format: ANIME_SNAPSHOT_FORMAT,
      formatVersion: 1,
      id: 5114,
      fetchedAt: '2027-01-01T12:00:00.000Z',
      data: {},
    }),
    JSON.stringify({
      format: ANIME_SNAPSHOT_FORMAT,
      formatVersion: 1,
      id: 5114,
      projection: 'details',
      data: {},
    }),
    JSON.stringify({
      format: ANIME_SNAPSHOT_FORMAT,
      formatVersion: 1,
      id: 5114,
      projection: 'details',
      fetchedAt: '2027-01-01T12:00:00.000Z',
    }),
  ];
  for (const text of corrupt) {
    assert.deepEqual(parseSnapshot(text), { ok: false, reason: 'corrupt' }, `for: ${text}`);
  }
});

test('Snapshots: parseSnapshot возвращает unsupported при другой версии формата', () => {
  const unsupported: readonly string[] = [
    envelopeText({ formatVersion: 0 }),
    envelopeText({ formatVersion: -1 }),
    envelopeText({ formatVersion: 1.5 }),
    envelopeText({ formatVersion: 2 }),
    envelopeText({ formatVersion: 99 }),
    envelopeText({ formatVersion: '1' }),
    JSON.stringify({
      format: ANIME_SNAPSHOT_FORMAT,
      id: 5114,
      projection: 'details',
      fetchedAt: '2027-01-01T12:00:00.000Z',
      data: {},
    }),
  ];
  for (const text of unsupported) {
    assert.deepEqual(parseSnapshot(text), { ok: false, reason: 'unsupported' }, `for: ${text}`);
  }
});

test('Snapshots: sameSnapshot игнорирует fetchedAt и ловит изменения', () => {
  const a: AnimeSnapshotEnvelope = {
    ...ENVELOPE,
    data: { name: 'FMA', tags: ['a', 'b'] },
  };
  assert.equal(sameSnapshot(a, { ...a, fetchedAt: '2028-05-05T00:00:00.000Z' }), true);
  // порядок ключей data не важен
  assert.equal(sameSnapshot(a, { ...a, data: { tags: ['a', 'b'], name: 'FMA' } }), true);
  assert.equal(sameSnapshot(a, { ...a, data: { name: 'FMA', tags: ['a', 'b', 'c'] } }), false);
  assert.equal(sameSnapshot(a, { ...a, projection: 'card' }), false);
  assert.equal(sameSnapshot(a, { ...a, id: 1 }), false);
  assert.equal(sameSnapshot(a, { ...a, formatVersion: 2 }), false);
});

// Цепочка вложенных объектов-контейнеров заданной глубины: 1 — сам объект.
function nestedObjects(depth: number): Record<string, unknown> {
  let value: Record<string, unknown> = {};
  for (let level = 1; level < depth; level += 1) {
    value = { a: value };
  }
  return value;
}

function assertFormatLimit(expression: () => void): void {
  assert.throws(expression, (error: unknown) => {
    assert.ok(
      error instanceof ShikimoriSnapshotError,
      `expected ShikimoriSnapshotError, got ${String(error)}`,
    );
    assert.equal(error.kind, 'format_limit');
    return true;
  });
}

test('Snapshots: вложенность до потолка сериализуется, глубже — format_limit', () => {
  assert.equal(typeof canonicalJson(nestedObjects(ANIME_SNAPSHOT_MAX_DEPTH)), 'string');
  assertFormatLimit(() => canonicalJson(nestedObjects(ANIME_SNAPSHOT_MAX_DEPTH + 1)));

  // конверт добавляет свой уровень: data глубиной 63 проходит, 64 — нет
  const fitting: AnimeSnapshotEnvelope = {
    ...ENVELOPE,
    data: nestedObjects(ANIME_SNAPSHOT_MAX_DEPTH - 1),
  };
  assert.ok(serializeSnapshot(fitting).endsWith('\n'));
  assertFormatLimit(() =>
    serializeSnapshot({ ...ENVELOPE, data: nestedObjects(ANIME_SNAPSHOT_MAX_DEPTH) }),
  );

  const deepA: AnimeSnapshotEnvelope = {
    ...ENVELOPE,
    data: nestedObjects(ANIME_SNAPSHOT_MAX_DEPTH + 1),
  };
  assertFormatLimit(() => sameSnapshot(deepA, { ...deepA, fetchedAt: '2028-01-01T00:00:00.000Z' }));
});

test('Snapshots: parseSnapshot и parseManifest не бросают на глубокой вложенности', () => {
  const deep = '{"a":'.repeat(6000) + '{}' + '}'.repeat(6000);
  const snapshotText = `{"format":"${ANIME_SNAPSHOT_FORMAT}","formatVersion":${ANIME_SNAPSHOT_FORMAT_VERSION},"id":1,"projection":"details","fetchedAt":"2027-01-01T00:00:00.000Z","data":${deep}}`;
  const parsed = parseSnapshot(snapshotText);
  assert.ok(parsed.ok);

  const manifestText = `{"format":"${ANIME_SNAPSHOT_MANIFEST_FORMAT}","formatVersion":1,"generatedAt":"2027-01-01T00:00:00.000Z","generator":"g","projection":"details","count":1,"entries":[{"id":1,"file":"1.shiki","sha256":"${'e'.repeat(64)}","bytes":1,"fetchedAt":"2027-01-01T00:00:00.000Z","extra":${deep}}]}`;
  const manifest = parseManifest(manifestText);
  assert.ok(manifest.ok);
});

test('Snapshots: имена файлов снапшотов — прямая и обратная конвертация', () => {
  assert.equal(snapshotFileName(5114), '5114.shiki');
  assert.equal(snapshotFileName(1), '1.shiki');
  assert.equal(parseSnapshotFileName('5114.shiki'), 5114);
  assert.equal(parseSnapshotFileName('1.shiki'), 1);
  assert.equal(parseSnapshotFileName('9007199254740991.shiki'), 9007199254740991);
  assert.equal(parseSnapshotFileName('007.shiki'), undefined);
  assert.equal(parseSnapshotFileName('0.shiki'), undefined);
  assert.equal(parseSnapshotFileName('abc.shiki'), undefined);
  assert.equal(parseSnapshotFileName('5114.json'), undefined);
  assert.equal(parseSnapshotFileName('.shiki'), undefined);
  assert.equal(parseSnapshotFileName('5114.shiki.bak'), undefined);
  assert.equal(parseSnapshotFileName('1.2.shiki'), undefined);
  assert.equal(parseSnapshotFileName('-1.shiki'), undefined);
  assert.equal(parseSnapshotFileName('9007199254740992.shiki'), undefined);
});

test('Snapshots: sha256Hex совпадает с известными векторами', () => {
  assert.equal(sha256Hex(''), 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
  assert.equal(
    sha256Hex('abc'),
    'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
  );
  assert.equal(sha256Hex(new TextEncoder().encode('abc')), sha256Hex('abc'));
  assert.equal(sha256Hex('Стальной'), sha256Hex(new TextEncoder().encode('Стальной')));
});

test('Snapshots: золотой снапшот побайтово совпадает с фикстурой', () => {
  const input = JSON.parse(readFileSync(join(FIXTURES_DIR, '5114.input.json'), 'utf8')) as Record<
    string,
    unknown
  >;
  const envelope: AnimeSnapshotEnvelope = {
    format: ANIME_SNAPSHOT_FORMAT,
    formatVersion: ANIME_SNAPSHOT_FORMAT_VERSION,
    id: 5114,
    projection: 'details',
    fetchedAt: '2027-01-01T12:00:00.000Z',
    data: input,
  };
  const fixture = readFileSync(join(FIXTURES_DIR, '5114.shiki'));
  assert.ok(Buffer.from(serializeSnapshot(envelope), 'utf8').equals(fixture));
  assert.equal(sha256Hex(fixture), FIXTURE_SNAPSHOT_SHA256);

  const parsed = parseSnapshot(fixture.toString('utf8'));
  assert.ok(parsed.ok);
  assert.deepEqual(parsed.envelope, envelope);
  assert.equal(serializeSnapshot(parsed.envelope), fixture.toString('utf8'));
});

test('Snapshots: золотой снапшот 1 побайтово совпадает с фикстурой', () => {
  const envelope = JSON.parse(
    readFileSync(join(FIXTURES_DIR, '1.input.json'), 'utf8'),
  ) as AnimeSnapshotEnvelope;
  const fixture = readFileSync(join(FIXTURES_DIR, '1.shiki'));
  assert.ok(Buffer.from(serializeSnapshot(envelope), 'utf8').equals(fixture));
  assert.equal(sha256Hex(fixture), FIXTURE_SNAPSHOT_1_SHA256);

  const parsed = parseSnapshot(fixture.toString('utf8'));
  assert.ok(parsed.ok);
  assert.deepEqual(parsed.envelope, envelope);
  assert.equal(serializeSnapshot(parsed.envelope), fixture.toString('utf8'));
});

test('Snapshots: золотой манифест побайтово совпадает с фикстурой', () => {
  const input = JSON.parse(readFileSync(join(FIXTURES_DIR, 'manifest.input.json'), 'utf8')) as {
    generatedAt: string;
    generator: string;
    projection: AnimeProjection;
    entries: AnimeSnapshotManifestEntry[];
  };
  const manifest = createManifest(input);
  const fixture = readFileSync(join(FIXTURES_DIR, 'manifest.json'));
  assert.ok(Buffer.from(serializeManifest(manifest), 'utf8').equals(fixture));
  assert.equal(sha256Hex(fixture), FIXTURE_MANIFEST_SHA256);
});
