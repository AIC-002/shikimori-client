import test from 'node:test';
import assert from 'node:assert/strict';
import { print } from 'graphql';

import { normalizeDocument, scanOperations, selectOperation } from '../../src/graphql/document.ts';
import { defineDocument } from '../../src/graphql/typed-document.ts';
import type { TypedDocument } from '../../src/graphql/typed-document.ts';
import { ShikimoriArgumentError } from '../../src/errors.ts';

test('U12: anonymous shorthand form is a query without a name', () => {
  assert.deepEqual(scanOperations('{ animes { id } }'), [{ kind: 'query', name: null }]);
});

test('U12: fragment at the start is skipped, operations still found', () => {
  const query = [
    'fragment AnimeCard on Anime { id name }',
    'query GetAnimes($ids: String!) { animes(ids: $ids) { ...AnimeCard } }',
    'mutation Like { like(id: 1) { id } }',
  ].join('\n');
  assert.deepEqual(scanOperations(query), [
    { kind: 'query', name: 'GetAnimes' },
    { kind: 'mutation', name: 'Like' },
  ]);
});

test('U12: keywords inside strings, comments and block strings are not operations', () => {
  const query = [
    'query KeepOut {',
    '  field(alias: "mutation subscription fragment")',
    '  # comment with query and mutation words',
    '  other: block(description: """mutation inside block""")',
    "  single quoted: quote(value: 'query {')",
    '}',
  ].join('\n');
  assert.deepEqual(scanOperations(query), [{ kind: 'query', name: 'KeepOut' }]);
});

test('U12: keywords inside nested blocks are not operations', () => {
  const query = 'query Outer { a { mutation } b(c: { subscription: 1 }) }';
  assert.deepEqual(scanOperations(query), [{ kind: 'query', name: 'Outer' }]);
});

test('U12: directives and default input objects in the operation header', () => {
  const query =
    'query Named($filter: Filter = { status: "ongoing" }) @cached(ttl: 5) { animes(filter: $filter) { id } }';
  assert.deepEqual(scanOperations(query), [{ kind: 'query', name: 'Named' }]);
});

test('U12: keyword prefixed names are not keywords', () => {
  // queryFoo — неизвестное слово, а не операция; блок после него — анонимный query
  assert.deepEqual(scanOperations('queryFoo { id }'), [{ kind: 'query', name: null }]);
  assert.deepEqual(scanOperations('{ mutationField }'), [{ kind: 'query', name: null }]);
});

test('U12: escaped quotes and braces inside literals do not end them early', () => {
  const escaped = 'query Q { f(v: "mu\\"tation } subscription") g(w: \'x}\') }';
  assert.deepEqual(scanOperations(escaped), [{ kind: 'query', name: 'Q' }]);
  const blockEscaped = '{ f(d: """a\\"\\"\\"b { mutation""") }';
  assert.deepEqual(scanOperations(blockEscaped), [{ kind: 'query', name: null }]);
});

test('U12: unterminated literals run to the end without operations inside', () => {
  assert.deepEqual(scanOperations('query Q { f(v: "open mutation {'), [
    { kind: 'query', name: 'Q' },
  ]);
  assert.deepEqual(scanOperations('# only a comment'), []);
});

test('U12: comments and literals between keyword, name and selection set', () => {
  const spaced = 'query # what\n Q($a: String = "\\") }") @d(x: [1, 2]) { f }';
  assert.deepEqual(scanOperations(spaced), [{ kind: 'query', name: 'Q' }]);
  const fragment = 'fragment F on T @dir(x: 1) # c\n { a }';
  assert.deepEqual(scanOperations(fragment), []);
});

test('U12: literals and comments inside selection sets are skipped whole', () => {
  const nested = 'mutation M { a { b(v: "{") } # }\n c(d: """}""") }';
  assert.deepEqual(scanOperations(nested), [{ kind: 'mutation', name: 'M' }]);
});

test('U12: stray top-level punctuation is ignored', () => {
  assert.deepEqual(scanOperations('query Q { a } , ; { b }'), [
    { kind: 'query', name: 'Q' },
    { kind: 'query', name: null },
  ]);
});

test('U12: selection by operationName among several operations', () => {
  const operations = scanOperations('query A { a } query B { b } mutation C { c }');
  assert.equal(selectOperation(operations, 'B').name, 'B');
  assert.equal(selectOperation(operations, 'C').kind, 'mutation');
});

test('U12: several operations without operationName are rejected', () => {
  const operations = scanOperations('query A { a } query B { b }');
  assert.throws(() => selectOperation(operations, undefined), ShikimoriArgumentError);
});

test('U12: missing requested operation is rejected', () => {
  const operations = scanOperations('query A { a }');
  assert.throws(() => selectOperation(operations, 'Nope'), ShikimoriArgumentError);
});

test('U12: document without operations is rejected', () => {
  assert.throws(() => selectOperation([], undefined), ShikimoriArgumentError);
});

test('U12: subscription is rejected', () => {
  const operations = scanOperations('subscription Live { tick }');
  assert.throws(() => selectOperation(operations, undefined), ShikimoriArgumentError);
  assert.throws(() => selectOperation(operations, 'Live'), ShikimoriArgumentError);
});

test('U12: empty and whitespace-only documents are rejected', async () => {
  await assert.rejects(normalizeDocument('', undefined), ShikimoriArgumentError);
  await assert.rejects(normalizeDocument('  \n\t ', undefined), ShikimoriArgumentError);
});

test('DOC-1: normalizeDocument passes a string through', async () => {
  const query = 'query Q { a }';
  const normalized = await normalizeDocument(query, undefined);
  assert.equal(normalized.query, query);
  assert.equal(normalized.kind, 'query');
  assert.equal(normalized.name, 'Q');
});

test('DOC-1: normalizeDocument reads a string-like object via toString()', async () => {
  const document = defineDocument<{ a: number }, Record<string, never>>('query Q { a }');
  const normalized = await normalizeDocument(document, undefined);
  assert.equal(normalized.query, 'query Q { a }');
  assert.equal(normalized.name, 'Q');
});

test('DOC-1: non-document values are rejected', async () => {
  const notADocument = 42 as unknown as TypedDocument<unknown, never>;
  const notAnObject = null as unknown as TypedDocument<unknown, never>;
  await assert.rejects(normalizeDocument(notADocument, undefined), ShikimoriArgumentError);
  await assert.rejects(normalizeDocument(notAnObject, undefined), ShikimoriArgumentError);
});

test('DOC-2: DocumentNode is printed through graphql', async () => {
  const parsed = (await import('graphql')).parse('query Q { a }');
  const normalized = await normalizeDocument(parsed, undefined);
  assert.equal(normalized.query, print(parsed));
  assert.equal(normalized.name, 'Q');
});

test('DOC-3: operationName selects within normalizeDocument', async () => {
  const normalized = await normalizeDocument('query A { a } query B { b }', 'B');
  assert.equal(normalized.name, 'B');
  await assert.rejects(
    normalizeDocument('query A { a } query B { b }', undefined),
    ShikimoriArgumentError,
  );
});

test('DOC-4: scanner behaviour is identical for DocumentNode and string', async () => {
  const source = 'fragment F on T { x }\nquery Q { ...F }';
  const fromString = await normalizeDocument(source, undefined);
  const parsed = (await import('graphql')).parse(source);
  const fromNode = await normalizeDocument(parsed, undefined);
  assert.deepEqual(
    { kind: fromString.kind, name: fromString.name },
    { kind: fromNode.kind, name: fromNode.name },
  );
});
