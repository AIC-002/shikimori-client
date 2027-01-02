// S2 (DOC-6, DOC-10): встроенные документы валидны против снимка, не выбирают
// @deprecated-поля, укладываются в лимиты сервера и побайтово совпадают с
// экспортированными XxxDocument (свежесть кодогенерации).

import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  buildSchema,
  Kind,
  NoDeprecatedCustomRule,
  parse,
  print,
  specifiedRules,
  validate,
  type ConstValueNode,
  type DocumentNode,
  type FieldNode,
  type OperationDefinitionNode,
  type SelectionNode,
  type TypeNode,
  type VariableDefinitionNode,
} from 'graphql';

import {
  AnimeByIdsDocument,
  AnimeCharactersDocument,
  AnimeDetailsDocument,
  AnimesOrderedByIdDocument,
  CharactersByIdsDocument,
  CurrentUserDocument,
  GenresDocument,
  MangaByIdsDocument,
  MangaDetailsDocument,
  MangasOrderedByIdDocument,
  OwnUserRatesDocument,
  PeopleByIdsDocument,
} from '../../src/public/operations.ts';

const root = fileURLToPath(new URL('../..', import.meta.url));
const operationsDir = `${root}/src/operations`;
const schema = buildSchema(readFileSync(`${root}/schema/shikimori.schema.graphql`, 'utf8'));

const DOCUMENTS: Readonly<Record<string, { toString(): string }>> = {
  'anime-by-ids.graphql': AnimeByIdsDocument,
  'anime-characters.graphql': AnimeCharactersDocument,
  'anime-details.graphql': AnimeDetailsDocument,
  'animes-ordered-by-id.graphql': AnimesOrderedByIdDocument,
  'characters-by-ids.graphql': CharactersByIdsDocument,
  'current-user.graphql': CurrentUserDocument,
  'genres.graphql': GenresDocument,
  'manga-by-ids.graphql': MangaByIdsDocument,
  'manga-details.graphql': MangaDetailsDocument,
  'mangas-ordered-by-id.graphql': MangasOrderedByIdDocument,
  'own-user-rates.graphql': OwnUserRatesDocument,
  'people-by-ids.graphql': PeopleByIdsDocument,
};

// $ids по таблице §5.11: строка через запятую, people — список [ID!]!.
const IDS_TYPES: Readonly<Record<string, string>> = {
  'anime-by-ids.graphql': 'String!',
  'anime-characters.graphql': 'String!',
  'manga-by-ids.graphql': 'String!',
  'characters-by-ids.graphql': 'String!',
  'anime-details.graphql': 'String!',
  'manga-details.graphql': 'String!',
  'people-by-ids.graphql': '[ID!]!',
};

function operationOf(document: DocumentNode): OperationDefinitionNode {
  const operations = document.definitions.filter(
    (definition): definition is OperationDefinitionNode =>
      definition.kind === Kind.OPERATION_DEFINITION,
  );
  assert.equal(operations.length, 1, 'exactly one operation per file');
  return operations[0] as OperationDefinitionNode;
}

/** Глубина выборки: корневые поля = 1 (лимит сервера — 5, §3.5). */
function selectionDepth(selections: readonly SelectionNode[], depth: number): number {
  let max = depth - 1;
  for (const selection of selections) {
    if (selection.kind === Kind.FIELD) {
      max = Math.max(
        max,
        selection.selectionSet === undefined
          ? depth
          : selectionDepth(selection.selectionSet.selections, depth + 1),
      );
    }
  }
  return max;
}

function collectFields(selections: readonly SelectionNode[], acc: FieldNode[]): FieldNode[] {
  for (const selection of selections) {
    if (selection.kind === Kind.FIELD) {
      acc.push(selection);
      if (selection.selectionSet !== undefined) {
        collectFields(selection.selectionSet.selections, acc);
      }
    }
  }
  return acc;
}

function typeString(type: TypeNode): string {
  return print(type);
}

function variableMap(operation: OperationDefinitionNode): Map<string, VariableDefinitionNode> {
  return new Map(
    (operation.variableDefinitions ?? []).map((definition) => [
      definition.variable.name.value,
      definition,
    ]),
  );
}

const files = readdirSync(operationsDir)
  .filter((name) => name.endsWith('.graphql'))
  .sort();

test('S2: file set matches the twelve operations', () => {
  assert.deepEqual(files, Object.keys(DOCUMENTS).sort());
});

test('S2: documents validate against the snapshot without deprecated fields', () => {
  for (const name of files) {
    const document = parse(readFileSync(`${operationsDir}/${name}`, 'utf8'));
    const errors = validate(schema, document, [...specifiedRules, NoDeprecatedCustomRule]);
    assert.deepEqual(errors, [], `${name}: ${errors.map((error) => error.message).join('; ')}`);
  }
});

test('S2: operation names are unique', () => {
  const names = files.map(
    (name) => operationOf(parse(readFileSync(`${operationsDir}/${name}`, 'utf8'))).name?.value,
  );
  assert.equal(names.length, 12);
  assert.equal(new Set(names).size, 12);
});

test('S2: depth <= 5, no userRate/relationEn/relationRu, limit on list roots', () => {
  const queryType = schema.getQueryType();
  if (queryType === undefined || queryType === null) {
    throw new Error('snapshot has no Query type');
  }
  const queryFields = queryType.getFields();
  for (const name of files) {
    const document = parse(readFileSync(`${operationsDir}/${name}`, 'utf8'));
    const operation = operationOf(document);
    assert.ok(selectionDepth(operation.selectionSet.selections, 1) <= 5, `${name}: depth`);

    const fields = collectFields(operation.selectionSet.selections, []);
    for (const field of fields) {
      assert.notEqual(
        field.name.value,
        'userRate',
        `${name}: userRate is only allowed in required documents`,
      );
      assert.ok(
        field.name.value !== 'relationEn' && field.name.value !== 'relationRu',
        `${name}: deprecated relation field`,
      );
    }

    for (const field of operation.selectionSet.selections) {
      if (field.kind !== Kind.FIELD) {
        continue;
      }
      const schemaField = queryFields[field.name.value];
      assert.ok(schemaField !== undefined, `${name}: unknown root field ${field.name.value}`);
      const isList = schemaField.type.toString().includes('[');
      if (isList && 'limit' in schemaField.args) {
        const limit = field.arguments?.find((arg) => arg.name.value === 'limit');
        assert.ok(limit !== undefined, `${name}: root list field ${field.name.value} sets limit`);
      }
    }
  }
});

test('S2: pagination documents fix page/limit/order; $ids types match the table', () => {
  const expectedOrder: Readonly<Record<string, string>> = {
    'animes-ordered-by-id.graphql': 'OrderEnum',
    'mangas-ordered-by-id.graphql': 'OrderEnum',
    'own-user-rates.graphql': 'UserRateOrderInputType',
  };
  for (const name of files) {
    const operation = operationOf(parse(readFileSync(`${operationsDir}/${name}`, 'utf8')));
    const variables = variableMap(operation);
    const idsType = IDS_TYPES[name];
    if (idsType !== undefined) {
      assert.equal(typeString(variables.get('ids')?.type as TypeNode), idsType, `${name}: $ids`);
    }
    const orderKind = expectedOrder[name];
    if (orderKind === undefined) {
      continue;
    }
    assert.ok(variables.has('page'), `${name}: $page`);
    assert.ok(variables.has('limit'), `${name}: $limit`);
    const page = variables.get('page');
    const limit = variables.get('limit');
    const order = variables.get('order');
    assert.equal(typeString(page?.type as TypeNode), 'PositiveInt', `${name}: $page type`);
    assert.equal(print(page?.defaultValue as ConstValueNode), '1', `${name}: $page default`);
    assert.equal(typeString(limit?.type as TypeNode), 'PositiveInt', `${name}: $limit type`);
    assert.equal(print(limit?.defaultValue as ConstValueNode), '50', `${name}: $limit default`);
    assert.equal(typeString(order?.type as TypeNode), orderKind, `${name}: $order type`);
    // Стабильный порядок — условие корректной пагинации (§5.11)
    assert.equal(
      print(order?.defaultValue as ConstValueNode),
      orderKind === 'OrderEnum' ? 'id' : '{ field: id, order: asc }',
      `${name}: $order default`,
    );
  }
});

test('S2: exported XxxDocument strings equal the .graphql files (freshness)', () => {
  for (const [name, document] of Object.entries(DOCUMENTS)) {
    const fileText = readFileSync(`${operationsDir}/${name}`, 'utf8');
    const exportedText = String(document);
    assert.equal(
      print(parse(exportedText)),
      print(parse(fileText)),
      `${name}: generated document is stale`,
    );
  }
});

test('S2: anime-characters — без description/descriptionHtml/rolesRu, глубина ровно 5', () => {
  const text = String(AnimeCharactersDocument);
  for (const forbidden of [
    'description',
    'descriptionHtml',
    'rolesRu',
    'relationEn',
    'relationRu',
    'userRate',
  ]) {
    assert.ok(!text.includes(forbidden), `anime-characters must not contain ${forbidden}`);
  }
  const operation = operationOf(parse(text));
  assert.equal(selectionDepth(operation.selectionSet.selections, 1), 5);
  const rootField = operation.selectionSet.selections.find(
    (selection): selection is FieldNode => selection.kind === Kind.FIELD,
  );
  const limitArg = rootField?.arguments?.find((arg) => arg.name.value === 'limit');
  assert.ok(limitArg !== undefined, 'anime-characters root field declares limit');
  assert.ok(variableMap(operation).has('limit'), 'anime-characters declares $limit');
});
