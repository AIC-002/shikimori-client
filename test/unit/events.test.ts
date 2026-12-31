import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { ShikimoriClient } from '../../src/client.ts';
import type { ShikimoriEvent } from '../../src/observability.ts';
import { settleByTicks, waitForEvent } from '../helpers/wait.ts';
import { startMockServer } from '../contract/mock-server.ts';

const fixturesDir = fileURLToPath(new URL('../fixtures/', import.meta.url));
const fixture = (name: string): string => readFileSync(`${fixturesDir}${name}`, 'utf8').trim();

const BASE = {
  userAgent: 'shikimori-client-test/0',
  rateLimit: { minIntervalMs: 0 },
  retries: 1,
  backoff: { initialMs: 1, jitter: 'none' as const },
};

test('U30: request_queued → request_start → request_end with fields', async () => {
  const server = await startMockServer([{ body: fixture('success-animes.json') }]);
  const events: ShikimoriEvent[] = [];
  const client = new ShikimoriClient({
    ...BASE,
    baseUrl: server.baseUrl,
    onEvent: (e) => events.push(e),
  });
  await client.request('{ animes { id } }');
  await client.close();
  await server.close();

  assert.equal(events.length, 3);
  const queued = events[0];
  const start = events[1];
  const end = events[2];
  assert.equal(queued?.type, 'request_queued');
  if (queued?.type !== 'request_queued') return;
  assert.equal(queued.priority, 'interactive');
  assert.equal(queued.operationName, undefined);
  assert.equal(start?.type, 'request_start');
  if (start?.type !== 'request_start') return;
  assert.equal(start.attempt, 1);
  assert.equal(start.auth, 'anonymous');
  assert.ok(start.waitedMs >= 0);
  assert.equal(end?.type, 'request_end');
  if (end?.type !== 'request_end') return;
  assert.equal(end.attempt, 1);
  assert.equal(end.status, 200);
  assert.equal(end.outcome, 'ok');
  assert.equal(end.code, undefined);
  assert.ok(end.durationMs >= 0);
  // callId связывает все события одного вызова
  assert.equal(queued.callId, start.callId);
  assert.equal(start.callId, end.callId);
});

test('U30: retry after 5xx emits request_retry with backoff strategy', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const server = await startMockServer([
    { status: 500, body: '<html>oops</html>', headers: { 'content-type': 'text/html' } },
    { body: fixture('success-animes.json') },
  ]);
  const events: ShikimoriEvent[] = [];
  const client = new ShikimoriClient({
    ...BASE,
    baseUrl: server.baseUrl,
    onEvent: (e) => events.push(e),
  });
  const pending = client.request('{ animes { id } }');
  await settleByTicks(t, pending);
  await client.close();
  await server.close();

  const types = events.map((event) => event.type);
  assert.deepEqual(types, [
    'request_queued',
    'request_start',
    'request_end',
    'request_retry',
    'request_start',
    'request_end',
  ]);
  const retry = events[3];
  assert.equal(retry?.type, 'request_retry');
  if (retry?.type !== 'request_retry') return;
  assert.equal(retry.attempt, 1);
  assert.equal(retry.delayMs, 1);
  assert.equal(retry.code, 'server_error');
  assert.equal(retry.strategy, 'backoff');
  const firstEnd = events[2];
  if (firstEnd?.type !== 'request_end') return;
  assert.equal(firstEnd.attempt, 1);
  assert.equal(firstEnd.outcome, 'retryable');
  assert.equal(firstEnd.code, 'server_error');
  const secondEnd = events[5];
  if (secondEnd?.type !== 'request_end') return;
  assert.equal(secondEnd.attempt, 2);
  assert.equal(secondEnd.outcome, 'ok');
});

test('U30: 429 with Retry-After emits rate_limited with pause fields', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const server = await startMockServer([
    { status: 429, body: '', headers: { 'retry-after': '1' } },
    { body: fixture('success-animes.json') },
  ]);
  const events: ShikimoriEvent[] = [];
  const client = new ShikimoriClient({
    ...BASE,
    baseUrl: server.baseUrl,
    onEvent: (e) => events.push(e),
    retries: 1,
  });
  const pending = client.request('{ animes { id } }');
  await waitForEvent(events, 'rate_limited');
  // пауза 1000 + запас 500; пауза стоит на мок-времени 0
  t.mock.timers.tick(1_500);
  await pending;
  await client.close();
  await server.close();

  const rateLimited = events.find((event) => event.type === 'rate_limited');
  assert.notEqual(rateLimited, undefined);
  if (rateLimited?.type !== 'rate_limited') return;
  assert.equal(rateLimited.source, 'retry_after');
  assert.equal(rateLimited.requestedMs, 1_500);
  assert.equal(rateLimited.pauseMs, 1_500);
  assert.equal(rateLimited.consecutive, 1);
  assert.equal(rateLimited.retryAfterMs, 1_000);
  const retry = events.find((event) => event.type === 'request_retry');
  if (retry?.type !== 'request_retry') return;
  assert.equal(retry.strategy, 'rate_limit_pause');
  assert.equal(retry.delayMs, 1_500);
});

test('U30: a throwing onEvent listener does not fail the request', async () => {
  const server = await startMockServer([{ body: fixture('success-animes.json') }]);
  const errors: string[] = [];
  const client = new ShikimoriClient({
    ...BASE,
    baseUrl: server.baseUrl,
    onEvent: () => {
      throw new Error('listener broken');
    },
    logger: {
      error(message: string): void {
        errors.push(message);
      },
    },
  });
  const result = await client.request('{ animes { id } }');
  await client.close();
  await server.close();
  assert.equal((result as { animes: unknown[] }).animes.length, 1);
  assert.equal(errors.length, 3);
  assert.ok(errors.every((message) => message === 'onEvent listener failed'));
});

test('U30: events carry no secrets — no token or body fields', async () => {
  const server = await startMockServer([{ body: fixture('success-animes.json') }]);
  const events: ShikimoriEvent[] = [];
  const client = new ShikimoriClient({
    ...BASE,
    baseUrl: server.baseUrl,
    auth: {
      getAccessToken: () => Promise.resolve('secret-token-value'),
      currentAccessToken: 'secret-token-value',
    },
    onEvent: (e) => events.push(e),
  });
  await client.request('{ animes { id } }');
  await client.close();
  await server.close();
  const serialized = JSON.stringify(events);
  assert.ok(!serialized.includes('secret-token-value'));
  const start = events.find((event) => event.type === 'request_start');
  if (start?.type !== 'request_start') return;
  assert.equal(start.auth, 'token');
});
