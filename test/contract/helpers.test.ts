// Сквозные сценарии helper'ов стадии 3b через дубль сервера: paginate по трём
// страницам, byIds с адаптивным делением на фикстуре budget-exceeded.json и
// форма тела запроса (ids строкой и массивом).

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { ShikimoriClient } from '../../src/client.ts';
import { defineDocument } from '../../src/graphql/typed-document.ts';
import type { ShikimoriEvent } from '../../src/observability.ts';
import { startMockServer } from './mock-server.ts';

const fixturesDir = fileURLToPath(new URL('../fixtures/', import.meta.url));

function fixture(name: string): string {
  return readFileSync(`${fixturesDir}${name}`, 'utf8').trim();
}

function animesBody(ids: string[]): string {
  return JSON.stringify({ data: { animes: ids.map((id) => ({ id })) } });
}

const BASE = {
  userAgent: 'shikimori-client-test/0',
  rateLimit: { minIntervalMs: 0 },
  retries: 0,
} as const;

const PAGED_DOC = defineDocument<
  { animes: { id: string }[] },
  { page?: number | null; limit?: number | null; order?: string }
>(
  'query Paged($page: Int, $limit: Int, $order: AnimesOrderEnum) { animes(page: $page, limit: $limit, order: $order) { id } }',
);

const IDS_DOC = defineDocument<{ animes: { id: string }[] }, { ids: string }>(
  'query AnimeByIds($ids: String!) { animes(ids: $ids) { id } }',
);

const IDS_LIST_DOC = defineDocument<{ animes: { id: string }[] }, { ids: string[] }>(
  'query PeopleByIds($ids: [ID!]!) { people(ids: $ids) { id } }',
);

test('DOC-8: paginate по дублю — три страницы, последняя короткая, priority background', async () => {
  const server = await startMockServer([
    { body: animesBody(['1', '2']) },
    { body: animesBody(['3', '4']) },
    { body: animesBody(['5']) },
  ]);
  const events: ShikimoriEvent[] = [];
  const client = new ShikimoriClient({
    ...BASE,
    baseUrl: server.baseUrl,
    onEvent: (event) => events.push(event),
  });
  try {
    const pages: string[][] = [];
    for await (const page of client.paginate(
      PAGED_DOC,
      { order: 'id' },
      {
        extract: (result) => result.animes,
        limit: 2,
      },
    )) {
      pages.push(page.map((anime) => anime.id));
    }
    assert.deepEqual(pages, [['1', '2'], ['3', '4'], ['5']]);
    assert.equal(server.requests.length, 3);
    assert.deepEqual(
      server.requests.map(
        (request) => (JSON.parse(request.body) as { variables: object }).variables,
      ),
      [
        { order: 'id', page: 1, limit: 2 },
        { order: 'id', page: 2, limit: 2 },
        { order: 'id', page: 3, limit: 2 },
      ],
    );
    const queued = events.filter((event) => event.type === 'request_queued');
    assert.equal(queued.length, 3);
    assert.ok(
      queued.every((event) => event.type === 'request_queued' && event.priority === 'background'),
    );
  } finally {
    await client.close();
    await server.close();
  }
});

test('DOC-9: byIds делит чанк при бюджетной ошибке (фикстура budget-exceeded)', async () => {
  const server = await startMockServer([
    { body: fixture('budget-exceeded.json') },
    { body: animesBody(['5114']) },
    { body: animesBody(['2']) },
  ]);
  const client = new ShikimoriClient({ ...BASE, baseUrl: server.baseUrl });
  try {
    const result = await client.byIds(IDS_DOC, ['5114', '2', '3', '4'], {
      extract: (response) => response.animes,
      getId: (anime) => anime.id,
      chunkSize: 4,
      variables: {},
    });
    assert.deepEqual(
      result.items.map((anime) => anime.id),
      ['5114', '2'],
    );
    assert.deepEqual(result.missing, ['3', '4']);
    assert.deepEqual(result.invalid, []);
    assert.equal(server.requests.length, 3);
    assert.deepEqual(
      server.requests.map(
        (request) => (JSON.parse(request.body) as { variables: { ids: string } }).variables.ids,
      ),
      ['5114,2,3,4', '5114,2', '3,4'],
    );
  } finally {
    await client.close();
    await server.close();
  }
});

test('DOC-9: форма ids в теле запроса — строка для comma, массив для list', async () => {
  const server = await startMockServer([{ body: animesBody(['1']) }, { body: animesBody(['2']) }]);
  const client = new ShikimoriClient({ ...BASE, baseUrl: server.baseUrl });
  try {
    const comma = await client.byIds(IDS_DOC, ['1'], {
      extract: (response) => response.animes,
      getId: (anime) => anime.id,
      variables: {},
    });
    assert.deepEqual(
      comma.items.map((anime) => anime.id),
      ['1'],
    );
    const list = await client.byIds(IDS_LIST_DOC, ['2'], {
      extract: (response) => response.animes,
      getId: (anime) => anime.id,
      variables: {},
      format: 'list',
    });
    assert.deepEqual(
      list.items.map((anime) => anime.id),
      ['2'],
    );

    const commaVariables = (JSON.parse(server.requests[0]?.body ?? '{}') as { variables: object })
      .variables;
    assert.deepEqual(commaVariables, { ids: '1' });
    const listVariables = (JSON.parse(server.requests[1]?.body ?? '{}') as { variables: object })
      .variables;
    assert.deepEqual(listVariables, { ids: ['2'] });
  } finally {
    await client.close();
    await server.close();
  }
});
