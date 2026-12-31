import test from 'node:test';
import assert from 'node:assert/strict';

import { ShikimoriClient } from '../../src/client.ts';
import { StaticAuthProvider } from '../../src/auth/provider.ts';
import { ShikimoriArgumentError, ShikimoriAuthError } from '../../src/errors.ts';
import type { ShikimoriLogFields } from '../../src/observability.ts';
import { ShikimoriScheduler } from '../../src/scheduler/scheduler.ts';
import type { BackoffOptions } from '../../src/types.ts';

function countingFetch(): { fetch: typeof globalThis.fetch; calls: () => number } {
  let calls = 0;
  const fetch = ((): Promise<Response> => {
    calls += 1;
    return Promise.reject(new Error('fetch must not be called'));
  }) as typeof globalThis.fetch;
  return { fetch, calls: () => calls };
}

function recordingLogger(): {
  logger: { warn: (message: string, fields?: ShikimoriLogFields) => void };
  warnings: () => string[];
} {
  const messages: string[] = [];
  return {
    logger: {
      warn(message: string): void {
        messages.push(message);
      },
    },
    warnings: () => messages,
  };
}

const BASE = { userAgent: 'shikimori-client-test/0' } as const;

test('U25: empty or non-string userAgent is rejected', () => {
  for (const userAgent of ['', '   \t ', 42]) {
    assert.throws(
      () => new ShikimoriClient({ ...BASE, userAgent } as unknown as { userAgent: string }),
      ShikimoriArgumentError,
    );
  }
});

test('U25: baseUrl must be a valid http(s) URL', () => {
  for (const baseUrl of ['not a url', 'ftp://shikimori.io', 'shikimori.io/api']) {
    assert.throws(() => new ShikimoriClient({ ...BASE, baseUrl }), ShikimoriArgumentError);
  }
});

test('U25: graphqlEndpoint must start with a slash', () => {
  assert.throws(
    () => new ShikimoriClient({ ...BASE, graphqlEndpoint: 'api/graphql' }),
    ShikimoriArgumentError,
  );
  assert.equal(
    new ShikimoriClient({ ...BASE, graphqlEndpoint: '/api/graphql' }).baseUrl,
    'https://shikimori.io',
  );
});

test('U25: timeoutMs must be finite and positive; retries a non-negative integer', () => {
  for (const timeoutMs of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.throws(() => new ShikimoriClient({ ...BASE, timeoutMs }), ShikimoriArgumentError);
  }
  for (const retries of [-1, 1.5]) {
    assert.throws(() => new ShikimoriClient({ ...BASE, retries }), ShikimoriArgumentError);
  }
  void new ShikimoriClient({ ...BASE, timeoutMs: 1, retries: 0 }).close();
});

test('U25: fetch option must be a function when provided', () => {
  assert.throws(
    () => new ShikimoriClient({ ...BASE, fetch: 42 as unknown as typeof globalThis.fetch }),
    ShikimoriArgumentError,
  );
});

test('U25: StaticAuthProvider exposes its token', async () => {
  const provider = new StaticAuthProvider('static-token');
  assert.equal(provider.currentAccessToken, 'static-token');
  assert.equal(await provider.getAccessToken(), 'static-token');
});

test('I8: header values with CR/LF/NUL are rejected before I/O', async () => {
  const { fetch, calls } = countingFetch();
  const client = new ShikimoriClient({ ...BASE, fetch, retries: 0 });
  try {
    for (const value of ['a\r\nB: 1', 'a\nb', 'a\rb', 'a\u0000b']) {
      await assert.rejects(
        client.request('{ a }', {}, { headers: { 'x-evil': value } }),
        ShikimoriArgumentError,
        `value: ${JSON.stringify(value)}`,
      );
    }
    assert.equal(calls(), 0);
  } finally {
    await client.close();
  }
});

test('N1: header names outside HTTP token are rejected before I/O', async () => {
  const { fetch, calls } = countingFetch();
  const client = new ShikimoriClient({ ...BASE, fetch, retries: 0 });
  try {
    for (const name of ['x-a\r\ny', 'x y', 'x\0y', ' authorization']) {
      await assert.rejects(
        client.request('{ a }', {}, { headers: { [name]: 'v' } }),
        ShikimoriArgumentError,
        `name: ${JSON.stringify(name)}`,
      );
    }
    assert.equal(calls(), 0);
  } finally {
    await client.close();
  }
});

test('N1: header values outside the undici set are rejected before I/O', async () => {
  const { fetch, calls } = countingFetch();
  const client = new ShikimoriClient({ ...BASE, fetch, retries: 0 });
  try {
    for (const value of ['a\u000bb', 'a\u000cb', 'a\u0001b', 'a\u007fb', 'a\u001bb', 'a\u0100b']) {
      await assert.rejects(
        client.request('{ a }', {}, { headers: { 'x-evil': value } }),
        ShikimoriArgumentError,
        `value: ${JSON.stringify(value)}`,
      );
    }
    assert.equal(calls(), 0);
  } finally {
    await client.close();
  }
});

test('N1: TAB inside a header value passes to fetch as is', async () => {
  let tabValue: string | undefined;
  const fetchFn: typeof globalThis.fetch = (_input, init) => {
    tabValue = new Headers(init?.headers).get('x-tab') ?? undefined;
    return Promise.resolve(
      new Response('{"data":{"a":1}}', {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    );
  };
  const client = new ShikimoriClient({
    ...BASE,
    fetch: fetchFn,
    retries: 0,
    rateLimit: { minIntervalMs: 0, requestsPerSecond: 100, requestsPerMinute: 1_000, headroom: 0 },
  });
  try {
    const result = await client.request('{ a }', {}, { headers: { 'x-tab': 'a\tb' } });
    assert.ok(result);
    assert.equal(tabValue, 'a\tb');
  } finally {
    await client.close();
  }
});

test('N1: a backtick in a header name is a valid tchar', async () => {
  let seenName: string | null | undefined;
  const fetchFn: typeof globalThis.fetch = (_input, init) => {
    seenName = new Headers(init?.headers).get('x`tick');
    return Promise.resolve(
      new Response('{"data":{"a":1}}', {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    );
  };
  const client = new ShikimoriClient({ ...BASE, fetch: fetchFn, retries: 0 });
  try {
    await client.request('{ a }', {}, { headers: { 'x`tick': 'v' } });
    assert.equal(seenName, 'v');
  } finally {
    await client.close();
  }
});

test('N1: headers that are not a plain object are invalid_argument, not TypeError', async () => {
  const { fetch, calls } = countingFetch();
  const client = new ShikimoriClient({ ...BASE, fetch, retries: 0 });
  try {
    for (const headers of [null, ['x'], 'x', 42]) {
      await assert.rejects(
        client.request('{ a }', {}, { headers: headers as unknown as Record<string, string> }),
        ShikimoriArgumentError,
        `headers: ${String(headers)}`,
      );
    }
    assert.equal(calls(), 0);
  } finally {
    await client.close();
  }
});

test('N1: userAgent with CR/LF is rejected synchronously by the client constructor', () => {
  assert.throws(
    () => new ShikimoriClient({ ...BASE, userAgent: 'audit/0\r\nX: 1' }),
    ShikimoriArgumentError,
  );
  assert.throws(
    () => new ShikimoriClient({ ...BASE, userAgent: 'audit/0\u0000x' }),
    ShikimoriArgumentError,
  );
});

test('U25: backoff members must be finite and positive; jitter known', () => {
  const invalid = [
    { initialMs: 0 },
    { multiplier: 0 },
    { maxDelayMs: -5 },
    { jitter: 'sometimes' },
  ] as unknown as BackoffOptions[];
  for (const backoff of invalid) {
    assert.throws(() => new ShikimoriClient({ ...BASE, backoff }), ShikimoriArgumentError);
  }
  void new ShikimoriClient({
    ...BASE,
    backoff: { initialMs: 1, multiplier: 1, jitter: 'none' },
  }).close();
});

test('U25: injected scheduler is kept; rateLimit ignored', () => {
  const scheduler = new ShikimoriScheduler({ minIntervalMs: 0 });
  const client = new ShikimoriClient({ ...BASE, scheduler, rateLimit: { minIntervalMs: 5_000 } });
  assert.equal(client.scheduler, scheduler);
  void client.close();
});

test('U25: options object is frozen after construction (API-1)', () => {
  const options = { ...BASE, timeoutMs: 2_000 };
  new ShikimoriClient(options);
  assert.equal(Object.isFrozen(options), true);
});

test('API-2: baseUrl normalizes trailing slash and keeps path prefix', () => {
  assert.equal(
    new ShikimoriClient({ ...BASE, baseUrl: 'https://mirror.example.com/' }).baseUrl,
    'https://mirror.example.com',
  );
  assert.equal(
    new ShikimoriClient({ ...BASE, baseUrl: 'https://mirror.example.com/prefix/' }).baseUrl,
    'https://mirror.example.com/prefix',
  );

  const client = new ShikimoriClient({ ...BASE });
  client.baseUrl = 'https://mirror.example.com/base/';
  assert.equal(client.baseUrl, 'https://mirror.example.com/base');
  assert.throws(() => {
    client.baseUrl = 'ftp://mirror.example.com';
  }, ShikimoriArgumentError);
});

test('C39: http outside loopback is rejected without opt-in, zero requests', () => {
  const { fetch, calls } = countingFetch();
  assert.throws(
    () => new ShikimoriClient({ ...BASE, baseUrl: 'http://shikimori.example', fetch }),
    ShikimoriArgumentError,
  );
  assert.equal(calls(), 0);
  const client = new ShikimoriClient({ ...BASE, fetch });
  assert.throws(() => {
    client.baseUrl = 'http://shikimori.example';
  }, ShikimoriArgumentError);
  assert.equal(calls(), 0);
});

test('C39: loopback http is allowed without opt-in', () => {
  for (const baseUrl of ['http://localhost:8080', 'http://127.0.0.1:8080', 'http://[::1]:8080']) {
    const { logger, warnings } = recordingLogger();
    new ShikimoriClient({ ...BASE, baseUrl, logger });
    assert.deepEqual(warnings(), []);
  }
});

test('U31: insecure http with opt-in warns exactly once', () => {
  const { logger, warnings } = recordingLogger();
  const client = new ShikimoriClient({
    ...BASE,
    baseUrl: 'http://mirror.example',
    allowInsecureHttp: true,
    logger,
  });
  client.baseUrl = 'http://other-mirror.example';
  client.baseUrl = 'http://third.example';
  assert.equal(warnings().length, 1);
});

test('U31: Mozilla-prefixed userAgent warns exactly once', () => {
  const { logger, warnings } = recordingLogger();
  const client = new ShikimoriClient({
    userAgent: 'Mozilla/5.0 (Windows NT 10.0)',
    logger,
  });
  client.baseUrl = 'https://shikimori.io';
  assert.equal(warnings().length, 1);
  const quiet = recordingLogger();
  new ShikimoriClient({ ...BASE, logger: quiet.logger });
  assert.deepEqual(quiet.warnings(), []);
});

test('U27: async methods reject instead of throwing synchronously', async () => {
  const client = new ShikimoriClient({ ...BASE });
  await assert.rejects(client.request(''), ShikimoriArgumentError);
  await assert.rejects(
    client.request('{ a }', {}, { headers: { 'user-agent': 'override' } }),
    ShikimoriArgumentError,
  );
  await assert.rejects(
    client.request('{ a }', {}, { headers: { AUTHORIZATION: 'Bearer x' } }),
    ShikimoriArgumentError,
  );
  await assert.rejects(client.request('{ a }', {}, { timeoutMs: 0 }), ShikimoriArgumentError);
  await assert.rejects(client.request('{ a }', {}, { retries: -1 }), ShikimoriArgumentError);
  await assert.rejects(client.request('{ a }', {}, { deadlineMs: -1 }), ShikimoriArgumentError);
  await assert.rejects(
    client.requestRaw('{ a }', {}, { baseUrl: 'not-a-url' }),
    ShikimoriArgumentError,
  );
  await client.close();
  await assert.rejects(client.request('{ a }'));
});

test('C11: auth required without token fails before any I/O', async () => {
  const { fetch, calls } = countingFetch();
  const client = new ShikimoriClient({ ...BASE, fetch, auth: undefined, retries: 0 });
  await assert.rejects(
    client.request('{ currentUser { id } }', {}, { auth: 'required' }),
    (error: unknown) => error instanceof ShikimoriAuthError && error.reauthRequired === true,
  );
  assert.equal(calls(), 0);
});
