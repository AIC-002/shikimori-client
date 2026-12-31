// Запрет import.meta в runtime-коде (§4.2): правило стоит в блоке src/**,
// срабатывает на import.meta и не отменяет общие запреты erasable syntax —
// плоский конфиг заменяет значение no-restricted-syntax целиком.

import test from 'node:test';
import assert from 'node:assert/strict';
import { Linter } from 'eslint';

import eslintConfig from '../../eslint.config.js';

type RestrictedSyntaxEntry = { selector: string; message: string };
type ConfigBlock = { files?: readonly string[]; rules?: Record<string, unknown> };

const blocks = eslintConfig as unknown as readonly ConfigBlock[];

const ERASABLE_SELECTORS = [
  'TSEnumDeclaration',
  'TSModuleDeclaration[declare=false][global=false]',
  'TSParameterProperty',
];

const IMPORT_META_MESSAGE =
  '`import.meta` запрещён в runtime-коде: ломает нейтральность к сборщикам и `require(esm)`';

/**
 * Значение no-restricted-syntax из блока конфига с данным files.
 * @param {readonly string[] | undefined} files
 * @returns {readonly RestrictedSyntaxEntry[]}
 */
function restrictedSyntaxOf(files?: readonly string[]): readonly RestrictedSyntaxEntry[] {
  const block = blocks.find(
    (candidate) =>
      candidate.rules?.['no-restricted-syntax'] !== undefined &&
      (files === undefined
        ? candidate.files === undefined
        : JSON.stringify(candidate.files) === JSON.stringify(files)),
  );
  assert.ok(block !== undefined, `no config block with files ${JSON.stringify(files ?? '*')}`);
  const value = block.rules?.['no-restricted-syntax'];
  assert.ok(Array.isArray(value) && value[0] === 'error', 'no-restricted-syntax must be an array');
  return value.slice(1) as readonly RestrictedSyntaxEntry[];
}

test('the src/** block keeps the erasable syntax bans and adds the import.meta ban', () => {
  assert.deepEqual(
    restrictedSyntaxOf(undefined).map((entry) => entry.selector),
    ERASABLE_SELECTORS,
  );
  const srcSelectors = restrictedSyntaxOf(['src/**']).map((entry) => entry.selector);
  for (const selector of ERASABLE_SELECTORS) {
    assert.ok(srcSelectors.includes(selector), `src/** lost the ${selector} ban`);
  }
  assert.ok(
    srcSelectors.includes('MetaProperty[property.name="meta"]'),
    'src/** misses the import.meta ban',
  );
});

test('the import.meta ban fires on import.meta, not on new.target', () => {
  const srcValue = restrictedSyntaxOf(['src/**']);
  const linter = new Linter({ configType: 'flat' });
  const messages = linter.verify(
    'const u = import.meta.url;\nfunction f() { return new.target; }\nexport { u, f };\n',
    [{ rules: { 'no-restricted-syntax': ['error', ...srcValue] } }],
    'src/probe.mjs',
  );
  const restricted = messages.filter((message) => message.ruleId === 'no-restricted-syntax');
  assert.equal(restricted.length, 1, `expected one hit, got: ${JSON.stringify(messages)}`);
  assert.equal(restricted[0]?.message, IMPORT_META_MESSAGE);
});
