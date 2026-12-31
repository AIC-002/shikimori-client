import test from 'node:test';
import assert from 'node:assert/strict';

import { ShikimoriClient } from '../../src/client.ts';
import { ShikimoriClientClosedError } from '../../src/errors.ts';
import type { ShikimoriEvent } from '../../src/observability.ts';
import { ShikimoriScheduler } from '../../src/scheduler/scheduler.ts';
import { waitFor, waitForEvent } from '../helpers/wait.ts';

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason?: unknown) => void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

// fetch, завершающийся только по сигналу или gate — как undici по abort semantics
function gatedFetch(gate: Deferred<Response>): {
  fetch: typeof globalThis.fetch;
  started: Promise<void>;
} {
  const started = deferred<void>();
  const fetch = ((_url: unknown, init?: RequestInit) => {
    started.resolve();
    const signal: AbortSignal | null | undefined = init?.signal;
    return new Promise<Response>((resolve, reject) => {
      void gate.promise.then(resolve, reject);
      if (signal !== null && signal !== undefined) {
        signal.addEventListener('abort', () => {
          // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors -- имитация abort semantics fetch
          reject(signal.reason);
        });
      }
    });
  }) as typeof globalThis.fetch;
  return { fetch, started: started.promise };
}

function hangingFetch(): typeof globalThis.fetch {
  const gate = deferred<Response>();
  return gatedFetch(gate).fetch;
}

const BASE = {
  userAgent: 'shikimori-client-test/0',
  rateLimit: { minIntervalMs: 0 },
  retries: 0,
} as const;

test('U33: close() closes the scheduler the client created', async () => {
  const client = new ShikimoriClient(BASE);
  await client.close();
  await assert.rejects(client.scheduler.acquire(), ShikimoriClientClosedError);
});

test('U33: close() does not touch an injected scheduler (API-10)', async () => {
  const scheduler = new ShikimoriScheduler({ minIntervalMs: 0 });
  const client = new ShikimoriClient({ ...BASE, scheduler });
  await client.close();
  await scheduler.acquire();
  scheduler.close();
});

test('U33: new calls after close are rejected', async () => {
  const client = new ShikimoriClient(BASE);
  await client.close();
  await assert.rejects(client.request('{ a }'), ShikimoriClientClosedError);
});

test('U33: queued request is rejected, in-flight finishes, close() waits for it', async () => {
  const gate = deferred<Response>();
  const { fetch, started } = gatedFetch(gate);
  const client = new ShikimoriClient({
    ...BASE,
    fetch,
    rateLimit: { minIntervalMs: 60_000 },
  });
  const first = client.request('{ a }');
  await started;
  assert.equal(client.scheduler.size, 0);
  const second = client.request('{ b }');
  await waitFor(() => client.scheduler.size === 1, 'second request was not queued');
  assert.equal(client.scheduler.size, 1);

  const closed = client.close();
  await assert.rejects(second, ShikimoriClientClosedError);
  gate.resolve(new Response('{"data":{"a":1}}', { status: 200 }));
  assert.deepEqual(await first, { a: 1 });
  await closed;
});

test('U33: abortInFlight rejects the in-flight request with the same reason', async () => {
  const client = new ShikimoriClient({ ...BASE, fetch: hangingFetch() });
  const inflight = client.request('{ a }');
  const closed = client.close({ abortInFlight: true });
  await assert.rejects(inflight, ShikimoriClientClosedError);
  await closed;
});

test('U33: a request in backoff is rejected by close()', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const events: ShikimoriEvent[] = [];
  const client = new ShikimoriClient({
    ...BASE,
    fetch: () => Promise.resolve(new Response('Server Error', { status: 500 })),
    retries: 3,
    backoff: { initialMs: 60_000 },
    onEvent: (event) => events.push(event),
  });
  const pending = client.request('{ a }');
  // в backoff — по факту события request_retry, не по времени
  await waitForEvent(events, 'request_retry');
  const checker = assert.rejects(pending, ShikimoriClientClosedError);
  await client.close();
  await checker;
});

test('U33: Symbol.asyncDispose closes the client', async () => {
  const client = new ShikimoriClient(BASE);
  await client[Symbol.asyncDispose]();
  await assert.rejects(client.request('{ a }'), ShikimoriClientClosedError);
});
