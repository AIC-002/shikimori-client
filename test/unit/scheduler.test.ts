import test from 'node:test';
import assert from 'node:assert/strict';
import { getEventListeners } from 'node:events';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { ShikimoriArgumentError, ShikimoriClientClosedError } from '../../src/errors.ts';
import type { Timers } from '../../src/internal/timers.ts';
import { type SchedulerOptions, ShikimoriScheduler } from '../../src/scheduler/scheduler.ts';

function makeScheduler(options?: SchedulerOptions, timers?: Timers): ShikimoriScheduler {
  return new ShikimoriScheduler(options, timers);
}

function watch(promise: Promise<void>, name: string, order: string[]): void {
  void promise.then(
    () => {
      order.push(name);
    },
    () => {},
  );
}

async function flush(): Promise<void> {
  for (let depth = 0; depth < 5; depth += 1) {
    await Promise.resolve();
  }
}

const isClientClosed = (error: unknown): boolean => error instanceof ShikimoriClientClosedError;

test('U1: starts are spaced by minIntervalMs', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const scheduler = makeScheduler({ minIntervalMs: 1_000 });
  const order: string[] = [];
  watch(scheduler.acquire(), 'first', order);
  watch(scheduler.acquire(), 'second', order);
  watch(scheduler.acquire(), 'third', order);
  await flush();
  assert.deepEqual(order, ['first']);
  t.mock.timers.tick(1_000);
  await flush();
  assert.deepEqual(order, ['first', 'second']);
  t.mock.timers.tick(1_000);
  await flush();
  assert.deepEqual(order, ['first', 'second', 'third']);
});

test('U2: at most budgetSecond starts in a sliding second when minIntervalMs is 0', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  // бюджет секунды по умолчанию: floor(5 × (1 − 0.2)) = 4
  const scheduler = makeScheduler({ minIntervalMs: 0 });
  const order: string[] = [];
  for (let index = 0; index < 5; index += 1) {
    watch(scheduler.acquire(), String(index), order);
  }
  await flush();
  assert.deepEqual(order, ['0', '1', '2', '3']);
  assert.equal(scheduler.size, 1);
  t.mock.timers.tick(1_000);
  await flush();
  assert.deepEqual(order, ['0', '1', '2', '3', '4']);
  assert.equal(scheduler.size, 0);
});

test('U3: minute window caps starts regardless of the second budget', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const scheduler = makeScheduler({
    requestsPerMinute: 10,
    headroom: 0,
    requestsPerSecond: 100,
    minIntervalMs: 0,
  });
  const order: string[] = [];
  for (let index = 0; index < 11; index += 1) {
    watch(scheduler.acquire(), String(index), order);
  }
  await flush();
  assert.equal(order.length, 10);
  assert.equal(scheduler.size, 1);
  t.mock.timers.tick(60_000);
  await flush();
  assert.equal(order.length, 11);
  assert.equal(scheduler.size, 0);
});

test('U4: strict priority user > interactive > background, FIFO within a level', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const scheduler = makeScheduler({
    requestsPerSecond: 100,
    requestsPerMinute: 1_000,
    headroom: 0,
    minIntervalMs: 0,
  });
  const order: string[] = [];
  // Пауза копит очередь: иначе pump() стартит каждого сразу в момент acquire().
  scheduler.noteRateLimited(1_000);
  watch(scheduler.acquire('background'), 'background-1', order);
  watch(scheduler.acquire('interactive'), 'interactive', order);
  watch(scheduler.acquire('user'), 'user', order);
  watch(scheduler.acquire('background'), 'background-2', order);
  await flush();
  assert.deepEqual(order, []);
  assert.equal(scheduler.size, 4);
  t.mock.timers.tick(1_500); // 1_000 + grace 500
  await flush();
  assert.deepEqual(order, ['user', 'interactive', 'background-1', 'background-2']);
});

test('U5: pause blocks all starts; a second 429 does not shorten the active pause', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const scheduler = makeScheduler();
  assert.deepEqual(scheduler.noteRateLimited(5_000), {
    pauseMs: 5_500,
    requestedMs: 5_500,
    source: 'retry_after',
    consecutive: 1,
  });
  const order: string[] = [];
  watch(scheduler.acquire(), 'waiting', order);
  t.mock.timers.tick(4_000);
  assert.deepEqual(scheduler.noteRateLimited(10_000), {
    pauseMs: 10_500,
    requestedMs: 10_500,
    source: 'retry_after',
    consecutive: 2,
  });
  t.mock.timers.tick(6_000); // t = 10_000: первая пауза (до 5_500) истекла, вторая держит
  await flush();
  assert.deepEqual(order, []);
  t.mock.timers.tick(4_000); // t = 14_000: всё ещё на паузе
  await flush();
  assert.deepEqual(order, []);
  t.mock.timers.tick(500); // t = 14_500: конец второй паузы
  await flush();
  assert.deepEqual(order, ['waiting']);
});

test('U5: a shorter second pause cannot end earlier than the remaining first one', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const scheduler = makeScheduler();
  scheduler.noteRateLimited(10_000); // пауза до t = 10_500
  const order: string[] = [];
  watch(scheduler.acquire(), 'waiting', order);
  t.mock.timers.tick(4_000);
  scheduler.noteRateLimited(2_000); // до t = 6_500 — не укорачивает паузу до 10_500
  t.mock.timers.tick(2_500); // t = 6_500
  await flush();
  assert.deepEqual(order, []);
  t.mock.timers.tick(4_000); // t = 10_500
  await flush();
  assert.deepEqual(order, ['waiting']);
});

test('U6: abort in queue removes the waiter — zero starts, reason propagated', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const scheduler = makeScheduler();
  const order: string[] = [];
  watch(scheduler.acquire(), 'started', order); // занимает spacing-слот
  const controller = new AbortController();
  const reason = new Error('caller aborted');
  const queued = scheduler.acquire('background', controller.signal);
  assert.equal(scheduler.size, 1);
  controller.abort(reason);
  await assert.rejects(queued, (error: unknown) => error === reason);
  assert.equal(scheduler.size, 0);
  t.mock.timers.tick(10_000);
  await flush();
  assert.deepEqual(order, ['started']);
});

test('U7: close() rejects waiters, clears timers, rejects new acquire()', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const scheduler = makeScheduler();
  const order: string[] = [];
  watch(scheduler.acquire(), 'started', order); // стартует сразу и занимает spacing-слот
  const waiting1 = scheduler.acquire();
  const waiting2 = scheduler.acquire('background');
  scheduler.close();
  scheduler.close(); // повторный close — no-op
  await assert.rejects(waiting1, isClientClosed);
  await assert.rejects(waiting2, isClientClosed);
  await assert.rejects(scheduler.acquire(), isClientClosed);
  t.mock.timers.tick(120_000);
  await flush();
  assert.deepEqual(order, ['started']);
  assert.equal(scheduler.size, 0);
});

test('acquire rejects with signal.reason when the signal is already aborted', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const scheduler = makeScheduler();
  const controller = new AbortController();
  const reason = new Error('too late');
  controller.abort(reason);
  await assert.rejects(
    scheduler.acquire('interactive', controller.signal),
    (error: unknown) => error === reason,
  );
  assert.equal(scheduler.size, 0);
});

test('N6: pre-aborted signal wins over the closed scheduler (API-9)', async () => {
  const scheduler = makeScheduler();
  scheduler.close();
  const controller = new AbortController();
  const reason = new Error('caller aborted first');
  controller.abort(reason);
  await assert.rejects(
    scheduler.acquire('interactive', controller.signal),
    (error: unknown) => error === reason,
  );
});

test('abort listener is detached when the waiter starts and when close() rejects it', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const scheduler = makeScheduler({ minIntervalMs: 500 });
  const order: string[] = [];
  watch(scheduler.acquire(), 'first', order);
  const live = new AbortController();
  watch(scheduler.acquire('background', live.signal), 'second', order);
  assert.equal(getEventListeners(live.signal, 'abort').length, 1);
  t.mock.timers.tick(500);
  await flush();
  assert.deepEqual(order, ['first', 'second']);
  assert.equal(getEventListeners(live.signal, 'abort').length, 0);
  live.abort(new Error('too late'));
  assert.equal(getEventListeners(live.signal, 'abort').length, 0);

  const queued = new AbortController();
  const pending = scheduler.acquire('user', queued.signal);
  assert.equal(getEventListeners(queued.signal, 'abort').length, 1);
  scheduler.close();
  await assert.rejects(pending, isClientClosed);
  assert.equal(getEventListeners(queued.signal, 'abort').length, 0);
});

test('constructor validates options with ShikimoriArgumentError', () => {
  const invalid: SchedulerOptions[] = [
    { requestsPerSecond: 0 },
    { requestsPerSecond: 0.5 },
    { requestsPerSecond: Number.NaN },
    { requestsPerSecond: Number.POSITIVE_INFINITY },
    { requestsPerMinute: 0 },
    { headroom: -0.1 },
    { headroom: 1 },
    { headroom: Number.NaN },
    { minIntervalMs: -1 },
    { pauseMs: 0 },
    { pauseEscalation: 0.5 },
    { maxPauseMs: 0 },
  ];
  for (const options of invalid) {
    assert.throws(() => makeScheduler(options), ShikimoriArgumentError, JSON.stringify(options));
  }
  // Граничные значения валидны: бюджеты не меньше единицы.
  const minimal = makeScheduler({
    requestsPerSecond: 1,
    requestsPerMinute: 1,
    headroom: 0,
    minIntervalMs: 0,
    pauseMs: 1,
    pauseEscalation: 1,
    maxPauseMs: 1,
  });
  minimal.close();
});

test('sliding windows expire 1000ms after each start, not on second boundaries', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const scheduler = makeScheduler({ minIntervalMs: 0 }); // бюджеты 4 и 72
  const order: string[] = [];
  t.mock.timers.tick(400);
  for (let index = 0; index < 4; index += 1) {
    watch(scheduler.acquire(), `t400-${index}`, order); // старты в t = 400, истечение в t = 1_400
  }
  await flush();
  assert.equal(order.length, 4);
  watch(scheduler.acquire(), 'late-1', order);
  watch(scheduler.acquire(), 'late-2', order);
  t.mock.timers.tick(600); // t = 1_000: граница «секунды» — окно ещё заполнено
  await flush();
  assert.equal(order.length, 4);
  t.mock.timers.tick(399); // t = 1_399
  await flush();
  assert.equal(order.length, 4);
  t.mock.timers.tick(1); // t = 1_400 — ровно 1000 мс после стартов
  await flush();
  assert.deepEqual(order.slice(4), ['late-1', 'late-2']);
});

test('U11: consecutive 429 counter — escalation, ceiling, reset, retry_after', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const scheduler = makeScheduler();
  assert.deepEqual(scheduler.noteRateLimited(), {
    pauseMs: 10_000,
    requestedMs: 10_000,
    source: 'fallback',
    consecutive: 1,
  });
  assert.deepEqual(scheduler.noteRateLimited(), {
    pauseMs: 20_000,
    requestedMs: 20_000,
    source: 'fallback',
    consecutive: 2,
  });
  assert.deepEqual(scheduler.noteRateLimited(), {
    pauseMs: 40_000,
    requestedMs: 40_000,
    source: 'fallback',
    consecutive: 3,
  });
  const fourth = scheduler.noteRateLimited();
  assert.equal(fourth.requestedMs, 80_000);
  assert.equal(fourth.pauseMs, 60_000); // потолок maxPauseMs
  assert.equal(fourth.source, 'fallback');
  assert.equal(fourth.consecutive, 4);

  scheduler.noteResponseOk();
  assert.deepEqual(scheduler.noteRateLimited(), {
    pauseMs: 10_000,
    requestedMs: 10_000,
    source: 'fallback',
    consecutive: 1,
  });

  assert.deepEqual(scheduler.noteRateLimited(3_000), {
    pauseMs: 3_500, // запас 500 мс к Retry-After
    requestedMs: 3_500,
    source: 'retry_after',
    consecutive: 2,
  });

  // Невалидный Retry-After — fallback-эскалация.
  assert.equal(scheduler.noteRateLimited(0).source, 'fallback');
  assert.equal(scheduler.noteRateLimited(Number.NaN).source, 'fallback');
  assert.equal(scheduler.noteRateLimited(Number.POSITIVE_INFINITY).source, 'fallback');
});

test('U26: no clock reads under src/scheduler and src/transport/retry.ts', () => {
  const root = fileURLToPath(new URL('../..', import.meta.url));
  const pattern = /Date\.now\(|performance\.now\(|new Date\(/;
  const schedulerDir = join(root, 'src', 'scheduler');
  const schedulerFiles = readdirSync(schedulerDir).filter((file) => file.endsWith('.ts'));
  assert.ok(schedulerFiles.length > 0, 'src/scheduler must contain sources');
  for (const file of schedulerFiles) {
    assert.ok(
      !pattern.test(readFileSync(join(schedulerDir, file), 'utf8')),
      `clock read in src/scheduler/${file}`,
    );
  }
  const retrySource = readFileSync(join(root, 'src', 'transport', 'retry.ts'), 'utf8');
  assert.ok(!pattern.test(retrySource), 'clock read in src/transport/retry.ts');
  assert.ok(
    /function parseRetryAfter\([^)]*now: number/.test(retrySource),
    'parseRetryAfter must receive now as a parameter',
  );
});

/** Проверяемый фейк шва Timers: пишет журнал ref/unref/clear по каждому таймеру. */
interface FakeTimeout {
  readonly ms: number;
  readonly calls: string[];
  fire(): void;
  ref(): void;
  unref(): void;
}

class FakeTimers implements Timers {
  readonly handles: FakeTimeout[] = [];

  setTimeout(callback: () => void, ms: number): NodeJS.Timeout {
    const handle: FakeTimeout = {
      ms,
      calls: [],
      fire: () => {
        callback();
      },
      ref: () => {
        handle.calls.push('ref');
      },
      unref: () => {
        handle.calls.push('unref');
      },
    };
    this.handles.push(handle);
    return handle as unknown as NodeJS.Timeout;
  }

  clearTimeout(handle: NodeJS.Timeout): void {
    const found = this.handles.find(
      (candidate) => candidate === (handle as unknown as FakeTimeout),
    );
    if (found !== undefined) {
      found.calls.push('clear');
    }
  }

  sleep(): Promise<void> {
    return new Promise(() => {});
  }

  now(): number {
    return 0;
  }
}

const byMs = (fake: FakeTimers, ms: number): FakeTimeout[] =>
  fake.handles.filter((handle) => handle.ms === ms);

const lastCall = (handle: FakeTimeout): string => handle.calls[handle.calls.length - 1] ?? 'none';

test('U8: expiry timers are always unref; spacing and pause follow the queue', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const fake = new FakeTimers();
  const scheduler = makeScheduler(
    { requestsPerSecond: 100, requestsPerMinute: 1_000, headroom: 0, minIntervalMs: 700 },
    fake,
  );

  const started = scheduler.acquire(); // старт: истечения 1_000/60_000, spacing 700
  await flush();
  assert.deepEqual(
    byMs(fake, 1_000).map((handle) => lastCall(handle)),
    ['unref'],
  );
  assert.deepEqual(
    byMs(fake, 60_000).map((handle) => lastCall(handle)),
    ['unref'],
  );
  assert.deepEqual(byMs(fake, 700)[0]?.calls, ['unref'], 'очередь пуста → spacing unref');

  const queued = scheduler.acquire(); // ждущий → spacing переводится в ref
  assert.deepEqual(byMs(fake, 700)[0]?.calls, ['unref', 'ref']);

  byMs(fake, 700)[0]?.fire(); // spacing сработал: queued стартует, очередь пуста
  await flush();
  await started;
  await queued;
  assert.deepEqual(byMs(fake, 700)[1]?.calls, ['unref'], 'новый spacing при пустой очереди unref');
  assert.deepEqual(
    byMs(fake, 1_000).map((handle) => lastCall(handle)),
    ['unref', 'unref'],
  );

  scheduler.noteRateLimited(5_000); // пауза 5_500 при пустой очереди → unref
  assert.deepEqual(byMs(fake, 5_500)[0]?.calls, ['unref']);

  const waiting = scheduler.acquire(); // ждущий → пауза и spacing в ref
  assert.deepEqual(byMs(fake, 5_500)[0]?.calls, ['unref', 'ref']);
  // второй unref — повторный проход refreshWakeRefs при noteRateLimited (идемпотентный)
  assert.deepEqual(byMs(fake, 700)[1]?.calls, ['unref', 'unref', 'ref']);

  scheduler.close();
  await assert.rejects(waiting, isClientClosed);
  assert.deepEqual(byMs(fake, 700)[1]?.calls, ['unref', 'unref', 'ref', 'clear']);
  assert.deepEqual(byMs(fake, 5_500)[0]?.calls, ['unref', 'ref', 'clear']);
  assert.deepEqual(
    byMs(fake, 1_000).map((handle) => lastCall(handle)),
    ['clear', 'clear'],
  );
  assert.deepEqual(
    byMs(fake, 60_000).map((handle) => lastCall(handle)),
    ['clear', 'clear'],
  );
});

test('U8: unrefTimers: true keeps every timer unref even with waiters', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const fake = new FakeTimers();
  const scheduler = makeScheduler({ minIntervalMs: 700, unrefTimers: true }, fake);

  const order: string[] = [];
  watch(scheduler.acquire(), 'started', order);
  const waiting = scheduler.acquire(); // ждущий есть, но unrefTimers: true
  scheduler.noteRateLimited(3_000); // пауза 3_500
  for (const handle of fake.handles) {
    assert.ok(
      handle.calls.every((call) => call === 'unref'),
      `ms=${handle.ms}: только unref, получено ${handle.calls.join(',')}`,
    );
  }

  const controller = new AbortController();
  const reason = new Error('aborted');
  const queued = scheduler.acquire('background', controller.signal);
  controller.abort(reason); // очередь пустеет — правило то же
  await assert.rejects(queued, (error: unknown) => error === reason);
  for (const handle of fake.handles) {
    assert.ok(handle.calls.every((call) => call === 'unref'));
  }
  scheduler.close();
  await assert.rejects(waiting, isClientClosed);
});
