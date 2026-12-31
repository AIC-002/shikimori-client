// P5 + защитные условия скриптов снимка (§4.8, D-0028): чистые функции,
// офлайн-сравнение --file, живой режим без env умирает до любого I/O, с env и
// рекордером --import делает ровно один GET с заголовком user-agent.

import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import {
  MAX_SDL_BYTES,
  SNAPSHOT_PATH,
  SDL_URL,
  compareSdl,
  normalizeSdl,
  requireLiveEnv,
  sanitizeText,
} from '../../scripts/schema-snapshot.mjs';

const root = fileURLToPath(new URL('../..', import.meta.url));
const snapshotPath = join(root, SNAPSHOT_PATH);
const snapshotText = readFileSync(snapshotPath, 'utf8');
// --import на Windows принимает только file://-URL, не абсолютный путь
const recorderImport = pathToFileURL(join(root, 'test', 'helpers', 'fetch-recorder.mjs')).href;

const SDL_A = 'type Query {\n  animes: [Anime!]!\n}\nscalar PositiveInt\n';

test('P5: normalizeSdl strips BOM, CRLF and trailing whitespace', () => {
  assert.equal(
    normalizeSdl('\uFEFFtype Query {\r\n  a: Int\r\n}\r\n\r\n'),
    'type Query {\n  a: Int\n}\n',
  );
  assert.equal(normalizeSdl('scalar A'), 'scalar A\n');
  assert.equal(normalizeSdl(''), '\n');
});

test('P5: compareSdl reports equality across normalization, first diff line and counts', () => {
  const same = compareSdl(SDL_A, `\uFEFF${SDL_A.replaceAll('\n', '\r\n')}\n\n`);
  assert.equal(same.equal, true);
  assert.equal(same.firstDiff, undefined);
  assert.equal(same.snapshotScalars, 1);

  const changed = compareSdl(SDL_A, 'type Query {\n  mangas: [Manga!]!\n}\n');
  assert.equal(changed.equal, false);
  assert.deepEqual(changed.firstDiff, {
    line: 2,
    snapshot: '  animes: [Anime!]!',
    live: '  mangas: [Manga!]!',
  });
  assert.equal(changed.snapshotScalars, 1);
  assert.equal(changed.liveScalars, 0);

  const deprecated = compareSdl('field: Int @deprecated(reason: "x")\n', 'field: Int\n');
  assert.equal(deprecated.snapshotDeprecated, 1);
  assert.equal(deprecated.liveDeprecated, 0);
});

test('P5: requireLiveEnv demands exact live flag and non-empty user agent', () => {
  assert.throws(() => requireLiveEnv({}), /SHIKIMORI_LIVE/);
  assert.throws(() => requireLiveEnv({ SHIKIMORI_LIVE: 'yes' }), /SHIKIMORI_LIVE/);
  assert.throws(() => requireLiveEnv({ SHIKIMORI_LIVE: '1' }), /SHIKIMORI_USER_AGENT/);
  assert.throws(
    () => requireLiveEnv({ SHIKIMORI_LIVE: '1', SHIKIMORI_USER_AGENT: '  ' }),
    /SHIKIMORI_USER_AGENT/,
  );
  assert.deepEqual(requireLiveEnv({ SHIKIMORI_LIVE: '1', SHIKIMORI_USER_AGENT: 'ua/1' }), {
    userAgent: 'ua/1',
  });
});

test('P5: requireLiveEnv rejects user agents outside HTAB and printable ASCII, or over 256 chars', () => {
  assert.throws(
    () => requireLiveEnv({ SHIKIMORI_LIVE: '1', SHIKIMORI_USER_AGENT: 'ua\n1' }),
    /SHIKIMORI_USER_AGENT/,
  );
  assert.throws(
    () => requireLiveEnv({ SHIKIMORI_LIVE: '1', SHIKIMORI_USER_AGENT: 'ua\r1' }),
    /SHIKIMORI_USER_AGENT/,
  );
  assert.throws(
    () => requireLiveEnv({ SHIKIMORI_LIVE: '1', SHIKIMORI_USER_AGENT: 'ua\u00e91' }),
    /SHIKIMORI_USER_AGENT/,
  );
  assert.doesNotThrow(() =>
    requireLiveEnv({ SHIKIMORI_LIVE: '1', SHIKIMORI_USER_AGENT: `${'a'.repeat(255)}\t` }),
  );
  assert.throws(
    () => requireLiveEnv({ SHIKIMORI_LIVE: '1', SHIKIMORI_USER_AGENT: 'a'.repeat(257) }),
    /SHIKIMORI_USER_AGENT/,
  );
});

test('P5: sanitizeText escapes C0/C1/DEL and truncates to 200 code points', () => {
  assert.equal(sanitizeText('a\u001B[2J\u0007b'), 'a\\u{1B}[2J\\u{07}b');
  assert.equal(sanitizeText('\u0080\u009F\u007F'), '\\u{80}\\u{9F}\\u{7F}');
  assert.equal(sanitizeText('plain line'), 'plain line');
  assert.equal(sanitizeText('x'.repeat(300)).length, 200);
  const truncated = sanitizeText('\u0001'.repeat(300));
  assert.equal(truncated, '\\u{01}'.repeat(200));
});

test('P5: sanitizeText escapes bidi, zero-width and separator symbols', () => {
  assert.equal(
    sanitizeText('a\u202Eb\u200Bc\uFEFFd\u2028e\u2029'),
    'a\\u{202E}b\\u{200B}c\\u{FEFF}d\\u{2028}e\\u{2029}',
  );
  assert.equal(sanitizeText('text\u2060more'), 'text\\u{2060}more');
});

function runScript(args: readonly string[], env?: Record<string, string>) {
  const clean = { ...process.env };
  delete clean.SHIKIMORI_LIVE;
  delete clean.SHIKIMORI_USER_AGENT;
  return spawnSync(process.execPath, [...args], {
    cwd: root,
    encoding: 'utf8',
    env: { ...clean, ...(env ?? {}) },
  });
}

test('P5: live check without env exits 2 before any fetch', () => {
  const out = join(tmpdir(), `fetch-recorder-absent-${process.pid}.jsonl`);
  const result = runScript(['--import', recorderImport, 'scripts/check-schema.mjs'], {
    FETCH_RECORDER_OUT: out,
  });
  assert.equal(result.status, 2, `stdout: ${result.stdout}\nstderr: ${result.stderr}`);
  assert.match(result.stderr, /SHIKIMORI_LIVE/);
});

test('P5: --file offline comparison: equal exits 0, different exits 1', () => {
  const equal = runScript(['scripts/check-schema.mjs', '--file', snapshotPath]);
  assert.equal(equal.status, 0, `stdout: ${equal.stdout}\nstderr: ${equal.stderr}`);

  const workDir = mkdtempSync(join(tmpdir(), 'shikimori-schema-test-'));
  try {
    const changed = join(workDir, 'changed.graphql');
    writeFileSync(changed, `${snapshotText}\ntype Extra { id: ID }\n`);
    const differs = runScript(['scripts/check-schema.mjs', '--file', changed]);
    assert.equal(differs.status, 1, `stdout: ${differs.stdout}\nstderr: ${differs.stderr}`);
    assert.match(differs.stdout, /schema snapshot differs/);
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
});

test('P5: diff line from a remote text is sanitized before printing', () => {
  const workDir = mkdtempSync(join(tmpdir(), 'shikimori-schema-test-'));
  try {
    // ESC (OSC-заголовок терминала) и BEL в первой отличающейся строке живого текста
    const hostile = join(workDir, 'hostile.graphql');
    writeFileSync(hostile, `\u001B]0;pwned\u0007${snapshotText}`);
    const differs = runScript(['scripts/check-schema.mjs', '--file', hostile]);
    assert.equal(differs.status, 1, `stdout: ${differs.stdout}\nstderr: ${differs.stderr}`);
    const diffLine = differs.stdout.split('\n').find((line) => line.includes('at line'));
    assert.ok(diffLine !== undefined, `no diff line in stdout: ${differs.stdout}`);
    for (const ch of diffLine) {
      const code = ch.codePointAt(0) ?? 0;
      assert.ok(
        !(code < 0x20 || (code >= 0x7f && code <= 0x9f)),
        `control character leaked into stdout: U+${code.toString(16)}`,
      );
    }
    assert.ok(diffLine.includes('\\u{1B}]0;pwned\\u{07}'));
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
});

test('P5: live check under the recorder makes exactly one GET with the user agent', () => {
  const workDir = mkdtempSync(join(tmpdir(), 'shikimori-schema-test-'));
  try {
    const records = join(workDir, 'records.jsonl');
    const result = runScript(['--import', recorderImport, 'scripts/check-schema.mjs'], {
      SHIKIMORI_LIVE: '1',
      SHIKIMORI_USER_AGENT: 'schema-recorder-test/0',
      FETCH_RECORDER_OUT: records,
      FETCH_RECORDER_BODY: snapshotPath,
    });
    assert.equal(result.status, 0, `stdout: ${result.stdout}\nstderr: ${result.stderr}`);
    const calls = readFileSync(records, 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as { url: string; headers: Record<string, string> });
    assert.equal(calls.length, 1);
    assert.equal(calls[0]?.url, SDL_URL);
    assert.equal(calls[0]?.headers['user-agent'], 'schema-recorder-test/0');
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
});

test('P5: fetch-schema in a temporary copy writes the normalized snapshot', () => {
  const workDir = mkdtempSync(join(tmpdir(), 'shikimori-schema-test-'));
  try {
    mkdirSync(join(workDir, 'schema'), { recursive: true });
    writeFileSync(join(workDir, 'schema', 'shikimori.schema.graphql'), 'type Old { id: ID }\n');
    const records = join(workDir, 'records.jsonl');
    const clean = { ...process.env };
    const result = spawnSync(
      process.execPath,
      ['--import', recorderImport, join(root, 'scripts', 'fetch-schema.mjs')],
      {
        cwd: workDir,
        encoding: 'utf8',
        env: {
          ...clean,
          SHIKIMORI_LIVE: '1',
          SHIKIMORI_USER_AGENT: 'schema-recorder-test/0',
          FETCH_RECORDER_OUT: records,
          FETCH_RECORDER_BODY: snapshotPath,
        },
      },
    );
    assert.equal(result.status, 0, `stdout: ${result.stdout}\nstderr: ${result.stderr}`);
    assert.match(result.stdout, /updated \(\d+ bytes\); next: pnpm codegen/);
    assert.equal(
      readFileSync(join(workDir, 'schema', 'shikimori.schema.graphql'), 'utf8'),
      snapshotText,
    );
    // запись атомарна: файл-сосед переименован поверх снимка, лишних файлов нет
    assert.deepEqual(readdirSync(join(workDir, 'schema')), ['shikimori.schema.graphql']);
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
});

/**
 * Запуск fetch-schema.mjs под рекордером с cwd во временном каталоге.
 * @param {string} workDir
 * @param {string} bodyPath
 * @param {string} records
 * @param {Record<string, string>} [extraEnv]
 */
function runFetchSchema(
  workDir: string,
  bodyPath: string,
  records: string,
  extraEnv?: Record<string, string>,
) {
  const clean = { ...process.env };
  delete clean.SHIKIMORI_LIVE;
  delete clean.SHIKIMORI_USER_AGENT;
  return spawnSync(
    process.execPath,
    ['--import', recorderImport, join(root, 'scripts', 'fetch-schema.mjs')],
    {
      cwd: workDir,
      encoding: 'utf8',
      env: {
        ...clean,
        SHIKIMORI_LIVE: '1',
        SHIKIMORI_USER_AGENT: 'schema-recorder-test/0',
        FETCH_RECORDER_OUT: records,
        FETCH_RECORDER_BODY: bodyPath,
        ...(extraEnv ?? {}),
      },
    },
  );
}

/** @returns {readonly { url: string, headers: Record<string, string> }[]} */
function readRecords(records: string) {
  return readFileSync(records, 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line) as { url: string; headers: Record<string, string> });
}

test('P5: fetch-schema rejects a non-schema 200 response and keeps the snapshot intact', () => {
  const workDir = mkdtempSync(join(tmpdir(), 'shikimori-schema-test-'));
  try {
    const snapshot = join(workDir, 'schema', 'shikimori.schema.graphql');
    mkdirSync(dirname(snapshot), { recursive: true });
    writeFileSync(snapshot, snapshotText);
    const before = readFileSync(snapshot);
    const page = join(workDir, 'page.html');
    writeFileSync(page, '<!DOCTYPE html><html><body>captive portal</body></html>\n');

    const result = runFetchSchema(workDir, page, join(workDir, 'records.jsonl'));
    assert.equal(result.status, 2, `stdout: ${result.stdout}\nstderr: ${result.stderr}`);
    assert.match(result.stderr, /not a valid GraphQL schema/);
    assert.deepEqual(readFileSync(snapshot), before);
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
});

test('P5: fetch-schema creates the snapshot when missing and makes exactly one request', () => {
  const workDir = mkdtempSync(join(tmpdir(), 'shikimori-schema-test-'));
  try {
    const body = join(workDir, 'live.graphql');
    const sdl =
      'type Query {\n  animes: [Anime!]!\n}\ntype Anime { id: PositiveInt }\nscalar PositiveInt\n';
    writeFileSync(body, sdl);

    const records = join(workDir, 'records.jsonl');
    const result = runFetchSchema(workDir, body, records);
    assert.equal(result.status, 0, `stdout: ${result.stdout}\nstderr: ${result.stderr}`);
    assert.equal(readRecords(records).length, 1);
    // рекордер отдаёт тело с BOM и CRLF — файл получает нормализованный текст
    assert.equal(readFileSync(join(workDir, 'schema', 'shikimori.schema.graphql'), 'utf8'), sdl);
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
});

test('P5: fetch-schema rejects invalid SDL when the snapshot is missing', () => {
  const workDir = mkdtempSync(join(tmpdir(), 'shikimori-schema-test-'));
  try {
    const body = join(workDir, 'live.txt');
    writeFileSync(body, 'this is not graphql <<<\n');

    const records = join(workDir, 'records.jsonl');
    const result = runFetchSchema(workDir, body, records);
    assert.equal(result.status, 2, `stdout: ${result.stdout}\nstderr: ${result.stderr}`);
    assert.match(result.stderr, /not a valid GraphQL schema/);
    assert.equal(existsSync(join(workDir, 'schema')), false, 'schema/ must not be created');
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
});

test('P5: fetch-schema rejects non-schemas: executable definitions, no Query root, invalid schema', () => {
  const bodies = [
    'query { x }',
    'scalar Foo',
    'fragment F on Query { x }',
    '# only a comment\n',
    // разбираются и имеют корень, но схемой не работают
    'schema { query: X }\nscalar X',
    'type Query { f: Missing }',
  ];
  for (const body of bodies) {
    const workDir = mkdtempSync(join(tmpdir(), 'shikimori-schema-test-'));
    try {
      const bodyFile = join(workDir, 'live.txt');
      writeFileSync(bodyFile, body);

      const result = runFetchSchema(workDir, bodyFile, join(workDir, 'records.jsonl'));
      assert.equal(
        result.status,
        2,
        `${JSON.stringify(body)}: stdout: ${result.stdout}\nstderr: ${result.stderr}`,
      );
      assert.match(result.stderr, /not a valid GraphQL schema/);
      assert.equal(
        existsSync(join(workDir, 'schema')),
        false,
        `${JSON.stringify(body)}: schema/ must not be created`,
      );
    } finally {
      rmSync(workDir, { recursive: true, force: true });
    }
  }
});

test('P5: fetch-schema keeps an existing snapshot byte-identical on a non-schema response', () => {
  for (const body of ['query { x }', 'scalar Foo', 'schema { query: X }\nscalar X']) {
    const workDir = mkdtempSync(join(tmpdir(), 'shikimori-schema-test-'));
    try {
      const snapshot = join(workDir, 'schema', 'shikimori.schema.graphql');
      mkdirSync(dirname(snapshot), { recursive: true });
      writeFileSync(snapshot, snapshotText);
      const before = readFileSync(snapshot);
      const bodyFile = join(workDir, 'live.txt');
      writeFileSync(bodyFile, body);

      const result = runFetchSchema(workDir, bodyFile, join(workDir, 'records.jsonl'));
      assert.equal(
        result.status,
        2,
        `${JSON.stringify(body)}: stdout: ${result.stdout}\nstderr: ${result.stderr}`,
      );
      assert.deepEqual(readFileSync(snapshot), before);
    } finally {
      rmSync(workDir, { recursive: true, force: true });
    }
  }
});

test('P5: fetch-schema keeps the snapshot intact when writing the neighbor file fails', () => {
  const workDir = mkdtempSync(join(tmpdir(), 'shikimori-schema-test-'));
  try {
    const schemaDir = join(workDir, 'schema');
    const snapshot = join(schemaDir, 'shikimori.schema.graphql');
    mkdirSync(schemaDir, { recursive: true });
    writeFileSync(snapshot, 'type Old { id: ID }\n');
    const before = readFileSync(snapshot);
    // имя файла-соседи занимает каталог — запись в него невозможна, снимок
    // обязан остаться прежним и без остаточных файлов
    const tempPath = join(schemaDir, 'shikimori.schema.graphql.tmp');
    mkdirSync(tempPath);

    const result = runFetchSchema(workDir, snapshotPath, join(workDir, 'records.jsonl'));
    assert.equal(result.status, 2, `stdout: ${result.stdout}\nstderr: ${result.stderr}`);
    assert.deepEqual(readFileSync(snapshot), before);
    assert.equal(existsSync(tempPath), false, 'temp path must be cleaned up');
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
});

test('P5: fetch-schema rejects an unprintable SHIKIMORI_USER_AGENT before any request', () => {
  const workDir = mkdtempSync(join(tmpdir(), 'shikimori-schema-test-'));
  try {
    const records = join(workDir, 'records.jsonl');
    const result = runFetchSchema(workDir, snapshotPath, records, {
      SHIKIMORI_USER_AGENT: 'bad\nua',
    });
    assert.equal(result.status, 2, `stdout: ${result.stdout}\nstderr: ${result.stderr}`);
    assert.match(result.stderr, /SHIKIMORI_USER_AGENT/);
    assert.equal(existsSync(records), false, 'no fetch must happen');
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
});

test('P5: snapshot size stays under the fetch limit', () => {
  assert.ok(Buffer.byteLength(snapshotText, 'utf8') <= MAX_SDL_BYTES);
});

test('P5: rewrite-dts-imports runs when invoked through a junction path', () => {
  const workDir = mkdtempSync(join(tmpdir(), 'shikimori-schema-test-'));
  const repoDir = join(workDir, 'repo');
  const link = join(workDir, 'link');
  try {
    // минимальная копия: скрипт считает dist относительно себя, поэтому он и
    // dist лежат во временном каталоге; запуск идёт через junction-путь
    mkdirSync(join(repoDir, 'scripts'), { recursive: true });
    mkdirSync(join(repoDir, 'dist'), { recursive: true });
    cpSync(
      join(root, 'scripts', 'rewrite-dts-imports.mjs'),
      join(repoDir, 'scripts', 'rewrite-dts-imports.mjs'),
    );
    writeFileSync(
      join(repoDir, 'dist', 'index.d.ts'),
      "import type { A } from './a.ts';\nexport type * from './b.ts';\n",
    );
    symlinkSync(repoDir, link, process.platform === 'win32' ? 'junction' : 'dir');

    const run = spawnSync(process.execPath, [join(link, 'scripts', 'rewrite-dts-imports.mjs')], {
      encoding: 'utf8',
    });
    assert.equal(run.status, 0, `stdout: ${run.stdout}\nstderr: ${run.stderr}`);
    assert.match(run.stdout, /rewrite-dts-imports: 1 file\(s\) updated/);
    assert.equal(
      readFileSync(join(repoDir, 'dist', 'index.d.ts'), 'utf8'),
      "import type { A } from './a.js';\nexport type * from './b.js';\n",
    );
  } finally {
    // junction удаляем как ссылку, не рекурсивно в цель
    rmSync(link, { force: true });
    rmSync(workDir, { recursive: true, force: true });
  }
});

test('P5: rewrite-dts-imports survives a lowercase drive letter in argv[1]', () => {
  const workDir = mkdtempSync(join(tmpdir(), 'shikimori-schema-test-'));
  try {
    // минимальная копия: скрипт считает dist относительно себя
    const repoDir = join(workDir, 'repo');
    mkdirSync(join(repoDir, 'scripts'), { recursive: true });
    mkdirSync(join(repoDir, 'dist'), { recursive: true });
    cpSync(
      join(root, 'scripts', 'rewrite-dts-imports.mjs'),
      join(repoDir, 'scripts', 'rewrite-dts-imports.mjs'),
    );
    writeFileSync(
      join(repoDir, 'dist', 'index.d.ts'),
      "import type { A } from './a.ts';\nexport type * from './b.ts';\n",
    );
    // ESM-загрузчик сохраняет регистр буквы диска из argv[1] в import.meta.url,
    // native-realpath возвращает каноническую прописную — сравнение обоих сторон
    // обязано пережить строчную букву; вне Windows сценарий идёт по обычному пути
    const entry =
      process.platform === 'win32' ? repoDir.charAt(0).toLowerCase() + repoDir.slice(1) : repoDir;
    const run = spawnSync(process.execPath, [join(entry, 'scripts', 'rewrite-dts-imports.mjs')], {
      encoding: 'utf8',
    });
    assert.equal(run.status, 0, `stdout: ${run.stdout}\nstderr: ${run.stderr}`);
    assert.match(run.stdout, /rewrite-dts-imports: 1 file\(s\) updated/);
    assert.equal(
      readFileSync(join(repoDir, 'dist', 'index.d.ts'), 'utf8'),
      "import type { A } from './a.js';\nexport type * from './b.js';\n",
    );
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
});
