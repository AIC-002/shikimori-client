import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parse, print } from 'graphql';

import { ShikimoriClient } from '../../src/client.ts';
import { StaticAuthProvider } from '../../src/auth/provider.ts';
import type { AuthProvider } from '../../src/auth/provider.ts';
import {
  ShikimoriAuthError,
  ShikimoriClientClosedError,
  ShikimoriGraphQLError,
  ShikimoriHttpError,
  ShikimoriInvalidResponseError,
  ShikimoriNetworkError,
  ShikimoriRateLimitError,
  ShikimoriServerError,
  ShikimoriTimeoutError,
} from '../../src/errors.ts';
import type { ShikimoriEvent } from '../../src/observability.ts';
import { settleByTicks, waitFor, waitForEvent } from '../helpers/wait.ts';
import { startMockServer } from './mock-server.ts';

const fixturesDir = fileURLToPath(new URL('../fixtures/', import.meta.url));

function fixture(name: string): string {
  return readFileSync(`${fixturesDir}${name}`, 'utf8').trim();
}

const BASE = {
  userAgent: 'shikimori-client-test/0',
  rateLimit: { minIntervalMs: 0 },
  retries: 0,
} as const;

const FAST_BACKOFF = { initialMs: 1, multiplier: 1, jitter: 'none' } as const;

test('N3: GraphQL path reads response bodies over 64 KiB (no maxBodyBytes)', async () => {
  const oversized = JSON.stringify({
    data: { animes: [{ id: '1', description: 'x'.repeat(70_000) }] },
  });
  const server = await startMockServer([{ body: oversized }]);
  const client = new ShikimoriClient({ ...BASE, baseUrl: server.baseUrl });
  try {
    const result = (await client.request('{ animes { id description } }')) as {
      animes: { id: string; description: string }[];
    };
    assert.equal(result.animes[0]?.id, '1');
    assert.equal(result.animes[0]?.description.length, 70_000);
    assert.equal(server.requests.length, 1);
  } finally {
    await client.close();
    await server.close();
  }
});

test('C1: request form — method, path, headers, body, operationName', async () => {
  const server = await startMockServer([{ body: fixture('success-animes.json') }]);
  const client = new ShikimoriClient({
    ...BASE,
    baseUrl: server.baseUrl,
    auth: new StaticAuthProvider('token-1'),
  });
  try {
    const result = await client.request(
      'query Named($ids: String!) { animes(ids: $ids) { id } }',
      { ids: '5114' },
      { operationName: 'Named', headers: { 'x-custom': 'custom-value' } },
    );
    assert.equal((result as { animes: unknown[] }).animes.length, 1);

    assert.equal(server.requests.length, 1);
    const recorded = server.requests[0];
    if (recorded === undefined) {
      assert.fail('no recorded request');
    }
    assert.equal(recorded.method, 'POST');
    assert.equal(recorded.url, '/api/v3/titles/graphql');
    assert.equal(recorded.headers['user-agent'], 'shikimori-client-test/0');
    assert.equal(recorded.headers.accept, 'application/json');
    assert.equal(recorded.headers['content-type'], 'application/json');
    assert.equal(recorded.headers.authorization, 'Bearer token-1');
    assert.equal(recorded.headers['x-custom'], 'custom-value');
    const body = JSON.parse(recorded.body) as {
      query: string;
      variables: { ids: string };
      operationName: string;
    };
    assert.equal(body.query, 'query Named($ids: String!) { animes(ids: $ids) { id } }');
    assert.deepEqual(body.variables, { ids: '5114' });
    assert.equal(body.operationName, 'Named');
  } finally {
    await client.close();
    await server.close();
  }
});

async function captureError<T extends Error>(
  run: () => Promise<unknown>,
  type: new (...args: never[]) => T,
): Promise<T> {
  try {
    await run();
  } catch (error) {
    if (error instanceof type) {
      return error;
    }
    throw error;
  }
  throw new Error('expected rejection');
}

test('C2: gzip response with ab_test cookie — success and backendHint', async () => {
  const server = await startMockServer([
    {
      body: fixture('success-animes.json'),
      gzip: true,
      headers: { 'set-cookie': 'ab_test=django; Path=/; Max-Age=31536000; SameSite=Lax' },
    },
    {
      body: fixture('validation-a.json'),
      headers: { 'set-cookie': 'ab_test=native; Path=/' },
    },
  ]);
  const events: ShikimoriEvent[] = [];
  const client = new ShikimoriClient({
    ...BASE,
    baseUrl: server.baseUrl,
    onEvent: (event) => events.push(event),
  });
  try {
    const raw = await client.requestRaw('{ animes { id } }', {});
    assert.notEqual(raw.data, null);
    assert.equal(raw.errors, null);
    assert.equal(raw.status, 200);
    assert.ok(raw.headers.getSetCookie().some((cookie) => cookie.startsWith('ab_test=django')));

    const error = await captureError(
      () => client.request('{ nonexistent }'),
      ShikimoriGraphQLError,
    );
    assert.equal(error.backendHint, 'native');
    const end = events.findLast((event) => event.type === 'request_end');
    if (end === undefined || end.type !== 'request_end') {
      assert.fail('request_end missing');
    }
    assert.equal(end.backendHint, 'native');
  } finally {
    await client.close();
    await server.close();
  }
});

test('C3: validation bodies of both implementations — request phase, single request', async () => {
  for (const name of ['validation-a.json', 'validation-b.json']) {
    const server = await startMockServer([{ body: fixture(name) }]);
    const client = new ShikimoriClient({ ...BASE, baseUrl: server.baseUrl, retries: 3 });
    try {
      const error = await captureError(
        () => client.request('{ nonexistent }'),
        ShikimoriGraphQLError,
      );
      assert.equal(error.phase, 'request');
      assert.equal(error.hint, null);
      assert.equal(server.requests.length, 1);
    } finally {
      await client.close();
      await server.close();
    }
  }
});

test('C4: resolver error with data:null — execution phase', async () => {
  const server = await startMockServer([{ body: fixture('resolver-invalid-ids.json') }]);
  const client = new ShikimoriClient({ ...BASE, baseUrl: server.baseUrl });
  try {
    const error = await captureError(
      () => client.request('{ animes(ids: "abc") { id } }'),
      ShikimoriGraphQLError,
    );
    assert.equal(error.phase, 'execution');
    assert.equal(error.data, null);
    assert.equal(error.errors[0]?.message, 'Invalid IDs');
  } finally {
    await client.close();
    await server.close();
  }
});

test('C5: coercion errors for literal and variable', async () => {
  for (const name of ['coercion-argument.json', 'coercion-variable.json']) {
    const server = await startMockServer([{ body: fixture(name) }]);
    const client = new ShikimoriClient({ ...BASE, baseUrl: server.baseUrl });
    try {
      const error = await captureError(
        () => client.request('{ a(limit: 0) { id } }'),
        ShikimoriGraphQLError,
      );
      assert.equal(error.phase, 'request');
      assert.equal(server.requests.length, 1);
    } finally {
      await client.close();
      await server.close();
    }
  }
});

test('C6: Invalid GraphQL payload body', async () => {
  const server = await startMockServer([{ body: fixture('invalid-payload.json') }]);
  const client = new ShikimoriClient({ ...BASE, baseUrl: server.baseUrl });
  try {
    const error = await captureError(() => client.request('{ a }'), ShikimoriGraphQLError);
    assert.equal(error.phase, 'request');
    assert.equal(error.errors[0]?.message, 'Invalid GraphQL payload');
  } finally {
    await client.close();
    await server.close();
  }
});

test('C7: depth and budget errors carry hints and are not retried', async () => {
  for (const [name, hint] of [
    ['depth-exceeded.json', 'depth_exceeded'],
    ['budget-exceeded.json', 'result_budget_exceeded'],
  ] as const) {
    const server = await startMockServer([{ body: fixture(name) }]);
    const client = new ShikimoriClient({ ...BASE, baseUrl: server.baseUrl, retries: 3 });
    try {
      const error = await captureError(
        () => client.request('{ a { b { c { d { e { f } } } } } }'),
        ShikimoriGraphQLError,
      );
      assert.equal(error.hint, hint);
      assert.equal(error.retryable, false);
      assert.equal(server.requests.length, 1);
    } finally {
      await client.close();
      await server.close();
    }
  }
});

test('C8: three parallel 401s share one refresh; provider set after construction', async () => {
  const server = await startMockServer([
    {
      match: (r) => r.headers.authorization === 'Bearer v1',
      status: 401,
      body: fixture('unauthorized.json'),
    },
    {
      match: (r) => r.headers.authorization === 'Bearer v1',
      status: 401,
      body: fixture('unauthorized.json'),
    },
    {
      match: (r) => r.headers.authorization === 'Bearer v1',
      status: 401,
      body: fixture('unauthorized.json'),
    },
    { body: fixture('success-animes.json') },
    { body: fixture('success-animes.json') },
    { body: fixture('success-animes.json') },
  ]);
  const events: ShikimoriEvent[] = [];
  // бюджет по умолчанию — 4 старта в скользящую секунду: шесть стартов ждали бы
  // окно по реальному времени, поэтому он расширен (предмет теста — refresh)
  const client = new ShikimoriClient({
    ...BASE,
    baseUrl: server.baseUrl,
    rateLimit: { minIntervalMs: 0, requestsPerSecond: 10, headroom: 0 },
    onEvent: (event) => events.push(event),
  });
  let refreshCount = 0;
  let current = 'v1';
  let inFlight: Promise<string> | null = null;
  let resolveRefresh: ((token: string) => void) | undefined;
  const provider: AuthProvider = {
    getAccessToken: () => Promise.resolve(current),
    get currentAccessToken() {
      return current;
    },
    refresh: () => {
      // single-flight, как ShikimoriAuth (AUTH-2)
      if (inFlight === null) {
        refreshCount += 1;
        inFlight = new Promise<string>((resolve) => {
          resolveRefresh = resolve;
        }).finally(() => {
          inFlight = null;
        });
      }
      return inFlight;
    },
  };
  client.auth = provider;
  try {
    const pending = Promise.all([
      client.request('{ a }'),
      client.request('{ b }'),
      client.request('{ c }'),
    ]);
    // refresh разрешается, только когда все три 401 уже обработаны
    await waitFor(
      () => events.filter((e) => e.type === 'request_end' && e.code === 'unauthorized').length >= 3,
      'three 401 responses were not processed',
    );
    current = 'v2';
    resolveRefresh?.('v2');
    const results = await pending;
    assert.equal(results.length, 3);
    assert.equal(refreshCount, 1);
    assert.equal(server.requests.length, 6);
    assert.equal(new Set(server.requests.map((r) => r.headers.authorization)).size, 2);
  } finally {
    await client.close();
    await server.close();
  }
});

test('C9: persistent 401 after refreshes ends with AuthError', async () => {
  const server = await startMockServer([
    { status: 401, body: fixture('unauthorized.json') },
    { status: 401, body: fixture('unauthorized.json') },
    { status: 401, body: fixture('unauthorized.json') },
  ]);
  let current = 'v1';
  const client = new ShikimoriClient({
    ...BASE,
    baseUrl: server.baseUrl,
    auth: {
      getAccessToken: () => Promise.resolve(current),
      get currentAccessToken() {
        return current;
      },
      refresh: () => {
        current = `v${Number(current.slice(1)) + 1}`;
        return Promise.resolve(current);
      },
    },
  });
  try {
    const error = await captureError(() => client.request('{ a }'), ShikimoriAuthError);
    assert.equal(error.reauthRequired, false);
    assert.equal(server.requests.length, 3);
  } finally {
    await client.close();
    await server.close();
  }
});

test('C10: 401 without provider is terminal', async () => {
  const server = await startMockServer([{ status: 401, body: fixture('unauthorized.json') }]);
  const client = new ShikimoriClient({ ...BASE, baseUrl: server.baseUrl, retries: 3 });
  try {
    const error = await captureError(() => client.request('{ a }'), ShikimoriAuthError);
    assert.equal(error.status, 401);
    assert.equal(server.requests.length, 1);
  } finally {
    await client.close();
    await server.close();
  }
});

test('API-6: reauthRequired reflects the provider status', async () => {
  const server = await startMockServer([{ status: 401, body: fixture('unauthorized.json') }]);
  // статус есть только у ShikimoriAuth (стадия 4); здесь — структурная имитация
  const provider = {
    getAccessToken: () => Promise.resolve('stale'),
    get currentAccessToken() {
      return 'stale';
    },
    status: 'reauth_required',
  };
  const client = new ShikimoriClient({ ...BASE, baseUrl: server.baseUrl, auth: provider });
  try {
    const error = await captureError(() => client.request('{ a }'), ShikimoriAuthError);
    assert.equal(error.reauthRequired, true);
  } finally {
    await client.close();
    await server.close();
  }
});

test('C11: auth required without token fails before any I/O', async () => {
  const server = await startMockServer([{ body: fixture('success-animes.json') }]);
  const client = new ShikimoriClient({
    ...BASE,
    baseUrl: server.baseUrl,
    auth: { getAccessToken: () => Promise.resolve(null), currentAccessToken: null },
  });
  try {
    const error = await captureError(
      () => client.request('{ currentUser { id } }', {}, { auth: 'required' }),
      ShikimoriAuthError,
    );
    assert.equal(error.reauthRequired, true);
    assert.equal(server.requests.length, 0);
  } finally {
    await client.close();
    await server.close();
  }
});

test('C12: 403 error code 1010 — forbidden, single request', async () => {
  const server = await startMockServer([
    { status: 403, body: 'error code: 1010', headers: { 'content-type': 'text/plain' } },
  ]);
  const client = new ShikimoriClient({ ...BASE, baseUrl: server.baseUrl, retries: 3 });
  try {
    const error = await captureError(() => client.request('{ a }'), ShikimoriHttpError);
    assert.equal(error.code, 'forbidden');
    assert.equal(server.requests.length, 1);
  } finally {
    await client.close();
    await server.close();
  }
});

test('C13: 405 with Allow and 404 not_found are http_error', async () => {
  const server = await startMockServer([
    { status: 405, body: '', headers: { allow: 'POST, OPTIONS' } },
    { status: 404, body: fixture('not-found.json') },
  ]);
  const client = new ShikimoriClient({ ...BASE, baseUrl: server.baseUrl });
  try {
    const method = await captureError(() => client.request('{ a }'), ShikimoriHttpError);
    assert.equal(method.code, 'http_error');
    assert.equal(method.status, 405);
    const notFound = await captureError(() => client.request('{ a }'), ShikimoriHttpError);
    assert.equal(notFound.code, 'http_error');
    assert.equal(notFound.status, 404);
  } finally {
    await client.close();
    await server.close();
  }
});

test('C14: 302 is not followed — unexpected_redirect', async () => {
  const server = await startMockServer([
    { status: 302, body: '', headers: { location: 'https://elsewhere.example/api' } },
  ]);
  const client = new ShikimoriClient({ ...BASE, baseUrl: server.baseUrl, retries: 3 });
  try {
    const error = await captureError(() => client.request('{ a }'), ShikimoriHttpError);
    assert.equal(error.code, 'unexpected_redirect');
    assert.equal(server.requests.length, 1);
  } finally {
    await client.close();
    await server.close();
  }
});

test('C15: 429 with Retry-After imposes a global pause visible to the second request', async (t) => {
  // Date тоже мокается: waitedMs становится детерминированным (мок-время, не сеть)
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const server = await startMockServer([
    { status: 429, body: '', headers: { 'retry-after': '1' } },
    { body: fixture('success-animes.json') },
    { body: fixture('success-animes.json') },
  ]);
  const events: ShikimoriEvent[] = [];
  const client = new ShikimoriClient({
    ...BASE,
    baseUrl: server.baseUrl,
    retries: 1,
    rateLimit: { minIntervalMs: 50 },
    onEvent: (event) => events.push(event),
  });
  try {
    const pending = Promise.all([client.request('{ a }'), client.request('{ b }')]);
    await waitForEvent(events, 'rate_limited');
    // spacing 50 и пауза 1000 + запас 500 стоят на мок-времени 0; spacing
    // повторного старта ставится в момент срабатывания паузы — второй тик
    t.mock.timers.tick(1_550);
    t.mock.timers.tick(100);
    const [first, second] = await pending;
    void first;
    void second;
    const starts = events.filter((event) => event.type === 'request_start');
    assert.equal(starts.length, 3);
    const secondStart = starts[1];
    if (secondStart === undefined || secondStart.type !== 'request_start') {
      assert.fail('missing second request_start');
    }
    // пауза 1000 + 500 запаса: второй запрос ждёт её целиком (SCH-3)
    assert.ok(secondStart.waitedMs >= 1_400, `waitedMs ${secondStart.waitedMs} must be >= 1400`);
  } finally {
    await client.close();
    await server.close();
  }
});

test('C16: 429 without header escalates fallback pause, then RateLimitError', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const server = await startMockServer([
    { status: 429, body: '' },
    { status: 429, body: '' },
  ]);
  const client = new ShikimoriClient({
    ...BASE,
    baseUrl: server.baseUrl,
    retries: 1,
    rateLimit: { minIntervalMs: 0, pauseMs: 50, pauseEscalation: 2, maxPauseMs: 1_000 },
  });
  try {
    const pending = client.request('{ a }');
    // повтор ждёт паузы планировщика: пауза 50 мс — по мок-часам
    await waitFor(() => client.scheduler.size === 1, 'retry was not queued on the pause');
    t.mock.timers.tick(50);
    const error = await captureError(() => pending, ShikimoriRateLimitError);
    assert.equal(error.code, 'rate_limited');
    // requestedMs второй подряд: 50 × 2 = 100 (RTY-4)
    assert.equal(error.retryAfterMs, 100);
    assert.equal(server.requests.length, 2);
  } finally {
    await client.close();
    await server.close();
  }
});

test('C17: 5xx HTML retried up to ServerError with attempts = 4', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const server = await startMockServer([
    { status: 500, body: '<html>500</html>', headers: { 'content-type': 'text/html' } },
    { status: 502, body: '<html>502</html>', headers: { 'content-type': 'text/html' } },
    { status: 503, body: '<html>503</html>', headers: { 'content-type': 'text/html' } },
    { status: 500, body: '<html>500</html>', headers: { 'content-type': 'text/html' } },
  ]);
  const client = new ShikimoriClient({
    ...BASE,
    baseUrl: server.baseUrl,
    retries: 3,
    backoff: FAST_BACKOFF,
  });
  try {
    const pending = client.request('{ a }');
    const error = await captureError(() => settleByTicks(t, pending), ShikimoriServerError);
    assert.equal(error.attempts, 4);
    assert.equal(server.requests.length, 4);
  } finally {
    await client.close();
    await server.close();
  }
});

test('C18: connection refused is retried and ends with NetworkError', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const temp = await startMockServer([]);
  const port = new URL(temp.baseUrl).port;
  await temp.close();
  const client = new ShikimoriClient({
    ...BASE,
    baseUrl: `http://127.0.0.1:${port}`,
    retries: 3,
    backoff: FAST_BACKOFF,
  });
  try {
    const pending = client.request('{ a }');
    const error = await captureError(() => settleByTicks(t, pending), ShikimoriNetworkError);
    assert.equal(error.code, 'network_error');
    assert.equal(error.attempts, 4);
  } finally {
    await client.close();
  }
});

test('C19: socket destroyed mid-body is retried', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const server = await startMockServer([
    { status: 200, chunks: [{ piece: '{"data":' }], destroySocket: true },
    { body: fixture('success-animes.json') },
  ]);
  const client = new ShikimoriClient({
    ...BASE,
    baseUrl: server.baseUrl,
    retries: 1,
    backoff: FAST_BACKOFF,
  });
  try {
    const pending = client.request('{ animes { id } }');
    const result = await settleByTicks(t, pending);
    assert.equal((result as { animes: unknown[] }).animes.length, 1);
    assert.equal(server.requests.length, 2);
  } finally {
    await client.close();
    await server.close();
  }
});

test('C20: slow headers hit the attempt timeout', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let release!: () => void;
  const hold = new Promise<void>((resolve) => {
    release = resolve;
  });
  const server = await startMockServer([{ status: 200, body: '{}', hold }]);
  const client = new ShikimoriClient({ ...BASE, baseUrl: server.baseUrl, timeoutMs: 30_000 });
  try {
    const pending = client.request('{ a }');
    await waitFor(() => server.requests.length === 1, 'request did not reach the double');
    t.mock.timers.tick(30_000);
    const error = await captureError(() => pending, ShikimoriTimeoutError);
    assert.equal(error.code, 'timeout');
    assert.equal(server.requests.length, 1);
  } finally {
    release();
    await client.close();
    await server.close();
  }
});

test('C21: timeout covers the body read', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let release!: () => void;
  const hold = new Promise<void>((resolve) => {
    release = resolve;
  });
  const server = await startMockServer([
    { status: 200, chunks: [{ piece: '{"data":' }, { hold, piece: '{"a":1}}' }] },
  ]);
  const client = new ShikimoriClient({ ...BASE, baseUrl: server.baseUrl, timeoutMs: 30_000 });
  try {
    const pending = client.request('{ a }');
    await waitFor(() => server.requests.length === 1, 'request did not reach the double');
    t.mock.timers.tick(30_000);
    const error = await captureError(() => pending, ShikimoriTimeoutError);
    assert.equal(error.code, 'timeout');
  } finally {
    release();
    await client.close();
    await server.close();
  }
});

test('C22: caller abort in flight rethrows the reason as-is, single request', async () => {
  let release!: () => void;
  const hold = new Promise<void>((resolve) => {
    release = resolve;
  });
  const server = await startMockServer([{ body: fixture('success-animes.json'), hold }]);
  const client = new ShikimoriClient({ ...BASE, baseUrl: server.baseUrl });
  const reason = new Error('caller cancelled');
  const controller = new AbortController();
  try {
    const pending = client.request('{ a }', {}, { signal: controller.signal });
    // прерывание — по факту полёта (записан дублем), не по таймеру
    await waitFor(() => server.requests.length === 1, 'request did not reach the double');
    controller.abort(reason);
    await assert.rejects(pending, (error: unknown) => error === reason);
    assert.equal(server.requests.length, 1);
  } finally {
    release();
    await client.close();
    await server.close();
  }
});

test('C23: caller abort in queue leads to zero starts for that call', async () => {
  let release!: () => void;
  const hold = new Promise<void>((resolve) => {
    release = resolve;
  });
  const server = await startMockServer([
    { body: fixture('success-animes.json'), hold },
    { body: fixture('success-animes.json') },
  ]);
  const client = new ShikimoriClient({
    ...BASE,
    baseUrl: server.baseUrl,
    rateLimit: { minIntervalMs: 10_000 },
  });
  const reason = new Error('queued cancel');
  const controller = new AbortController();
  try {
    const first = client.request('{ a }');
    const second = client.request('{ b }', {}, { signal: controller.signal });
    await waitFor(() => client.scheduler.size === 1, 'second request was not queued');
    controller.abort(reason);
    await assert.rejects(second, (error: unknown) => error === reason);
    release();
    await first;
    assert.equal(server.requests.length, 1);
  } finally {
    release();
    await client.close();
    await server.close();
  }
});

test('C24: mutation documents are not retried on 5xx or network errors', async () => {
  const server = await startMockServer([
    { status: 500, body: '<html/>', headers: { 'content-type': 'text/html' } },
    { status: 500, body: '<html/>', headers: { 'content-type': 'text/html' } },
  ]);
  const client = new ShikimoriClient({
    ...BASE,
    baseUrl: server.baseUrl,
    retries: 3,
    backoff: FAST_BACKOFF,
  });
  try {
    const serverError = await captureError(
      () => client.request('mutation M { m }'),
      ShikimoriServerError,
    );
    assert.equal(serverError.attempts, 1);
    assert.equal(server.requests.length, 1);
  } finally {
    await client.close();
    await server.close();
  }

  const temp = await startMockServer([]);
  const port = new URL(temp.baseUrl).port;
  await temp.close();
  const refused = new ShikimoriClient({
    ...BASE,
    baseUrl: `http://127.0.0.1:${port}`,
    retries: 3,
    backoff: FAST_BACKOFF,
  });
  try {
    const networkError = await captureError(
      () => refused.request('mutation M { m }'),
      ShikimoriNetworkError,
    );
    assert.equal(networkError.attempts, 1);
  } finally {
    await refused.close();
  }
});

test('C25: baseUrl can change mid-flight; trailing slash and path prefix normalize', async () => {
  let releaseSlow!: () => void;
  const slowHold = new Promise<void>((resolve) => {
    releaseSlow = resolve;
  });
  const slow = await startMockServer([{ body: fixture('success-animes.json'), hold: slowHold }]);
  const fast = await startMockServer([
    { body: fixture('success-animes.json') },
    { body: fixture('success-animes.json') },
    { body: fixture('success-animes.json') },
  ]);
  const client = new ShikimoriClient({ ...BASE, baseUrl: slow.baseUrl });
  try {
    const inFlight = client.request('{ a }');
    // смена baseUrl — по факту полёта к медленному дублю, не по времени
    await waitFor(() => slow.requests.length === 1, 'request did not reach the slow double');
    client.baseUrl = fast.baseUrl;
    releaseSlow();
    await inFlight;
    assert.equal(slow.requests.length, 1);
    assert.equal(fast.requests.length, 0);

    await client.request('{ b }');
    assert.equal(fast.requests[0]?.url, '/api/v3/titles/graphql');

    client.baseUrl = `${fast.baseUrl}/`;
    await client.request('{ c }');
    assert.equal(fast.requests[1]?.url, '/api/v3/titles/graphql');

    client.baseUrl = `${fast.baseUrl}/prefix`;
    await client.request('{ d }');
    assert.equal(fast.requests[2]?.url, '/prefix/api/v3/titles/graphql');
  } finally {
    releaseSlow();
    await client.close();
    await slow.close();
    await fast.close();
  }
});

test('C29: close() with queued and in-flight requests', async () => {
  let release!: () => void;
  const hold = new Promise<void>((resolve) => {
    release = resolve;
  });
  const server = await startMockServer([
    { body: fixture('success-animes.json'), hold },
    { body: fixture('success-animes.json') },
  ]);
  const client = new ShikimoriClient({
    ...BASE,
    baseUrl: server.baseUrl,
    rateLimit: { minIntervalMs: 10_000 },
  });
  try {
    const first = client.request('{ a }');
    const second = client.request('{ b }');
    await waitFor(() => client.scheduler.size === 1, 'second request was not queued');
    const closed = client.close();
    await assert.rejects(second, (error: unknown) => error instanceof ShikimoriClientClosedError);
    release();
    await first;
    await closed;
    await assert.rejects(client.request('{ c }'));
    await assert.rejects(client.scheduler.acquire());
    assert.equal(server.requests.length, 1);
  } finally {
    release();
    await server.close();
  }
});

test('C30: errorPolicy none/all on partial data', async () => {
  for (const name of ['partial-with-path.json', 'partial-without-path.json']) {
    const server = await startMockServer([{ body: fixture(name) }, { body: fixture(name) }]);
    const client = new ShikimoriClient({ ...BASE, baseUrl: server.baseUrl });
    try {
      const error = await captureError(() => client.request('{ a }'), ShikimoriGraphQLError);
      assert.equal(error.phase, 'execution');
      assert.notEqual(error.data, null);

      const data = await client.request('{ a }', {}, { errorPolicy: 'all' });
      assert.equal((data as { animes: unknown[] }).animes.length, 1);
    } finally {
      await client.close();
      await server.close();
    }
  }
});

test('C31: DocumentNode works with graphql installed', async () => {
  const server = await startMockServer([{ body: fixture('success-animes.json') }]);
  const client = new ShikimoriClient({ ...BASE, baseUrl: server.baseUrl });
  try {
    const node = parse('query NodeQ { animes { id } }');
    await client.request(node);
    const body = JSON.parse(server.requests[0]?.body ?? '{}') as { query: string };
    assert.equal(body.query, print(node));
  } finally {
    await client.close();
    await server.close();
  }
});

test('C31: DocumentNode without graphql installed yields dependency_missing', () => {
  const loader = pathToFileURL(
    fileURLToPath(new URL('./no-graphql-loader.mjs', import.meta.url)),
  ).href;
  const child = fileURLToPath(new URL('./no-graphql-child.mjs', import.meta.url));
  const result = spawnSync(process.execPath, ['--import', loader, child], {
    encoding: 'utf8',
    timeout: 30_000,
  });
  assert.equal(result.status, 0, `stderr: ${result.stderr ?? ''}`);
  assert.match(result.stdout ?? '', /dependency_missing/);
});

test('C32: requestRaw returns partial data and errors for both implementations', async () => {
  for (const name of ['partial-with-path.json', 'partial-without-path.json']) {
    const server = await startMockServer([{ body: fixture(name) }]);
    const client = new ShikimoriClient({ ...BASE, baseUrl: server.baseUrl });
    try {
      const raw = await client.requestRaw('{ a }', {}, { errorPolicy: 'none' });
      assert.notEqual(raw.data, null);
      assert.equal(raw.errors?.length, 1);
      assert.equal(raw.attempts, 1);
      assert.equal(raw.status, 200);
    } finally {
      await client.close();
      await server.close();
    }
  }
});

test('C33: 503 with Retry-After — global pause, then retried as 5xx', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const server = await startMockServer([
    { status: 503, body: 'Service Unavailable', headers: { 'retry-after': '1' } },
    { body: fixture('success-animes.json') },
  ]);
  const events: ShikimoriEvent[] = [];
  const client = new ShikimoriClient({
    ...BASE,
    baseUrl: server.baseUrl,
    retries: 1,
    backoff: FAST_BACKOFF,
    onEvent: (event) => events.push(event),
  });
  try {
    const pending = client.request('{ a }');
    await waitForEvent(events, 'rate_limited');
    // пауза 1000 + запас 500 стоит на мок-времени 0; backoff 1 мс — тоже таймер
    t.mock.timers.tick(1_500);
    const result = await pending;
    assert.notEqual(result, null);
    assert.equal(server.requests.length, 2);
    const rateLimited = events.find((event) => event.type === 'rate_limited');
    if (rateLimited === undefined || rateLimited.type !== 'rate_limited') {
      assert.fail('rate_limited event missing');
    }
    assert.equal(rateLimited.source, 'retry_after');
    assert.equal(rateLimited.requestedMs, 1_500);
  } finally {
    await client.close();
    await server.close();
  }
});

test('C34: deadlineMs expires in flight — response held by the double', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let release!: () => void;
  const hold = new Promise<void>((resolve) => {
    release = resolve;
  });
  const server = await startMockServer([{ status: 200, body: '{}', hold }]);
  const client = new ShikimoriClient({ ...BASE, baseUrl: server.baseUrl });
  try {
    // таймаут попытки переживает тик дедлайна: ошибка — именно от дедлайна
    const pending = client.request('{ a }', {}, { deadlineMs: 30_000, timeoutMs: 60_000 });
    await waitFor(() => server.requests.length === 1, 'request did not reach the double');
    t.mock.timers.tick(30_000);
    const error = await captureError(() => pending, ShikimoriTimeoutError);
    assert.equal(error.code, 'timeout');
    assert.equal(error.attempts, undefined);
    assert.equal(server.requests.length, 1);
  } finally {
    release();
    await client.close();
    await server.close();
  }
});

test('C34: deadlineMs expires in the scheduler queue', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let release!: () => void;
  const hold = new Promise<void>((resolve) => {
    release = resolve;
  });
  const server = await startMockServer([
    { body: fixture('success-animes.json'), hold },
    { body: fixture('success-animes.json') },
  ]);
  const client = new ShikimoriClient({
    ...BASE,
    baseUrl: server.baseUrl,
    // таймаут попытки первого запроса переживает тик дедлайна второго
    timeoutMs: 60_000,
    rateLimit: { minIntervalMs: 10_000 },
  });
  try {
    const first = client.request('{ a }');
    const deadline = client.request('{ b }', {}, { deadlineMs: 30_000 });
    await waitFor(() => client.scheduler.size === 1, 'second request was not queued');
    t.mock.timers.tick(30_000);
    await assert.rejects(deadline, ShikimoriTimeoutError);
    release();
    await first;
    assert.equal(server.requests.length, 1);
  } finally {
    release();
    await client.close();
    await server.close();
  }
});

test('C34: deadlineMs expires on the rate-limit pause', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const server = await startMockServer([
    { status: 429, body: '', headers: { 'retry-after': '1' } },
  ]);
  const events: ShikimoriEvent[] = [];
  const client = new ShikimoriClient({
    ...BASE,
    baseUrl: server.baseUrl,
    retries: 1,
    onEvent: (event) => events.push(event),
  });
  try {
    const pending = client.request('{ a }', {}, { deadlineMs: 30_000 });
    // пауза (1000 + запас 500) стоит на мок-часах: тик до её истечения
    await waitForEvent(events, 'rate_limited');
    t.mock.timers.tick(30_000);
    await assert.rejects(pending, ShikimoriTimeoutError);
    assert.equal(server.requests.length, 1);
  } finally {
    await client.close();
    await server.close();
  }
});

test('C34: deadlineMs expires in backoff', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const server = await startMockServer([
    { status: 500, body: '<html/>', headers: { 'content-type': 'text/html' } },
  ]);
  const events: ShikimoriEvent[] = [];
  const client = new ShikimoriClient({
    ...BASE,
    baseUrl: server.baseUrl,
    retries: 3,
    backoff: { initialMs: 60_000, jitter: 'none' },
    onEvent: (event) => events.push(event),
  });
  try {
    const pending = client.request('{ a }', {}, { deadlineMs: 30_000 });
    // backoff-сон (60 с) стоит на мок-часах: тик до его истечения
    await waitForEvent(events, 'request_retry');
    t.mock.timers.tick(30_000);
    await assert.rejects(pending, ShikimoriTimeoutError);
    assert.equal(server.requests.length, 1);
  } finally {
    await client.close();
    await server.close();
  }
});

test('C35: 503 Retry-After above maxPauseMs — ServerError without retry, pause capped', async (t) => {
  // Date тоже мокается: waitedMs становится детерминированным (мок-время, не сеть)
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const server = await startMockServer([
    { status: 503, body: 'Service Unavailable', headers: { 'retry-after': '120' } },
    { body: fixture('success-animes.json') },
  ]);
  const events: ShikimoriEvent[] = [];
  const client = new ShikimoriClient({
    ...BASE,
    baseUrl: server.baseUrl,
    retries: 3,
    rateLimit: { minIntervalMs: 0, maxPauseMs: 1_000 },
    onEvent: (event) => events.push(event),
  });
  try {
    const error = await captureError(() => client.request('{ a }'), ShikimoriServerError);
    assert.equal(error.retryAfterMs, 120_500);
    assert.equal(server.requests.length, 1);

    const rateLimited = events.find((event) => event.type === 'rate_limited');
    if (rateLimited === undefined || rateLimited.type !== 'rate_limited') {
      assert.fail('rate_limited event missing');
    }
    assert.equal(rateLimited.pauseMs, 1_000);
    assert.equal(rateLimited.requestedMs, 120_500);

    // пауза планировщика = maxPauseMs: второй запрос стартует только после неё
    const pending = client.request('{ b }');
    const queuedCount = (): number =>
      events.filter((event) => event.type === 'request_queued').length;
    for (let attempt = 0; attempt < 10_000 && queuedCount() < 2; attempt += 1) {
      await new Promise((resolve) => {
        setImmediate(resolve);
      });
    }
    assert.ok(queuedCount() >= 2, 'second request was not queued');
    t.mock.timers.tick(1_000);
    await pending;
    const starts = events.filter((event) => event.type === 'request_start');
    const secondStart = starts[1];
    if (secondStart === undefined || secondStart.type !== 'request_start') {
      assert.fail('missing second request_start');
    }
    assert.ok(secondStart.waitedMs >= 1_000, `waitedMs ${secondStart.waitedMs} must be >= 1000`);
  } finally {
    await client.close();
    await server.close();
  }
});

test('C36: truncated stream retried; invalid JSON in full body is not', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const server = await startMockServer([
    // усечённый gzip с обрывом сокета (RTY-9): тот же путь, что обрыв тела —
    // network_error; без обрыва undici молча дочитывает усечённый поток
    { status: 200, body: fixture('success-animes.json'), truncateGzip: 4, destroySocket: true },
    { status: 200, chunks: [{ piece: '{"data"' }], destroySocket: true },
    { body: 'this is not json', headers: { 'content-type': 'text/plain' } },
  ]);
  const client = new ShikimoriClient({
    ...BASE,
    baseUrl: server.baseUrl,
    retries: 1,
    backoff: FAST_BACKOFF,
  });
  try {
    const pending = client.request('{ a }');
    const networkError = await captureError(() => settleByTicks(t, pending), ShikimoriNetworkError);
    assert.equal(networkError.attempts, 2);

    // invalid_response не ретраится — таймеров в пути нет
    const invalid = await captureError(
      () => client.request('{ a }'),
      ShikimoriInvalidResponseError,
    );
    assert.equal(invalid.code, 'invalid_response');
    assert.equal(invalid.attempts, 1);
    assert.equal(server.requests.length, 3);
  } finally {
    await client.close();
    await server.close();
  }
});

test('C37: provider without refresh — AuthError after a single request', async () => {
  const server = await startMockServer([{ status: 401, body: fixture('unauthorized.json') }]);
  const client = new ShikimoriClient({
    ...BASE,
    baseUrl: server.baseUrl,
    retries: 3,
    auth: { getAccessToken: () => Promise.resolve('stale'), currentAccessToken: 'stale' },
  });
  try {
    const error = await captureError(() => client.request('{ a }'), ShikimoriAuthError);
    assert.equal(error.reauthRequired, false);
    assert.equal(server.requests.length, 1);
  } finally {
    await client.close();
    await server.close();
  }
});

test('C38: rotated token retries without refresh', async () => {
  const server = await startMockServer([
    {
      match: (r) => r.headers.authorization === 'Bearer v1',
      status: 401,
      body: fixture('unauthorized.json'),
    },
    { body: fixture('success-animes.json') },
  ]);
  let current = 'v1';
  const provider: AuthProvider = {
    getAccessToken: () => Promise.resolve(current),
    get currentAccessToken() {
      return current;
    },
    refresh: () => {
      throw new Error('refresh must not be called for a rotated token');
    },
  };
  const client = new ShikimoriClient({
    ...BASE,
    baseUrl: server.baseUrl,
    onEvent: (event) => {
      // параллельный запрос ротировал токен к моменту разбора нашего 401
      if (event.type === 'request_end' && event.code === 'unauthorized') {
        current = 'v2';
      }
    },
    auth: provider,
  });
  try {
    const result = await client.request('{ a }');
    assert.notEqual(result, null);
    assert.equal(server.requests.length, 2);
    assert.equal(server.requests[1]?.headers.authorization, 'Bearer v2');
  } finally {
    await client.close();
    await server.close();
  }
});
