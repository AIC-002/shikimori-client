// S1 (DOC-10): карта скаляров SHIKIMORI_SCALARS синхронна со снимком SDL и с
// конфигом кодогенерации; schema-types.ts покрывает все объектные типы и enum.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { buildSchema, isEnumType, isObjectType, isScalarType } from 'graphql';

import { SHIKIMORI_SCALARS } from '../../src/public/schema.ts';

const root = fileURLToPath(new URL('../..', import.meta.url));
const snapshot = readFileSync(`${root}/schema/shikimori.schema.graphql`, 'utf8');
const schema = buildSchema(snapshot);
const schemaTypes = readFileSync(`${root}/src/generated/schema-types.ts`, 'utf8');

const BUILTIN_SCALARS = new Set(['String', 'Int', 'Float', 'Boolean', 'ID']);

const customScalars = Object.values(schema.getTypeMap())
  .filter(
    (type) => isScalarType(type) && !type.name.startsWith('__') && !BUILTIN_SCALARS.has(type.name),
  )
  .map((type) => type.name)
  .sort();

test('S1: custom scalars of the snapshot equal SHIKIMORI_SCALARS keys without ID (12)', () => {
  assert.equal(customScalars.length, 12);
  const mapKeysWithoutId = Object.keys(SHIKIMORI_SCALARS)
    .filter((name) => name !== 'ID')
    .sort();
  assert.deepEqual(customScalars, mapKeysWithoutId);
  assert.equal(Object.keys(SHIKIMORI_SCALARS).length, 13);
});

test('S1: codegen.ts uses the same scalars map (identity) and strictScalars', async () => {
  const config = (await import('../../codegen.ts')).default;
  assert.equal(config.config?.scalars, SHIKIMORI_SCALARS);
  assert.equal(config.config?.strictScalars, true);
});

test('S1: every object type and enum of the snapshot is exported by schema-types.ts', () => {
  const objectTypes = Object.values(schema.getTypeMap())
    .filter((type) => isObjectType(type) && !type.name.startsWith('__'))
    .map((type) => type.name);
  const enums = Object.values(schema.getTypeMap())
    .filter((type) => isEnumType(type) && !type.name.startsWith('__'))
    .map((type) => type.name);
  assert.equal(objectTypes.length, 25);
  assert.equal(enums.length, 21);
  for (const name of [...objectTypes, ...enums]) {
    assert.match(schemaTypes, new RegExp(`export type ${name}\\b`), `missing type ${name}`);
  }
});

test('S1: Scalars block keys are 5 built-in plus 13 map keys', () => {
  const block = /export type Scalars = \{([\s\S]*?)\n\};/.exec(schemaTypes)?.[1];
  assert.ok(block !== undefined, 'Scalars block not found');
  const keys = [...block.matchAll(/^ {2}([A-Za-z_][A-Za-z0-9_]*):/gm)].map((match) => match[1]);
  const expected = [...new Set([...BUILTIN_SCALARS, ...Object.keys(SHIKIMORI_SCALARS)])].sort();
  assert.deepEqual([...keys].sort(), expected);
});
