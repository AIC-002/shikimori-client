// U22/U23 (§6.1): byIds — чанкование, дедупликация, invalid/missing, порядок,
// comma/list, адаптивное деление при бюджетной ошибке.

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  ShikimoriArgumentError,
  ShikimoriGraphQLError,
  ShikimoriNetworkError,
} from '../../src/errors.ts';
import type { GraphQLErrorItem } from '../../src/types.ts';
import type { TypedDocument } from '../../src/graphql/typed-document.ts';
import { defineDocument } from '../../src/graphql/typed-document.ts';
import { byIds } from '../../src/helpers/by-ids.ts';
import type { Requester } from '../../src/helpers/requester.ts';
import type { RequestOptions } from '../../src/types.ts';

interface IdsResult {
  animes: { id: string }[];
}

interface IdsVars {
  ids: string | string[];
  limit?: number | undefined;
}

const DOC = defineDocument<IdsResult, IdsVars>(
  'query ByIds($ids: String!, $limit: Int) { animes(ids: $ids, limit: $limit) { id } }',
);

interface Call {
  variables: IdsVars;
  options: RequestOptions | undefined;
}

function items(...ids: string[]): IdsResult {
  return { animes: ids.map((id) => ({ id })) };
}

function makeRequester<TResult>(steps: readonly (TResult | Error)[]): {
  requester: Requester;
  calls: Call[];
} {
  const calls: Call[] = [];
  let index = 0;
  const requester: Requester = {
    request: <TResult, TVariables extends object>(
      _document: TypedDocument<TResult, TVariables>,
      variables: TVariables,
      options?: RequestOptions,
    ): Promise<TResult> => {
      calls.push({ variables: variables as unknown as IdsVars, options });
      if (options?.signal?.aborted === true) {
        // API-9: reason пробрасывается как есть и может быть не Error
        // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors
        return Promise.reject(options.signal.reason);
      }
      const step = steps[index];
      index += 1;
      if (step === undefined) {
        return Promise.reject(new Error('byIds: unexpected request'));
      }
      if (step instanceof Error) {
        return Promise.reject(step);
      }
      return Promise.resolve(step as TResult);
    },
  };
  return { requester, calls };
}

function graphQLError(
  message: string,
  hint: 'result_budget_exceeded' | null,
): ShikimoriGraphQLError {
  const errors: GraphQLErrorItem[] = [{ message }];
  return new ShikimoriGraphQLError({ phase: 'execution', errors, data: null, hint });
}

const EXTRACT = (result: IdsResult): { id: string }[] => result.animes;
const GET_ID = (item: { id: string }): string => item.id;

test('U22: валидные id режутся на чанки chunkSize и идут последовательно', async () => {
  const { requester, calls } = makeRequester([items('1', '2'), items('3', '4'), items('5')]);
  const result = await byIds(requester, DOC, ['1', '2', '3', '4', '5'], {
    extract: EXTRACT,
    getId: GET_ID,
    variables: {},
    chunkSize: 2,
  });
  assert.deepEqual(
    result.items.map((item) => item.id),
    ['1', '2', '3', '4', '5'],
  );
  assert.deepEqual(result.missing, []);
  assert.deepEqual(result.invalid, []);
  assert.deepEqual(
    calls.map((call) => call.variables.ids),
    ['1,2', '3,4', '5'],
  );
});

test('U22: дедупликация по строковому значению с сохранением порядка первого вхождения', async () => {
  const { requester, calls } = makeRequester([items('2', '1', '3')]);
  const result = await byIds(requester, DOC, ['2', '1', '2', 1, '3'], {
    extract: EXTRACT,
    getId: GET_ID,
    variables: {},
  });
  assert.deepEqual(
    result.items.map((item) => item.id),
    ['2', '1', '3'],
  );
  assert.deepEqual(
    calls.map((call) => call.variables.ids),
    ['2,1,3'],
  );
});

test('U22: нецифровые id — invalid, в порядке запроса и без повторов', async () => {
  const { requester } = makeRequester([items('1')]);
  const result = await byIds(requester, DOC, ['abc', 1.5, 'abc', 1, Number.NaN], {
    extract: EXTRACT,
    getId: GET_ID,
    variables: {},
  });
  assert.deepEqual(result.invalid, ['abc', '1.5', 'NaN']);
  assert.deepEqual(
    result.items.map((item) => item.id),
    ['1'],
  );
});

test('U22: missing — запрошенные, но не полученные; items — в порядке запроса', async () => {
  const { requester } = makeRequester([items('3', '1')]);
  const result = await byIds(requester, DOC, ['1', '2', '3', '4'], {
    extract: EXTRACT,
    getId: GET_ID,
    variables: {},
  });
  assert.deepEqual(
    result.items.map((item) => item.id),
    ['1', '3'],
  );
  assert.deepEqual(result.missing, ['2', '4']);
});

test('U22: format list передаёт переменной массив строк', async () => {
  const { requester, calls } = makeRequester([items('1', '2')]);
  await byIds(requester, DOC, ['1', '2'], {
    extract: EXTRACT,
    getId: GET_ID,
    variables: {},
    format: 'list',
  });
  assert.deepEqual(
    calls.map((call) => call.variables.ids),
    [['1', '2']],
  );
});

test('U22: прочие переменные документа пробрасываются в каждый чанк', async () => {
  const { requester, calls } = makeRequester([items('1'), items('2')]);
  await byIds(requester, DOC, ['1', '2'], {
    extract: EXTRACT,
    getId: GET_ID,
    variables: { limit: 50 },
    chunkSize: 1,
  });
  assert.deepEqual(
    calls.map((call) => call.variables.limit),
    [50, 50],
  );
});

test('D-0022: extract → null/undefined кладёт все id чанка в missing', async () => {
  for (const empty of [null, undefined]) {
    const { requester, calls } = makeRequester([{ animes: [] }]);
    const result = await byIds(requester, DOC, ['1', '2'], {
      extract: (_result: IdsResult): readonly { id: string }[] | null | undefined => empty,
      getId: GET_ID,
      variables: {},
    });
    assert.deepEqual(result.items, []);
    assert.deepEqual(result.missing, ['1', '2']);
    assert.equal(calls.length, 1);
  }
});

test('API-1/API-4: chunkSize 0 и 1.5 — rejected promise', async () => {
  for (const chunkSize of [0, 1.5]) {
    const { requester, calls } = makeRequester([items('1')]);
    await assert.rejects(
      byIds(requester, DOC, ['1'], { extract: EXTRACT, getId: GET_ID, variables: {}, chunkSize }),
      ShikimoriArgumentError,
    );
    assert.equal(calls.length, 0);
  }
});

test('U22: приоритет background по умолчанию; signal пробрасывается как есть', async () => {
  const controller = new AbortController();
  const { requester, calls } = makeRequester([items('1'), items('2')]);
  await byIds(requester, DOC, ['1', '2'], {
    extract: EXTRACT,
    getId: GET_ID,
    variables: {},
    chunkSize: 1,
    signal: controller.signal,
  });
  assert.deepEqual(
    calls.map((call) => call.options?.priority),
    ['background', 'background'],
  );
  assert.deepEqual(
    calls.map((call) => call.options?.signal),
    [controller.signal, controller.signal],
  );
});

test('U22: пустой список валидных id — ноль запросов', async () => {
  const { requester, calls } = makeRequester([]);
  const result = await byIds(requester, DOC, ['abc'], {
    extract: EXTRACT,
    getId: GET_ID,
    variables: {},
  });
  assert.deepEqual(result, { items: [], missing: [], invalid: ['abc'] });
  assert.equal(calls.length, 0);
});

test('U23: чанк длины 4 с бюджетной ошибкой делится на два запроса по 2', async () => {
  const { requester, calls } = makeRequester([
    graphQLError('Query result budget exceeded', 'result_budget_exceeded'),
    items('1', '2'),
    items('3', '4'),
  ]);
  const result = await byIds(requester, DOC, ['1', '2', '3', '4'], {
    extract: EXTRACT,
    getId: GET_ID,
    variables: {},
  });
  assert.deepEqual(
    result.items.map((item) => item.id),
    ['1', '2', '3', '4'],
  );
  assert.deepEqual(
    calls.map((call) => call.variables.ids),
    ['1,2,3,4', '1,2', '3,4'],
  );
});

test('U23: чанк длины 2 делится на два запроса по 1', async () => {
  const { requester, calls } = makeRequester([
    graphQLError('Query result budget exceeded', 'result_budget_exceeded'),
    items('7'),
    items('9'),
  ]);
  const result = await byIds(requester, DOC, ['7', '9'], {
    extract: EXTRACT,
    getId: GET_ID,
    variables: {},
  });
  assert.deepEqual(
    result.items.map((item) => item.id),
    ['7', '9'],
  );
  assert.deepEqual(
    calls.map((call) => call.variables.ids),
    ['7,9', '7', '9'],
  );
});

test('U23: деление рекурсивно — упавшая половина делится снова', async () => {
  const { requester, calls } = makeRequester([
    graphQLError('Query result budget exceeded', 'result_budget_exceeded'),
    graphQLError('Query result budget exceeded', 'result_budget_exceeded'),
    items('1'),
    items('2'),
    items('3', '4'),
  ]);
  const result = await byIds(requester, DOC, ['1', '2', '3', '4'], {
    extract: EXTRACT,
    getId: GET_ID,
    variables: {},
  });
  assert.deepEqual(
    result.items.map((item) => item.id),
    ['1', '2', '3', '4'],
  );
  assert.deepEqual(
    calls.map((call) => call.variables.ids),
    ['1,2,3,4', '1,2', '1', '2', '3,4'],
  );
});

test('U23: одиночный id с бюджетной ошибкой пробрасывается', async () => {
  const { requester, calls } = makeRequester([
    graphQLError('Query result budget exceeded', 'result_budget_exceeded'),
  ]);
  await assert.rejects(
    byIds(requester, DOC, ['1'], { extract: EXTRACT, getId: GET_ID, variables: {} }),
    (error: unknown) =>
      error instanceof ShikimoriGraphQLError && error.hint === 'result_budget_exceeded',
  );
  assert.equal(calls.length, 1);
});

test('U23: adaptive false пробрасывает бюджетную ошибку без деления', async () => {
  const { requester, calls } = makeRequester([
    graphQLError('Query result budget exceeded', 'result_budget_exceeded'),
  ]);
  await assert.rejects(
    byIds(requester, DOC, ['1', '2', '3', '4'], {
      extract: EXTRACT,
      getId: GET_ID,
      variables: {},
      adaptive: false,
    }),
    ShikimoriGraphQLError,
  );
  assert.equal(calls.length, 1);
});

test('U23: прочая GraphQL-ошибка пробрасывается без деления', async () => {
  const { requester, calls } = makeRequester([graphQLError('Invalid IDs', null)]);
  await assert.rejects(
    byIds(requester, DOC, ['1', '2', '3', '4'], { extract: EXTRACT, getId: GET_ID, variables: {} }),
    (error: unknown) => error instanceof ShikimoriGraphQLError && error.hint === null,
  );
  assert.equal(calls.length, 1);
});

test('U23: транспортная ошибка пробрасывается без деления', async () => {
  const { requester, calls } = makeRequester([
    new ShikimoriNetworkError({ cause: new Error('socket hang up') }),
  ]);
  await assert.rejects(
    byIds(requester, DOC, ['1', '2', '3', '4'], { extract: EXTRACT, getId: GET_ID, variables: {} }),
    ShikimoriNetworkError,
  );
  assert.equal(calls.length, 1);
});

test('DOC-9: документ без $ids — rejected promise, ноль запросов', async () => {
  // IdsVariables.ids обязателен, но defineDocument — утверждение, не проверка
  const noIds = defineDocument<IdsResult, IdsVars>(
    'query NoIds($limit: Int) { animes(limit: $limit) { id } }',
  );
  const { requester, calls } = makeRequester([items('1')]);
  await assert.rejects(
    byIds(requester, noIds, ['1'], { extract: EXTRACT, getId: GET_ID, variables: {} }),
    (error: unknown) => {
      assert.ok(error instanceof ShikimoriArgumentError);
      assert.match(error.message, /byIds document must use the \$ids variable/);
      return true;
    },
  );
  assert.equal(calls.length, 0);
});

test('U22: незапрошенный id отброшен; повтор запрошенного берёт первый элемент', async () => {
  interface RatedResult {
    animes: { id: string; score: number }[];
  }
  const ratedDoc = defineDocument<RatedResult, IdsVars>(
    'query Rated($ids: String!) { animes(ids: $ids) { id score } }',
  );
  const { requester } = makeRequester([
    {
      animes: [
        { id: '1', score: 1 },
        { id: '9', score: 3 },
        { id: '1', score: 2 },
      ],
    },
  ]);
  const result = await byIds(requester, ratedDoc, ['1'], {
    extract: (result: RatedResult) => result.animes,
    getId: (item) => item.id,
    variables: {},
  });
  assert.deepEqual(result.items, [{ id: '1', score: 1 }]);
  assert.deepEqual(result.missing, []);
  assert.deepEqual(result.invalid, []);
});
