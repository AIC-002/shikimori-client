// U24 (§6.1): paginate — короткая/пустая страница, maxPages, startPage, защита
// от молчаливого обрезания, страж $page/$limit, валидация настроек при первом
// next(), прерывание.

import test from 'node:test';
import assert from 'node:assert/strict';
import { parse } from 'graphql';

import { ShikimoriArgumentError } from '../../src/errors.ts';
import type { TypedDocument, TypedDocumentNodeLike } from '../../src/graphql/typed-document.ts';
import { defineDocument } from '../../src/graphql/typed-document.ts';
import { paginate } from '../../src/helpers/paginate.ts';
import type { Requester } from '../../src/helpers/requester.ts';
import type { PageVariables, RequestOptions } from '../../src/types.ts';

interface PageResult {
  animes: { id: string }[];
}

const DOC = defineDocument<PageResult, PageVariables>(
  'query Paged($page: Int, $limit: Int) { animes(page: $page, limit: $limit) { id } }',
);

interface Call {
  variables: PageVariables;
  options: RequestOptions | undefined;
}

type Step = PageResult | Error;

function items(...ids: string[]): PageResult {
  return { animes: ids.map((id) => ({ id })) };
}

// Дубль «умеющего request()»: очередь ответов; уже прерванный сигнал
// отклоняется reason'ом, как это делает scheduler.acquire (SCH-4).
function makeRequester(steps: readonly Step[]): { requester: Requester; calls: Call[] } {
  const calls: Call[] = [];
  let index = 0;
  const requester: Requester = {
    request: <TResult, TVariables extends object>(
      _document: TypedDocument<TResult, TVariables>,
      variables: TVariables,
      options?: RequestOptions,
    ): Promise<TResult> => {
      calls.push({ variables, options });
      if (options?.signal?.aborted === true) {
        // API-9: reason пробрасывается как есть и может быть не Error
        // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors
        return Promise.reject(options.signal.reason);
      }
      const step = steps[index];
      index += 1;
      if (step === undefined) {
        return Promise.reject(new Error('paginate: unexpected request'));
      }
      if (step instanceof Error) {
        return Promise.reject(step);
      }
      return Promise.resolve(step as TResult);
    },
  };
  return { requester, calls };
}

const EXTRACT = (result: PageResult): { id: string }[] => result.animes;

async function collect<T>(iterable: AsyncIterable<T>): Promise<T[]> {
  const out: T[] = [];
  for await (const item of iterable) {
    out.push(item);
  }
  return out;
}

test('U24: короткая страница выдаётся и завершает итерацию', async () => {
  const { requester, calls } = makeRequester([items('1', '2'), items('3')]);
  const pages = await collect(paginate(requester, DOC, {}, { extract: EXTRACT, limit: 2 }));
  assert.deepEqual(pages, [[{ id: '1' }, { id: '2' }], [{ id: '3' }]]);
  assert.equal(calls.length, 2);
  assert.deepEqual(
    calls.map((call) => call.variables.page),
    [1, 2],
  );
  assert.deepEqual(
    calls.map((call) => call.variables.limit),
    [2, 2],
  );
});

test('U24: пустая первая страница завершает итерацию без выдачи', async () => {
  const { requester, calls } = makeRequester([items()]);
  const pages = await collect(paginate(requester, DOC, {}, { extract: EXTRACT, limit: 2 }));
  assert.deepEqual(pages, []);
  assert.equal(calls.length, 1);
});

test('U24: пустая страница после полной завершает итерацию', async () => {
  const { requester, calls } = makeRequester([items('1', '2'), items()]);
  const pages = await collect(paginate(requester, DOC, {}, { extract: EXTRACT, limit: 2 }));
  assert.deepEqual(pages, [[{ id: '1' }, { id: '2' }]]);
  assert.equal(calls.length, 2);
});

test('U24: maxPages ограничивает число выданных страниц', async () => {
  const { requester, calls } = makeRequester([items('1', '2'), items('3', '4'), items('5', '6')]);
  const pages = await collect(
    paginate(requester, DOC, {}, { extract: EXTRACT, limit: 2, maxPages: 2 }),
  );
  assert.deepEqual(pages, [
    [{ id: '1' }, { id: '2' }],
    [{ id: '3' }, { id: '4' }],
  ]);
  assert.equal(calls.length, 2);
});

test('U24: startPage задаёт номер первой страницы', async () => {
  const { requester, calls } = makeRequester([items('5')]);
  await collect(paginate(requester, DOC, {}, { extract: EXTRACT, limit: 2, startPage: 3 }));
  assert.deepEqual(
    calls.map((call) => call.variables.page),
    [3],
  );
});

test('DOC-8: страница длиннее limit — invalid_argument, не ранняя остановка', async () => {
  const { requester, calls } = makeRequester([items('1', '2', '3')]);
  await assert.rejects(
    collect(paginate(requester, DOC, {}, { extract: EXTRACT, limit: 2 })),
    ShikimoriArgumentError,
  );
  assert.equal(calls.length, 1);
});

test('API-1/API-4: limit 0, 51 и 1.5 отвергаются при первом next()', async () => {
  for (const limit of [0, 51, 1.5]) {
    const { requester, calls } = makeRequester([items('1')]);
    await assert.rejects(
      collect(paginate(requester, DOC, {}, { extract: EXTRACT, limit })),
      ShikimoriArgumentError,
    );
    assert.equal(calls.length, 0);
  }
});

test('API-1/API-4: startPage 0 и maxPages 0 отвергаются при первом next()', async () => {
  for (const settings of [{ startPage: 0 }, { maxPages: 0 }]) {
    const { requester, calls } = makeRequester([items('1')]);
    await assert.rejects(
      collect(paginate(requester, DOC, {}, { extract: EXTRACT, limit: 2, ...settings })),
      ShikimoriArgumentError,
    );
    assert.equal(calls.length, 0);
  }
});

test('D-0022: extract → null и undefined считаются пустой страницей', async () => {
  for (const empty of [null, undefined]) {
    const { requester, calls } = makeRequester([{ animes: [] }]);
    const pages = await collect(
      paginate(
        requester,
        DOC,
        {},
        {
          extract: (_result: PageResult): readonly { id: string }[] | null | undefined => empty,
          limit: 2,
        },
      ),
    );
    assert.deepEqual(pages, []);
    assert.equal(calls.length, 1);
  }
});

test('API-9: прерывание signal пробрасывает reason как есть', async () => {
  const { requester, calls } = makeRequester([items('1', '2'), items('3', '4')]);
  const reason = new Error('caller cancelled pagination');
  const controller = new AbortController();
  const iterator = paginate(
    requester,
    DOC,
    {},
    {
      extract: EXTRACT,
      limit: 2,
      signal: controller.signal,
    },
  )[Symbol.asyncIterator]();
  const first = await iterator.next();
  assert.deepEqual(first.value, [{ id: '1' }, { id: '2' }]);
  assert.equal(calls[0]?.options?.signal, controller.signal);
  controller.abort(reason);
  await assert.rejects(iterator.next(), (error: unknown) => error === reason);
});

test('DOC-8: страницы идут с приоритетом background; явный priority переопределяет', async () => {
  const defaultPriority = makeRequester([items('1')]);
  await collect(paginate(defaultPriority.requester, DOC, {}, { extract: EXTRACT, limit: 2 }));
  assert.deepEqual(
    defaultPriority.calls.map((call) => call.options?.priority),
    ['background'],
  );

  const explicit = makeRequester([items('1')]);
  await collect(
    paginate(explicit.requester, DOC, {}, { extract: EXTRACT, limit: 2, priority: 'user' }),
  );
  assert.deepEqual(
    explicit.calls.map((call) => call.options?.priority),
    ['user'],
  );
});

test('DOC-8: документ без $limit — rejected при первом next(), ноль запросов', async () => {
  // Без $limit сервер молча применяет дефолт 2 (§3.5) — страница «короткая»
  const noLimit = defineDocument<PageResult, PageVariables>(
    'query OnlyPage($page: Int) { animes(page: $page) { id } }',
  );
  const { requester, calls } = makeRequester([items('1', '2')]);
  await assert.rejects(
    collect(paginate(requester, noLimit, {}, { extract: EXTRACT, limit: 2 })),
    (error: unknown) => {
      assert.ok(error instanceof ShikimoriArgumentError);
      assert.match(error.message, /paginate document must use the \$limit variable/);
      return true;
    },
  );
  assert.equal(calls.length, 0);
});

test('DOC-8: документ без $page — rejected при первом next(), ноль запросов', async () => {
  // Без $page каждая итерация получает одну и ту же страницу — цикл без остановки
  const noPage = defineDocument<PageResult, PageVariables>(
    'query OnlyLimit($limit: Int) { animes(limit: $limit) { id } }',
  );
  const { requester, calls } = makeRequester([items('1', '2')]);
  await assert.rejects(
    collect(paginate(requester, noPage, {}, { extract: EXTRACT, limit: 2 })),
    ShikimoriArgumentError,
  );
  assert.equal(calls.length, 0);
});

test('DOC-8: $page/$limit внутри строк и комментариев не считаются', async () => {
  const sources = [
    'query P($page: Int) { animes(page: $page, search: "$limit") { id } }',
    'query P($page: Int) { animes(page: $page, search: """$limit""") { id } }',
    'query P($page: Int) { animes(page: $page) { id } } # $limit',
    'query P { animes { id } } # $page $limit',
  ];
  for (const source of sources) {
    const { requester, calls } = makeRequester([items('1')]);
    await assert.rejects(
      collect(
        paginate(
          requester,
          defineDocument<PageResult, PageVariables>(source),
          {},
          {
            extract: EXTRACT,
            limit: 2,
          },
        ),
      ),
      ShikimoriArgumentError,
    );
    assert.equal(calls.length, 0);
  }
});

test('DOC-8: $limit только во фрагменте принимается', async () => {
  const doc = defineDocument<PageResult, PageVariables>(`
    query Paged($page: Int, $limit: Int) {
      animes(page: $page) { ...AnimePage }
    }
    fragment AnimePage on Anime { id videos(limit: $limit) { id } }
  `);
  const { requester, calls } = makeRequester([items('1')]);
  const pages = await collect(paginate(requester, doc, {}, { extract: EXTRACT, limit: 2 }));
  assert.deepEqual(pages, [[{ id: '1' }]]);
  assert.equal(calls.length, 1);
});

test('DOC-8: DocumentNode проходит страж по напечатанному тексту', async () => {
  const ok: TypedDocumentNodeLike<PageResult, PageVariables> = parse(
    'query P($page: Int, $limit: Int) { animes(page: $page, limit: $limit) { id } }',
  );
  const fine = makeRequester([items('1')]);
  const pages = await collect(paginate(fine.requester, ok, {}, { extract: EXTRACT, limit: 2 }));
  assert.deepEqual(pages, [[{ id: '1' }]]);
  assert.equal(fine.calls.length, 1);

  const bad: TypedDocumentNodeLike<PageResult, PageVariables> = parse(
    'query P($page: Int) { animes(page: $page) { id } }',
  );
  const rejected = makeRequester([items('1')]);
  await assert.rejects(
    collect(paginate(rejected.requester, bad, {}, { extract: EXTRACT, limit: 2 })),
    ShikimoriArgumentError,
  );
  assert.equal(rejected.calls.length, 0);
});
