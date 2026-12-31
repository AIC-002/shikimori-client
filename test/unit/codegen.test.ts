// P5 (§4.8, D-0028): пост-обработка вывода кодогенерации чистыми юнит-тестами и
// драйвер в изолированной копии репозитория (--check ничего не пишет, режим
// записи восстанавливает дерево побайтово).

import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import ts from 'typescript';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  INDEX_CONTENT,
  diffTrees,
  fixRelativeImports,
  localizeDecorationImport,
  postProcessGeneratedFiles,
  readTree,
} from '../../scripts/post-codegen.mjs';

const root = fileURLToPath(new URL('../..', import.meta.url));

/**
 * Копия входных данных драйвера (конфиг и карта скаляров). Пресеты резолвятся
 * от cwd процесса: копии нужна видимость node_modules репозитория — junction
 * на Windows не требует прав на симлинк (D-0028).
 */
function copyDriverInputs(workDir: string): void {
  cpSync(join(root, 'codegen.ts'), join(workDir, 'codegen.ts'));
  mkdirSync(join(workDir, 'src', 'public'), { recursive: true });
  cpSync(join(root, 'src', 'public', 'schema.ts'), join(workDir, 'src', 'public', 'schema.ts'));
  symlinkSync(
    join(root, 'node_modules'),
    join(workDir, 'node_modules'),
    process.platform === 'win32' ? 'junction' : 'dir',
  );
}

function runDriver(workDir: string, args: readonly string[] = []) {
  return spawnSync(process.execPath, [join(root, 'scripts', 'codegen.mjs'), ...args], {
    cwd: workDir,
    encoding: 'utf8',
  });
}

const HOSTILE_SCHEMA_TEXT = readFileSync(
  join(root, 'test', 'fixtures', 'hostile-schema.graphql'),
  'utf8',
);

/** Строка документа против враждебной мини-схемы фикстуры. */
const ITEM_DOCUMENT = 'query Item { item(id: 1) { name } }\n';

/** @returns {readonly string[]} сообщения синтаксических диагностик парсера */
function syntaxDiagnosticMessages(sourceFile: ts.SourceFile): readonly string[] {
  // parseDiagnostics отсутствует в публичных типах typescript
  const withDiags = sourceFile as ts.SourceFile & { parseDiagnostics: readonly ts.Diagnostic[] };
  return withDiags.parseDiagnostics.map((d) =>
    ts.flattenDiagnosticMessageText(d.messageText, '\n'),
  );
}

function isLiteralTextNode(
  node: ts.Node,
): node is
  | ts.Identifier
  | ts.StringLiteral
  | ts.NoSubstitutionTemplateLiteral
  | ts.TemplateHead
  | ts.TemplateMiddle
  | ts.TemplateTail {
  return (
    ts.isIdentifier(node) ||
    ts.isStringLiteral(node) ||
    ts.isNoSubstitutionTemplateLiteral(node) ||
    ts.isTemplateHead(node) ||
    ts.isTemplateMiddle(node) ||
    ts.isTemplateTail(node)
  );
}

/** Идентификаторы и литералы (вне комментариев) с вредоносными токенами. */
function hostileTokensOutsideComments(sourceFile: ts.SourceFile): readonly string[] {
  const found: string[] = [];
  const visit = (node: ts.Node): void => {
    if (isLiteralTextNode(node) && (node.text.includes('<script>') || node.text.includes('${'))) {
      found.push(`${ts.SyntaxKind[node.kind]}: ${node.text.slice(0, 40)}`);
    }
    node.forEachChild(visit);
  };
  sourceFile.forEachChild(visit);
  return found;
}

const DECORATION_SOURCE =
  "import type { DocumentTypeDecoration } from '@graphql-typed-document-node/core';";

test('P5: fixRelativeImports adds .js to extensionless relative specifiers only', () => {
  assert.equal(
    fixRelativeImports("import { a } from './b';\nexport { a } from './c';"),
    "import { a } from './b.js';\nexport { a } from './c.js';",
  );
  assert.equal(fixRelativeImports("const m = import('./d');"), "const m = import('./d.js');");
  assert.equal(fixRelativeImports("import { a } from './b.js';"), "import { a } from './b.js';");
  assert.equal(
    fixRelativeImports("import type { T } from '../graphql/typed-document.ts';"),
    "import type { T } from '../graphql/typed-document.ts';",
  );
  assert.equal(
    fixRelativeImports("import { x } from 'some-package';"),
    "import { x } from 'some-package';",
  );
});

test('P5: localizeDecorationImport points the decoration at the local type', () => {
  assert.equal(
    localizeDecorationImport(DECORATION_SOURCE),
    "import type { DocumentTypeDecoration } from '../graphql/typed-document.ts';",
  );
  assert.equal(
    localizeDecorationImport("const s = 'x';\n" + DECORATION_SOURCE + '\n'),
    "const s = 'x';\nimport type { DocumentTypeDecoration } from '../graphql/typed-document.ts';\n",
  );
});

test('P5: localizeDecorationImport rejects unknown @graphql-typed-document-node references', () => {
  assert.throws(
    () =>
      localizeDecorationImport("import type { Other } from '@graphql-typed-document-node/core';"),
    /@graphql-typed-document-node/,
  );
  assert.throws(
    () => localizeDecorationImport("export { x } from '@graphql-typed-document-node/other';"),
    /@graphql-typed-document-node/,
  );
});

test('P5: postProcessGeneratedFiles drops gql.ts, rewrites index.ts, keeps the rest', () => {
  const processed = postProcessGeneratedFiles([
    {
      filename: 'src/generated/graphql.ts',
      content: DECORATION_SOURCE + '\nexport const x = 1;\n',
    },
    { filename: 'src/generated/gql.ts', content: 'export const gql = 1;\n' },
    { filename: 'src/generated/index.ts', content: "export * from './gql';\n" },
  ]);
  assert.deepEqual([...processed.keys()], ['src/generated/graphql.ts', 'src/generated/index.ts']);
  assert.equal(
    processed.get('src/generated/graphql.ts'),
    "import type { DocumentTypeDecoration } from '../graphql/typed-document.ts';\nexport const x = 1;\n",
  );
  assert.equal(processed.get('src/generated/index.ts'), INDEX_CONTENT);
});

test('P5: postProcessGeneratedFiles throws on a leftover bare specifier', () => {
  assert.throws(
    () =>
      postProcessGeneratedFiles([
        { filename: 'src/generated/other.ts', content: "import { z } from 'zod';\n" },
      ]),
    /bare module specifier/,
  );
});

test('P5: postProcessGeneratedFiles rejects ts-* and eslint directives from SDL descriptions', () => {
  assert.throws(
    () =>
      postProcessGeneratedFiles([
        {
          filename: 'src/generated/schema-types.ts',
          content:
            '/**\n * Description.\n * @ts-expect-error injected\n */\nexport type A = number;\n',
        },
      ]),
    /hostile JSDoc directive/,
  );
  assert.throws(
    () =>
      postProcessGeneratedFiles([
        {
          filename: 'src/generated/schema-types.ts',
          content: '/**\n * @ts-ignore\n */\nexport type A = number;\n',
        },
      ]),
    /hostile JSDoc directive/,
  );
  // однострочная форма, которую печатает плагин для описания в одну строку
  assert.throws(
    () =>
      postProcessGeneratedFiles([
        {
          filename: 'src/generated/schema-types.ts',
          content: '/** @ts-ignore injected */\nexport type A = number;\n',
        },
      ]),
    /hostile JSDoc directive/,
  );
  // упоминание @ts- не в начале строки JSDoc — не директива
  assert.doesNotThrow(() =>
    postProcessGeneratedFiles([
      {
        filename: 'src/generated/schema-types.ts',
        content: '/**\n * A note about @ts-ignore semantics.\n */\nexport type A = number;\n',
      },
    ]),
  );
  assert.throws(
    () =>
      postProcessGeneratedFiles([
        {
          filename: 'src/generated/schema-types.ts',
          content: '/**\n * @eslint-disable\n */\nexport type A = number;\n',
        },
      ]),
    /hostile JSDoc directive/,
  );
});

test('P5: post-processing is idempotent', () => {
  const once = [
    ...postProcessGeneratedFiles([
      {
        filename: 'src/generated/graphql.ts',
        content: DECORATION_SOURCE + "\nimport { a } from './b';\n",
      },
      { filename: 'src/generated/index.ts', content: "export * from './gql';\n" },
    ]),
  ].map(([name, content]) => ({ filename: name, content }));
  const twice = postProcessGeneratedFiles(once);
  assert.deepEqual(
    [...twice.entries()],
    once.map((file) => [file.filename, file.content]),
  );
});

test('P5: diffTrees classifies missing, extra and changed', () => {
  const diff = diffTrees(
    new Map([
      ['a.ts', '1'],
      ['b.ts', '2'],
      ['c.ts', '3'],
    ]),
    new Map([
      ['b.ts', '2!'],
      ['c.ts', '3'],
      ['d.ts', '4'],
    ]),
  );
  assert.deepEqual(diff, { missing: ['a.ts'], extra: ['d.ts'], changed: ['b.ts'] });
});

test('P5: driver --check reports modified and stale without writing; write restores the tree', () => {
  const workDir = mkdtempSync(join(tmpdir(), 'shikimori-codegen-test-'));
  try {
    copyDriverInputs(workDir);
    cpSync(join(root, 'src', 'operations'), join(workDir, 'src', 'operations'), {
      recursive: true,
    });
    cpSync(join(root, 'schema'), join(workDir, 'schema'), { recursive: true });
    cpSync(join(root, 'src', 'generated'), join(workDir, 'src', 'generated'), { recursive: true });

    const generatedDir = join(workDir, 'src', 'generated');
    const graphqlPath = join(generatedDir, 'graphql.ts');
    writeFileSync(graphqlPath, `${readFileSync(graphqlPath, 'utf8')}// corrupted\n`);
    writeFileSync(join(generatedDir, 'stale-file.ts'), 'export const stale = 1;\n');
    const treeBefore = readTree(generatedDir);

    const check = runDriver(workDir, ['--check']);
    assert.equal(check.status, 1, `stdout: ${check.stdout}\nstderr: ${check.stderr}`);
    assert.match(check.stdout, /modified:\s*\n\s*graphql\.ts/);
    assert.match(check.stdout, /stale:\s*\n\s*stale-file\.ts/);
    assert.deepEqual([...readTree(generatedDir)], [...treeBefore]);

    const write = runDriver(workDir);
    assert.equal(write.status, 0, `stdout: ${write.stdout}\nstderr: ${write.stderr}`);

    const expected = readTree(join(root, 'src', 'generated'));
    const actual = readTree(generatedDir);
    assert.deepEqual([...actual.keys()], [...expected.keys()]);
    for (const [name, content] of expected) {
      assert.equal(actual.get(name), content, `${name} differs from the repository`);
    }
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
});

test('P5: write mode prunes a directory left behind by a same-size replacement', () => {
  const workDir = mkdtempSync(join(tmpdir(), 'shikimori-codegen-test-'));
  try {
    copyDriverInputs(workDir);
    cpSync(join(root, 'src', 'operations'), join(workDir, 'src', 'operations'), {
      recursive: true,
    });
    cpSync(join(root, 'schema'), join(workDir, 'schema'), { recursive: true });
    cpSync(join(root, 'src', 'generated'), join(workDir, 'src', 'generated'), { recursive: true });

    const generatedDir = join(workDir, 'src', 'generated');
    // замена при равном размере: ожидаемый файл наверху отсутствует, лишний
    // лежит в подкаталоге — старый страж prune вызывался лишь при росте дерева
    rmSync(join(generatedDir, 'graphql.ts'));
    mkdirSync(join(generatedDir, 'sub'), { recursive: true });
    writeFileSync(join(generatedDir, 'sub', 'stale.ts'), 'export const stale = 1;\n');

    const write = runDriver(workDir);
    assert.equal(write.status, 0, `stdout: ${write.stdout}\nstderr: ${write.stderr}`);
    assert.equal(existsSync(join(generatedDir, 'sub')), false, 'empty sub/ must be pruned');

    const expected = readTree(join(root, 'src', 'generated'));
    const actual = readTree(generatedDir);
    assert.deepEqual([...actual.keys()], [...expected.keys()]);
    for (const [name, content] of expected) {
      assert.equal(actual.get(name), content, `${name} differs from the repository`);
    }
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
});

test('P5: hostile SDL descriptions survive generation without leaking into code', () => {
  const workDir = mkdtempSync(join(tmpdir(), 'shikimori-codegen-test-'));
  try {
    copyDriverInputs(workDir);
    mkdirSync(join(workDir, 'schema'), { recursive: true });
    cpSync(
      join(root, 'test', 'fixtures', 'hostile-schema.graphql'),
      join(workDir, 'schema', 'shikimori.schema.graphql'),
    );
    mkdirSync(join(workDir, 'src', 'operations'), { recursive: true });
    writeFileSync(join(workDir, 'src', 'operations', 'item.graphql'), ITEM_DOCUMENT);

    const write = runDriver(workDir);
    assert.equal(write.status, 0, `stdout: ${write.stdout}\nstderr: ${write.stderr}`);

    const generatedDir = join(workDir, 'src', 'generated');
    for (const name of ['graphql.ts', 'schema-types.ts']) {
      const text = readFileSync(join(generatedDir, name), 'utf8');
      const sourceFile = ts.createSourceFile(
        name,
        text,
        ts.ScriptTarget.ESNext,
        false,
        ts.ScriptKind.TS,
      );
      assert.deepEqual(
        syntaxDiagnosticMessages(sourceFile),
        [],
        `${name} must parse without syntax diagnostics`,
      );
      assert.deepEqual(
        hostileTokensOutsideComments(sourceFile),
        [],
        `${name} must not carry hostile tokens outside comments`,
      );
    }
    // описания схемы попадают только во второй вывод; экранированная форма `*/`
    // в JSDoc — признак работающего экранирования зависимостью (S5)
    const schemaTypes = readFileSync(join(generatedDir, 'schema-types.ts'), 'utf8');
    assert.ok(
      schemaTypes.includes('*\\/'),
      'schema-types.ts must keep the escaped block comment closer',
    );
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
});

test('P5: a @ts-ignore directive in an SDL description fails the generation', () => {
  const workDir = mkdtempSync(join(tmpdir(), 'shikimori-codegen-test-'));
  try {
    copyDriverInputs(workDir);
    mkdirSync(join(workDir, 'schema'), { recursive: true });
    writeFileSync(
      join(workDir, 'schema', 'shikimori.schema.graphql'),
      HOSTILE_SCHEMA_TEXT.replace(
        'type Query {',
        '"""\n@ts-ignore injected from an SDL description\n"""\ntype Query {',
      ),
    );
    mkdirSync(join(workDir, 'src', 'operations'), { recursive: true });
    writeFileSync(join(workDir, 'src', 'operations', 'item.graphql'), ITEM_DOCUMENT);

    const write = runDriver(workDir);
    assert.equal(write.status, 2, `stdout: ${write.stdout}\nstderr: ${write.stderr}`);
    assert.match(write.stderr, /hostile JSDoc directive/);
    assert.equal(existsSync(join(workDir, 'src', 'generated')), false, 'nothing must be written');
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
});
