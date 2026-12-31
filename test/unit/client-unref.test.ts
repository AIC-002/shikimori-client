// §5.7: таймауты попыток и дедлайн всегда unref (учёт), сон backoff — ref,
// кроме unrefTimers: true. Глобальный setTimeout подменяется обёрткой, пишущей
// вызовы ref/unref по каждому созданному таймеру.

import test from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';

import { ShikimoriClient } from '../../src/client.ts';
import { ShikimoriClientClosedError } from '../../src/errors.ts';
import type { Timers } from '../../src/internal/timers.ts';
import { ShikimoriScheduler } from '../../src/scheduler/scheduler.ts';

interface RecordedTimer {
  readonly ms: number;
  readonly calls: string[];
}

function recordTimerRefs(t: TestContext): RecordedTimer[] {
  const recorded: RecordedTimer[] = [];
  const original = globalThis.setTimeout;
  const wrapped = ((callback: () => void, ms?: number) => {
    const handle = original(callback, ms);
    const entry: RecordedTimer = { ms: ms ?? 0, calls: [] };
    recorded.push(entry);
    const unref = handle.unref.bind(handle);
    const ref = handle.ref.bind(handle);
    handle.unref = (): NodeJS.Timeout => {
      entry.calls.push('unref');
      unref();
      return handle;
    };
    handle.ref = (): NodeJS.Timeout => {
      entry.calls.push('ref');
      ref();
      return handle;
    };
    return handle;
  }) as typeof globalThis.setTimeout;
  globalThis.setTimeout = wrapped;
  t.after(() => {
    globalThis.setTimeout = original;
  });
  return recorded;
}

async function waitFor(condition: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 10_000 && !condition(); attempt += 1) {
    await new Promise((resolve) => {
      setImmediate(resolve);
    });
  }
  assert.ok(condition(), 'condition not reached');
}

// API-9: reason прерывания пробрасывается как есть
function fetchHangingUntilAborted(): typeof globalThis.fetch {
  const impl: typeof globalThis.fetch = (_url, init) => {
    const signal = init?.signal;
    return new Promise<Response>((_resolve, reject) => {
      signal?.addEventListener(
        'abort',
        () => {
          // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors -- см. выше: API-9
          reject(signal.reason);
        },
        { once: true },
      );
    });
  };
  return impl;
}

function fetchFailingThenOk(): typeof globalThis.fetch {
  let call = 0;
  const impl: typeof globalThis.fetch = () => {
    call += 1;
    if (call === 1) {
      return Promise.resolve(
        new Response('<html/>', { status: 500, headers: { 'content-type': 'text/html' } }),
      );
    }
    return Promise.resolve(new Response('{"data":{"a":1}}', { status: 200 }));
  };
  return impl;
}

// Таймеры планировщика уходят на этот шов: в обёртке остаются только таймеры
// транспортного цикла (дедлайн, таймаут попытки, сон backoff).
function silentTimers(): Timers {
  const handle = { ref: () => {}, unref: () => {} } as NodeJS.Timeout;
  return {
    setTimeout: () => handle,
    clearTimeout: () => {},
    sleep: () => new Promise<void>(() => {}),
    now: () => Date.now(),
  };
}

test('attempt timeout and deadline timers are unref', async (t) => {
  const timers = recordTimerRefs(t);
  const client = new ShikimoriClient({
    userAgent: 'shikimori-client-test/0',
    rateLimit: { minIntervalMs: 0 },
    fetch: fetchHangingUntilAborted(),
  });
  const pending = client.request('{ a }', {}, { deadlineMs: 10_000, timeoutMs: 5_000 });
  // дедлайн ставится до планировщика, окна и таймаут попытки — после старта
  await waitFor(() => timers.length >= 4);
  const closing = client.close({ abortInFlight: true });
  await assert.rejects(pending, ShikimoriClientClosedError);
  await closing;

  const deadline = timers.find((entry) => entry.ms === 10_000);
  const attempt = timers.find((entry) => entry.ms === 5_000);
  assert.notEqual(deadline, undefined);
  assert.notEqual(attempt, undefined);
  assert.deepEqual(deadline?.calls, ['unref']);
  assert.deepEqual(attempt?.calls, ['unref']);
});

test('backoff sleep keeps ref by default', async (t) => {
  const timers = recordTimerRefs(t);
  const client = new ShikimoriClient({
    userAgent: 'shikimori-client-test/0',
    scheduler: new ShikimoriScheduler({ minIntervalMs: 0 }, silentTimers()),
    retries: 1,
    backoff: { initialMs: 1, multiplier: 1, jitter: 'none' },
    fetch: fetchFailingThenOk(),
  });
  const result = await client.request('{ a }');
  assert.notEqual(result, null);
  await client.close();

  const sleeps = timers.filter((entry) => entry.ms === 1);
  assert.equal(sleeps.length, 1);
  assert.deepEqual(sleeps[0]?.calls, ['ref']);
});

test('backoff sleep unrefs with unrefTimers: true', async (t) => {
  const timers = recordTimerRefs(t);
  const client = new ShikimoriClient({
    userAgent: 'shikimori-client-test/0',
    unrefTimers: true,
    scheduler: new ShikimoriScheduler({ minIntervalMs: 0, unrefTimers: true }, silentTimers()),
    retries: 1,
    backoff: { initialMs: 1, multiplier: 1, jitter: 'none' },
    fetch: fetchFailingThenOk(),
  });
  const result = await client.request('{ a }');
  assert.notEqual(result, null);
  await client.close();

  const sleeps = timers.filter((entry) => entry.ms === 1);
  assert.equal(sleeps.length, 1);
  assert.deepEqual(sleeps[0]?.calls, ['unref']);
});
