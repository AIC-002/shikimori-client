// U29 (DOC-7): обёртки операций принудительно требуют токен у приватных,
// скрывают управляемые helper'ом переменные и режут детали по 10 id.

import test from 'node:test';
import assert from 'node:assert/strict';

import type { Requester } from '../../src/helpers/requester.ts';
import type { RequestOptions } from '../../src/types.ts';
import {
  animesOrderedById,
  animeByIds,
  animeCharacters,
  animeDetails,
  charactersByIds,
  currentUser,
  genres,
  mangaByIds,
  mangaDetails,
  mangasOrderedById,
  ownUserRates,
  peopleByIds,
} from '../../src/public/operations.ts';
import type {
  AnimesOrderedByIdQueryVariables,
  OwnUserRatesQueryVariables,
} from '../../src/public/operations.ts';

interface RecordedCall {
  readonly document: unknown;
  readonly variables: object;
  readonly options: RequestOptions | undefined;
}

/**
 * Стаб Requester: отвечает по счётчику вызовов, всё записывает.
 * @param respond i-й элемент — результат i-го вызова
 */
function stubRequester(respond: readonly object[]): {
  requester: Requester;
  calls: RecordedCall[];
} {
  const calls: RecordedCall[] = [];
  const requester: Requester = {
    request(document, variables, options) {
      const index = calls.length;
      calls.push({ document, variables, options });
      return Promise.resolve((respond[index] ?? {}) as never);
    },
  };
  return { requester, calls };
}

test('U29: currentUser forces auth required', async () => {
  const { requester, calls } = stubRequester([{ currentUser: null }]);
  await currentUser(requester);
  assert.equal(calls.length, 1);
  assert.equal(calls[0]?.options?.auth, 'required');
});

test('U29: ownUserRates forces auth, hides userId and pins order by id', async () => {
  const rate = { id: '1' };
  const { requester, calls } = stubRequester([{ userRates: [rate] }]);
  const pages: unknown[][] = [];
  for await (const page of ownUserRates(requester, {
    targetType: 'Anime',
    userId: '999',
    order: { field: 'updated_at', order: 'desc' },
  } as unknown as Omit<OwnUserRatesQueryVariables, 'userId' | 'order' | 'page' | 'limit'>)) {
    pages.push(page);
  }
  assert.deepEqual(pages, [[rate]]);
  assert.equal(calls.length, 1);
  assert.equal(calls[0]?.options?.auth, 'required');
  const variables = calls[0]?.variables as Record<string, unknown>;
  assert.equal(variables.userId, undefined);
  assert.deepEqual(variables.order, { field: 'id', order: 'asc' });
  assert.equal(variables.page, 1);
  assert.equal(variables.limit, 50);
});

test('U29: animesOrderedById overrides caller order with id', async () => {
  const { requester, calls } = stubRequester([{ animes: [] }]);
  const smuggled = { order: 'ranked' } as unknown as Omit<
    AnimesOrderedByIdQueryVariables,
    'page' | 'limit' | 'order'
  >;
  for await (const _page of animesOrderedById(requester, smuggled)) {
    void _page;
  }
  assert.equal(calls.length, 1);
  const variables = calls[0]?.variables as Record<string, unknown>;
  assert.equal(variables.order, 'id');
  assert.equal(variables.limit, 50);
  assert.equal(variables.page, 1);
});

test('U29: mangasOrderedById pins order and pages by document limit', async () => {
  const { requester, calls } = stubRequester([{ mangas: [{ id: '1' }] }]);
  for await (const _page of mangasOrderedById(requester, {})) {
    void _page;
  }
  const variables = calls[0]?.variables as Record<string, unknown>;
  assert.equal(variables.order, 'id');
  assert.equal(variables.limit, 50);
  assert.equal(calls[0]?.options?.priority, 'background');
});

test('U29: animeDetails chunks 12 ids into 10 and 2', async () => {
  const { requester, calls } = stubRequester([{ animes: [] }, { animes: [] }]);
  const ids = Array.from({ length: 12 }, (_, index) => index + 1);
  const result = await animeDetails(requester, ids);
  assert.deepEqual(result.items, []);
  assert.deepEqual(result.missing, ids.map(String));
  assert.equal(calls.length, 2);
  assert.equal((calls[0]?.variables as { ids: string }).ids, '1,2,3,4,5,6,7,8,9,10');
  assert.equal((calls[1]?.variables as { ids: string }).ids, '11,12');
});

test('U29: animeCharacters chunks 12 ids into 10 and 2', async () => {
  const { requester, calls } = stubRequester([{ animes: [] }, { animes: [] }]);
  const ids = Array.from({ length: 12 }, (_, index) => index + 1);
  const result = await animeCharacters(requester, ids);
  assert.deepEqual(result.items, []);
  assert.deepEqual(result.missing, ids.map(String));
  assert.equal(calls.length, 2);
  assert.equal((calls[0]?.variables as { ids: string }).ids, '1,2,3,4,5,6,7,8,9,10');
  assert.equal((calls[1]?.variables as { ids: string }).ids, '11,12');
});

test('U29: mangaDetails chunks by 10 as well', async () => {
  const { requester, calls } = stubRequester([{ mangas: [] }, { mangas: [] }]);
  await mangaDetails(requester, ['1', '2', '3', '4', '5', '6', '7', '8', '9', '10', '11']);
  assert.equal(calls.length, 2);
  assert.equal((calls[1]?.variables as { ids: string }).ids, '11');
});

test('U29: peopleByIds sends ids as a list', async () => {
  const person = { id: '1' };
  const { requester, calls } = stubRequester([{ people: [person] }]);
  const result = await peopleByIds(requester, ['1', '2']);
  assert.deepEqual(result.items, [person]);
  assert.equal(calls.length, 1);
  assert.deepEqual((calls[0]?.variables as { ids: string[] }).ids, ['1', '2']);
});

test('U29: animeByIds with 51 ids makes 2 requests', async () => {
  const { requester, calls } = stubRequester([{ animes: [] }, { animes: [] }]);
  const ids = Array.from({ length: 51 }, (_, index) => index + 1);
  await animeByIds(requester, ids);
  assert.equal(calls.length, 2);
  assert.equal((calls[0]?.variables as { ids: string }).ids.split(',').length, 50);
  assert.equal((calls[1]?.variables as { ids: string }).ids, '51');
});

test('U29: mangaByIds and charactersByIds pass ids through', async () => {
  const { requester: mangaRequester, calls: mangaCalls } = stubRequester([{ mangas: [] }]);
  await mangaByIds(mangaRequester, ['7']);
  assert.equal((mangaCalls[0]?.variables as { ids: string }).ids, '7');

  const { requester: characterRequester, calls: characterCalls } = stubRequester([
    { characters: [] },
  ]);
  await charactersByIds(characterRequester, ['7']);
  assert.equal((characterCalls[0]?.variables as { ids: string }).ids, '7');
});

test('U29: genres passes variables and options through', async () => {
  const { requester, calls } = stubRequester([{ genres: [] }]);
  await genres(requester, { entryType: 'Anime' });
  assert.deepEqual(calls[0]?.variables, { entryType: 'Anime' });
  assert.equal(calls[0]?.options, undefined);
});
