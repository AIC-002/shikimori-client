import test from 'node:test';
import assert from 'node:assert/strict';

import {
  ANIME_SNAPSHOT_MANIFEST_FORMAT,
  ANIME_SNAPSHOT_MANIFEST_VERSION,
} from '../../src/snapshots/format.ts';
import {
  createManifest,
  mergeManifestEntries,
  parseManifest,
  serializeManifest,
} from '../../src/snapshots/manifest.ts';
import type { AnimeSnapshotManifestEntry } from '../../src/snapshots/types.ts';

const ENTRY_1: AnimeSnapshotManifestEntry = {
  id: 1,
  file: '1.shiki',
  sha256: 'a'.repeat(64),
  bytes: 10,
  fetchedAt: '2026-12-31T09:15:00.000Z',
};

const ENTRY_5114: AnimeSnapshotManifestEntry = {
  id: 5114,
  file: '5114.shiki',
  sha256: 'b'.repeat(64),
  bytes: 4200,
  fetchedAt: '2027-01-01T12:00:00.000Z',
};

function buildManifest(entries: readonly AnimeSnapshotManifestEntry[]): string {
  return serializeManifest(
    createManifest({
      generatedAt: '2027-01-01T12:00:00.000Z',
      generator: 'shikimori-client/0.1.0',
      projection: 'details',
      entries,
    }),
  );
}

function manifestWith(mutate: (manifest: Record<string, unknown>) => void): string {
  const manifest = JSON.parse(buildManifest([ENTRY_1, ENTRY_5114])) as Record<string, unknown>;
  mutate(manifest);
  return `${JSON.stringify(manifest)}\n`;
}

test('Snapshots: createManifest ставит константы формата, count и сортирует записи', () => {
  const entries = [ENTRY_5114, ENTRY_1];
  const manifest = createManifest({
    generatedAt: '2027-01-01T12:00:00.000Z',
    generator: 'shikimori-client/0.1.0',
    projection: 'details',
    entries,
  });
  assert.equal(manifest.format, ANIME_SNAPSHOT_MANIFEST_FORMAT);
  assert.equal(manifest.formatVersion, ANIME_SNAPSHOT_MANIFEST_VERSION);
  assert.equal(manifest.generatedAt, '2027-01-01T12:00:00.000Z');
  assert.equal(manifest.generator, 'shikimori-client/0.1.0');
  assert.equal(manifest.projection, 'details');
  assert.equal(manifest.count, 2);
  assert.deepEqual(manifest.entries, [ENTRY_1, ENTRY_5114]);
  // вход не мутируется
  assert.deepEqual(entries, [ENTRY_5114, ENTRY_1]);
});

test('Snapshots: mergeManifestEntries замещает по id и сортирует результат', () => {
  const updated: AnimeSnapshotManifestEntry = {
    ...ENTRY_5114,
    sha256: 'c'.repeat(64),
    fetchedAt: '2027-02-01T00:00:00.000Z',
  };
  assert.deepEqual(mergeManifestEntries([ENTRY_5114, ENTRY_1], [updated]), [ENTRY_1, updated]);
  assert.deepEqual(mergeManifestEntries(undefined, [ENTRY_5114, ENTRY_1]), [ENTRY_1, ENTRY_5114]);
  assert.deepEqual(mergeManifestEntries([], [ENTRY_1]), [ENTRY_1]);
  assert.deepEqual(mergeManifestEntries([ENTRY_1], []), [ENTRY_1]);
  assert.deepEqual(mergeManifestEntries([ENTRY_5114], [ENTRY_1]), [ENTRY_1, ENTRY_5114]);
});

test('Snapshots: serializeManifest добавляет один перевод строки', () => {
  const manifest = createManifest({
    generatedAt: '2027-01-01T12:00:00.000Z',
    generator: 'shikimori-client/0.1.0',
    projection: 'details',
    entries: [ENTRY_1],
  });
  const text = serializeManifest(manifest);
  assert.ok(text.endsWith('\n'));
  assert.ok(!text.endsWith('\n\n'));
  assert.equal(text.lastIndexOf('\n'), text.length - 1);
});

test('Snapshots: parseManifest принимает валидный манифест и замораживает его', () => {
  const parsed = parseManifest(buildManifest([ENTRY_5114, ENTRY_1]));
  assert.ok(parsed.ok);
  assert.equal(parsed.manifest.format, ANIME_SNAPSHOT_MANIFEST_FORMAT);
  assert.equal(parsed.manifest.formatVersion, 1);
  assert.equal(parsed.manifest.count, 2);
  assert.deepEqual(parsed.manifest.entries, [ENTRY_1, ENTRY_5114]);
  assert.equal(Object.isFrozen(parsed.manifest), true);
  assert.equal(Object.isFrozen(parsed.manifest.entries), true);
  assert.equal(Object.isFrozen(parsed.manifest.entries[0]), true);
  // round-trip
  assert.deepEqual(parseManifest(serializeManifest(parsed.manifest)), {
    ok: true,
    manifest: parsed.manifest,
  });
});

test('Snapshots: parseManifest отклоняет чужой формат и битые манифесты', () => {
  const corrupt: readonly string[] = [
    'not json at all',
    '{"format":"shikimori-anime-snapshot-manifest"',
    '42',
    'null',
    '[]',
    manifestWith((manifest) => {
      manifest['format'] = 'other-format';
    }),
    manifestWith((manifest) => {
      manifest['format'] = 'shikimori-anime-snapshot';
      manifest['formatVersion'] = 99;
    }),
    manifestWith((manifest) => {
      delete manifest['format'];
    }),
    manifestWith((manifest) => {
      manifest['generatedAt'] = 5;
    }),
    manifestWith((manifest) => {
      delete manifest['generatedAt'];
    }),
    manifestWith((manifest) => {
      manifest['generator'] = null;
    }),
    manifestWith((manifest) => {
      manifest['projection'] = 1;
    }),
    manifestWith((manifest) => {
      manifest['entries'] = 5;
    }),
    manifestWith((manifest) => {
      delete manifest['entries'];
    }),
    manifestWith((manifest) => {
      manifest['entries'] = [5];
    }),
    // дубли — count совпадает с числом записей
    manifestWith((manifest) => {
      manifest['entries'] = [ENTRY_1, ENTRY_1];
      manifest['count'] = 2;
    }),
    // count не совпадает с числом записей
    manifestWith((manifest) => {
      manifest['entries'] = [ENTRY_1];
    }),
    // записи не по возрастанию id
    manifestWith((manifest) => {
      manifest['entries'] = [ENTRY_5114, ENTRY_1];
      manifest['count'] = 2;
    }),
    manifestWith((manifest) => {
      manifest['count'] = 5;
    }),
    manifestWith((manifest) => {
      manifest['count'] = '2';
    }),
    manifestWith((manifest) => {
      delete manifest['count'];
    }),
  ];
  for (const text of corrupt) {
    assert.deepEqual(parseManifest(text), { ok: false, reason: 'corrupt' }, `for: ${text}`);
  }
});

test('Snapshots: parseManifest отклоняет записи с недопустимыми полями', () => {
  const badEntries: readonly unknown[] = [
    5,
    null,
    [],
    { ...ENTRY_1, id: 0 },
    { ...ENTRY_1, id: -1 },
    { ...ENTRY_1, id: 1.5 },
    { id: '1', file: '1.shiki', sha256: 'a'.repeat(64), bytes: 10, fetchedAt: '2026-12-31' },
    { ...ENTRY_1, file: '2.shiki' },
    { ...ENTRY_1, file: 1 },
    { ...ENTRY_1, sha256: 'A'.repeat(64) },
    { ...ENTRY_1, sha256: 'a'.repeat(63) },
    { ...ENTRY_1, sha256: 'a'.repeat(65) },
    { ...ENTRY_1, sha256: 1 },
    { ...ENTRY_1, bytes: -1 },
    { ...ENTRY_1, bytes: 1.5 },
    { ...ENTRY_1, bytes: '10' },
    { ...ENTRY_1, fetchedAt: 5 },
    { id: 1, file: '1.shiki', sha256: 'a'.repeat(64), bytes: 10 },
    { id: 1, file: '1.shiki', sha256: 'a'.repeat(64), fetchedAt: '2026-12-31' },
    { id: 1, file: '1.shiki', bytes: 10, fetchedAt: '2026-12-31' },
  ];
  for (const entry of badEntries) {
    const text = manifestWith((manifest) => {
      manifest['entries'] = [entry];
      manifest['count'] = 1;
    });
    assert.deepEqual(parseManifest(text), { ok: false, reason: 'corrupt' }, `for: ${text}`);
  }
});

test('Snapshots: parseManifest отклоняет нестандартные метки времени', () => {
  const bad: readonly string[] = [
    '',
    '2027-01-01',
    '2027-01-01T12:00:00Z',
    '2027-01-01T12:00:00.000Z\n',
    'x'.repeat(100_000),
  ];
  for (const stamp of bad) {
    const label = `for: ${stamp.slice(0, 24)}`;
    assert.deepEqual(
      parseManifest(
        manifestWith((manifest) => {
          manifest['generatedAt'] = stamp;
        }),
      ),
      { ok: false, reason: 'corrupt' },
      `generatedAt ${label}`,
    );
    assert.deepEqual(
      parseManifest(
        manifestWith((manifest) => {
          manifest['entries'] = [{ ...ENTRY_1, fetchedAt: stamp }];
          manifest['count'] = 1;
        }),
      ),
      { ok: false, reason: 'corrupt' },
      `entry fetchedAt ${label}`,
    );
  }
  // каноническая форма проходит
  assert.ok(parseManifest(buildManifest([ENTRY_1])).ok);
});

test('Snapshots: parseManifest возвращает unsupported при чужой версии формата или неизвестной проекции', () => {
  const unsupported: readonly string[] = [
    manifestWith((manifest) => {
      manifest['formatVersion'] = 2;
    }),
    manifestWith((manifest) => {
      manifest['formatVersion'] = '1';
    }),
    manifestWith((manifest) => {
      manifest['formatVersion'] = 0;
    }),
    manifestWith((manifest) => {
      delete manifest['formatVersion'];
    }),
    manifestWith((manifest) => {
      manifest['projection'] = 'tv';
    }),
  ];
  for (const text of unsupported) {
    assert.deepEqual(parseManifest(text), { ok: false, reason: 'unsupported' }, `for: ${text}`);
  }
});

test('Snapshots: parseManifest принимает манифест с проекцией characters', () => {
  const text = serializeManifest(
    createManifest({
      generatedAt: '2027-01-01T12:00:00.000Z',
      generator: 'shikimori-client/0.2.0',
      projection: 'characters',
      entries: [ENTRY_1],
    }),
  );
  const parsed = parseManifest(text);
  assert.ok(parsed.ok);
  assert.equal(parsed.manifest.projection, 'characters');
  assert.deepEqual(parsed.manifest.entries, [ENTRY_1]);
});
