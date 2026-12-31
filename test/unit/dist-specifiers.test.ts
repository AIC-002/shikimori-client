// R1 (§4.8): страж P1/P3 по dist собирает спецификаторы настоящим AST typescript
// — строковые литералы и комментарии спецификаторов не производят.

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { collectModuleSpecifiers } from '../../scripts/dist-specifiers.mjs';
import { checkDistSpecifiers } from '../../scripts/pack-smoke.mjs';

test('R1: a dynamic import in a statement is found by AST even after a URL string', () => {
  const found = collectModuleSpecifiers(
    'evil.js',
    "const u = 'https://x'; const v = import('evil-pkg');\n",
  );
  assert.deepEqual(found, [{ specifier: 'evil-pkg', line: 1, kind: 'module' }]);
});

test('R1: a string mentioning import() is not a specifier', () => {
  const found = collectModuleSpecifiers(
    'note.js',
    "const note = 'do not import(\\'nope\\') here';\nconst url = 'https://example.com/x';\n",
  );
  assert.deepEqual(found, []);
});

test('R1: TSDoc in declarations mentioning import() is not a specifier', () => {
  const found = collectModuleSpecifiers(
    'x.d.ts',
    "/** Lazy: use {@link import('graphql')} at runtime. */\nexport declare const version: string;\n",
  );
  assert.deepEqual(found, []);
});

test('R1: dynamic import without a literal argument is ignored', () => {
  assert.deepEqual(collectModuleSpecifiers('x.js', 'const m = import(name);\n'), []);
  assert.deepEqual(collectModuleSpecifiers('x.js', 'const m = import(`a/${name}`);\n'), []);
});

test('R1: static imports, exports, require() and import= are collected with line numbers', () => {
  const found = collectModuleSpecifiers(
    'x.js',
    "import { a } from './a.js';\nexport { b } from 'bare-pkg';\nconst r = require('node:fs');\nimport eq = require('legacy-pkg');\n",
  );
  assert.deepEqual(found, [
    { specifier: './a.js', line: 1, kind: 'module' },
    { specifier: 'bare-pkg', line: 2, kind: 'module' },
    { specifier: 'node:fs', line: 3, kind: 'module' },
    { specifier: 'legacy-pkg', line: 4, kind: 'module' },
  ]);
});

test('R1: triple-slash reference directives are collected with their lines', () => {
  const found = collectModuleSpecifiers(
    'x.d.ts',
    '/// <reference types="pkg" />\n' +
      '/// <reference path="./x.d.ts" />\n' +
      '/// <reference lib="dom" />\n' +
      "export type { A } from './a.js';\n",
  );
  assert.deepEqual(found, [
    { specifier: 'pkg', line: 1, kind: 'reference-types' },
    { specifier: './x.d.ts', line: 2, kind: 'reference-path' },
    { specifier: 'dom', line: 3, kind: 'reference-lib' },
    { specifier: './a.js', line: 4, kind: 'module' },
  ]);
});

test('R1: import() in type position is collected as a module specifier', () => {
  const found = collectModuleSpecifiers('x.d.ts', 'type R = import("pkg").X;\n');
  assert.deepEqual(found, [{ specifier: 'pkg', line: 1, kind: 'module' }]);
});

test('R1: import.defer and no-substitution template arguments are collected', () => {
  const found = collectModuleSpecifiers(
    'x.js',
    "const a = import.defer('defer-pkg');\nconst b = import(`tpl-pkg`);\nconst c = require(`rq-pkg`);\nconst d = import.meta.url;\n",
  );
  // import.meta — доступ к свойству, спецификатора не производит
  assert.deepEqual(found, [
    { specifier: 'defer-pkg', line: 1, kind: 'module' },
    { specifier: 'tpl-pkg', line: 2, kind: 'module' },
    { specifier: 'rq-pkg', line: 3, kind: 'module' },
  ]);
});

/** dist из одного файла с обязательным ленивым import('graphql') (P1 §4.8). */
function writeBaselineDist(distDir: string, files: Record<string, string>): void {
  mkdirSync(join(distDir, 'graphql'), { recursive: true });
  writeFileSync(
    join(distDir, 'graphql', 'document.js'),
    "export const load = () => import('graphql');\n",
  );
  for (const [relativePath, content] of Object.entries(files)) {
    const filePath = join(distDir, relativePath);
    mkdirSync(dirname(filePath), { recursive: true });
    writeFileSync(filePath, content);
  }
}

test('P3: lib references and relative path references are allowed in declarations', () => {
  const workDir = mkdtempSync(join(tmpdir(), 'shikimori-dist-specifiers-test-'));
  try {
    const distDir = join(workDir, 'dist');
    writeBaselineDist(distDir, {
      'index.d.ts': '/// <reference lib="dom" />\n/// <reference path="./x.d.ts" />\nexport {};\n',
    });
    assert.doesNotThrow(() => checkDistSpecifiers(distDir));
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
});

test('P3: a bare types reference is reported with file and line', () => {
  const workDir = mkdtempSync(join(tmpdir(), 'shikimori-dist-specifiers-test-'));
  try {
    const distDir = join(workDir, 'dist');
    writeBaselineDist(distDir, {
      'index.d.ts': '/// <reference types="pkg" />\nexport {};\n',
    });
    assert.throws(() => checkDistSpecifiers(distDir), /P3: bare specifier 'pkg' in index\.d\.ts:1/);
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
});

test('P3: import() in type position is reported like any bare specifier', () => {
  const workDir = mkdtempSync(join(tmpdir(), 'shikimori-dist-specifiers-test-'));
  try {
    const distDir = join(workDir, 'dist');
    writeBaselineDist(distDir, {
      'graphql-client.d.ts': 'type R = import("other-pkg").X;\nexport type { R };\n',
    });
    assert.throws(
      () => checkDistSpecifiers(distDir),
      /P3: bare specifier 'other-pkg' in graphql-client\.d\.ts:1/,
    );
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
});
