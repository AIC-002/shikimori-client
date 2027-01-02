// collectIds не принимает Requester и не обращается к сети: источник — только
// итератор, внешний мир по контракту не вызывается.

import test from 'node:test';
import assert from 'node:assert/strict';

import { ShikimoriArgumentError } from '../../src/errors.ts';
import { collectIds, isFranchiseSlug, validateFranchiseSlug } from '../../src/snapshots/ids.ts';
import type { AnimeId, AnimeIdSource } from '../../src/snapshots/types.ts';

test('Snapshots: числа и строки цифр валидируются и приводятся к числу', async () => {
  assert.deepEqual(await collectIds([1, '2', 33]), [1, 2, 33]);
  assert.deepEqual(await collectIds(['9007199254740991']), [9007199254740991]);
  assert.deepEqual(await collectIds([9007199254740991]), [9007199254740991]);
});

test('Snapshots: дедупликация по числовому значению с сохранением порядка', async () => {
  assert.deepEqual(await collectIds(['007', 7, '7', 8, '08']), [7, 8]);
  assert.deepEqual(await collectIds([5, '3', 5, '3', 8]), [5, 3, 8]);
});

test('Snapshots: некорректные числа отклоняются', async () => {
  for (const id of [Number.NaN, 1.5, 0, -1, Number.POSITIVE_INFINITY, 9007199254740992]) {
    await assert.rejects(collectIds([id]), ShikimoriArgumentError, `id: ${String(id)}`);
  }
});

test('Snapshots: некорректные строки отклоняются', async () => {
  for (const id of ['', ' 1', '1e3', '1.5', '-1', '+1', ' seven ', '9007199254740992']) {
    await assert.rejects(collectIds([id]), ShikimoriArgumentError, `id: «${id}»`);
  }
});

test('Snapshots: пустой источник отклоняется', async () => {
  await assert.rejects(collectIds([]), ShikimoriArgumentError);
  function* empty(): Generator<number> {}
  await assert.rejects(collectIds(empty()), ShikimoriArgumentError);
});

test('Snapshots: асинхронный источник вычитывается целиком', async () => {
  async function* ids(): AsyncGenerator<AnimeId> {
    yield await Promise.resolve('1');
    yield 2;
    yield '2';
  }
  assert.deepEqual(await collectIds(ids()), [1, 2]);
});

test('Snapshots: ошибка источника пробрасывается как есть', async () => {
  const failure = new Error('source failure');

  function* brokenSync(): Generator<number> {
    yield 1;
    throw failure;
  }
  await assert.rejects(
    collectIds(brokenSync()),
    (error: unknown) => error === failure,
    'sync source error is not wrapped',
  );

  async function* brokenAsync(): AsyncGenerator<number> {
    yield await Promise.resolve(2);
    throw failure;
  }
  await assert.rejects(
    collectIds(brokenAsync()),
    (error: unknown) => error === failure,
    'async source error is not wrapped',
  );
});

test('Snapshots: не итерируемый источник отклоняется', async () => {
  await assert.rejects(collectIds({} as unknown as AnimeIdSource), ShikimoriArgumentError);
  await assert.rejects(collectIds(null as unknown as AnimeIdSource), ShikimoriArgumentError);
  await assert.rejects(collectIds(42 as unknown as AnimeIdSource), ShikimoriArgumentError);
});

test('Snapshots: источник вычитывается до конца без побочных эффектов', async () => {
  const finished: boolean[] = [];
  function* source(): Generator<number> {
    try {
      yield 1;
      yield 2;
    } finally {
      finished.push(true);
    }
  }
  assert.deepEqual(await collectIds(source()), [1, 2]);
  assert.deepEqual(finished, [true]);
});

test('Snapshots: отмена во время вычитки — генератор закрыт, отклонение reason', async () => {
  const reason = new Error('aborted during collection');
  const controller = new AbortController();
  const closed: string[] = [];

  function* syncSource(): Generator<AnimeId> {
    try {
      yield 1;
      controller.abort(reason);
      yield 2;
    } finally {
      closed.push('sync');
    }
  }
  await assert.rejects(
    collectIds(syncSource(), controller.signal),
    (error: unknown) => error === reason,
    'sync source rejects with signal reason',
  );
  assert.deepEqual(closed, ['sync']);

  controller.abort(reason); // already aborted — не влияет на исход ниже
  async function* asyncSource(): AsyncGenerator<AnimeId> {
    try {
      yield await Promise.resolve(1);
      yield await Promise.resolve(2);
    } finally {
      closed.push('async');
    }
  }
  await assert.rejects(
    collectIds(asyncSource(), controller.signal),
    (error: unknown) => error === reason,
    'already aborted signal rejects before the first element',
  );
  assert.deepEqual(closed, ['sync', 'async']);
});

test('Snapshots: отмена между элементами асинхронного источника — источник закрыт', async () => {
  const reason = new Error('aborted between elements');
  const controller = new AbortController();
  const closed: boolean[] = [];
  async function* source(): AsyncGenerator<AnimeId> {
    try {
      yield await Promise.resolve(1);
      controller.abort(reason);
      yield await Promise.resolve(2);
    } finally {
      closed.push(true);
    }
  }
  await assert.rejects(
    collectIds(source(), controller.signal),
    (error: unknown) => error === reason,
  );
  assert.deepEqual(closed, [true]);
});

test('Snapshots: слаг франшизы — таблица допустимых значений', () => {
  const valid: readonly string[] = [
    'frieren',
    'science_adventure',
    'a1_b2',
    'a'.repeat(64),
    '0',
    '_',
  ];
  for (const slug of valid) {
    assert.equal(isFranchiseSlug(slug), true, `slug: ${slug}`);
    assert.equal(validateFranchiseSlug(slug), slug, `slug: ${slug}`);
  }
});

test('Snapshots: слаг франшизы — таблица недопустимых значений', () => {
  const invalid: readonly unknown[] = [
    '',
    'a'.repeat(65),
    'Frieren',
    'fri-en',
    'fri.en',
    '../x',
    'a/b',
    'a\\b',
    'a\0b',
    'a b',
    'Привет',
    'frieren ',
    42,
    null,
    undefined,
    true,
    {},
    [],
  ];
  for (const slug of invalid) {
    assert.equal(isFranchiseSlug(slug), false, `slug: ${String(slug)}`);
    assert.throws(
      () => validateFranchiseSlug(slug),
      (error: unknown) => {
        assert.ok(error instanceof ShikimoriArgumentError);
        assert.equal(
          error.message,
          'Franchise slug must be 1-64 characters: lowercase latin letters, digits or underscore',
        );
        return true;
      },
      `slug: ${String(slug)}`,
    );
  }
});
