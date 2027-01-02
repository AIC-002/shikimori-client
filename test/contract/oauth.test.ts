// C26–C28 (§6.2): формы token/revoke-эндпоинтов, ошибки OAuth с подсчётом
// запросов (AUTH-1), привязка client.oauth и сквозной сценарий ShikimoriAuth +
// клиент (401 → один refresh → повторы с новым токеном).

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { inspect } from 'node:util';

import { ShikimoriClient } from '../../src/client.ts';
import { ShikimoriAuth } from '../../src/auth/oauth-auth.ts';
import { MemoryTokenStore } from '../../src/auth/token-store.ts';
import type { TokenSet } from '../../src/auth/token-store.ts';
import { ShikimoriAuthError, ShikimoriOAuthError } from '../../src/errors.ts';
import type { Timers } from '../../src/internal/timers.ts';
import { ShikimoriOAuth } from '../../src/oauth/client.ts';
import type { ShikimoriEvent } from '../../src/observability.ts';
import { ShikimoriScheduler } from '../../src/scheduler/scheduler.ts';
import { waitFor } from '../helpers/wait.ts';
import { startMockServer } from './mock-server.ts';

const fixturesDir = fileURLToPath(new URL('../fixtures/', import.meta.url));

function fixture(name: string): string {
  return readFileSync(`${fixturesDir}${name}`, 'utf8').trim();
}

interface ManualHandle {
  callback: () => void;
  fireAt: number;
  ref(): void;
  unref(): void;
}

/** Ручные часы для шва Timers планировщика: tick() двигает паузы/окна детерминированно. */
class ManualTimers implements Timers {
  private handles: ManualHandle[] = [];
  private nowMs = 0;

  setTimeout(callback: () => void, ms: number): NodeJS.Timeout {
    const handle: ManualHandle = {
      callback,
      fireAt: this.nowMs + ms,
      ref() {},
      unref() {},
    };
    this.handles.push(handle);
    return handle as unknown as NodeJS.Timeout;
  }

  clearTimeout(handle: NodeJS.Timeout): void {
    const index = this.handles.indexOf(handle as unknown as ManualHandle);
    if (index !== -1) {
      this.handles.splice(index, 1);
    }
  }

  sleep(): Promise<void> {
    return Promise.reject(new Error('ManualTimers.sleep is not used by the scheduler'));
  }

  now(): number {
    return this.nowMs;
  }

  tick(ms: number): void {
    this.nowMs += ms;
    for (const handle of [...this.handles]) {
      if (this.handles.includes(handle) && handle.fireAt <= this.nowMs) {
        this.clearTimeout(handle as unknown as NodeJS.Timeout);
        handle.callback();
      }
    }
  }
}

const USER_AGENT = 'shikimori-client-oauth-test/0';
const CLIENT_ID = 'test-client-id';
const CLIENT_SECRET = 'test-client-secret';
const REDIRECT_URI = 'http://127.0.0.1:8500/login/';
const FAST_LIMITS = {
  minIntervalMs: 0,
  requestsPerSecond: 100,
  requestsPerMinute: 1_000,
  headroom: 0,
} as const;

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

function tokenRequests(
  requests: readonly { url: string }[],
  path: '/oauth/token' | '/oauth/revoke',
): number {
  return requests.filter((recorded) => recorded.url === path).length;
}

test('C26: authorization_code form — public client: PKCE, no client_secret, exact redirect_uri', async () => {
  const server = await startMockServer([
    { match: (r) => r.url === '/oauth/token', body: fixture('oauth-token-success.json') },
  ]);
  const oauth = new ShikimoriOAuth({
    userAgent: USER_AGENT,
    baseUrl: server.baseUrl,
    scheduler: new ShikimoriScheduler({ ...FAST_LIMITS }),
  });
  try {
    const pending = oauth.beginAuthorization({
      clientId: CLIENT_ID,
      redirectUri: REDIRECT_URI,
      scopes: ['user_rates', 'comments'],
    });
    const tokens = await oauth.completeAuthorization(
      pending,
      { callbackUrl: `http://127.0.0.1:8500/login/?code=test-auth-code&state=${pending.state}` },
      { clientId: CLIENT_ID },
    );
    assert.equal(tokens.accessToken, 'test-access-token');

    assert.equal(tokenRequests(server.requests, '/oauth/token'), 1);
    const recorded = server.requests[0];
    if (recorded === undefined) {
      assert.fail('no recorded request');
    }
    assert.equal(recorded.method, 'POST');
    assert.equal(recorded.headers['user-agent'], USER_AGENT);
    assert.equal(recorded.headers['content-type'], 'application/x-www-form-urlencoded');
    assert.equal(recorded.headers.authorization, undefined);
    assert.deepEqual(recorded.form, {
      grant_type: 'authorization_code',
      client_id: CLIENT_ID,
      redirect_uri: REDIRECT_URI,
      code: 'test-auth-code',
      code_verifier: pending.codeVerifier,
    });
    assert.equal(tokens.expiresAt, (1798761600 + 86400) * 1000);
  } finally {
    await server.close();
  }
});

test('C26: authorization_code form — confidential client adds client_secret, keeps PKCE', async () => {
  const server = await startMockServer([
    { match: (r) => r.url === '/oauth/token', body: fixture('oauth-token-success.json') },
  ]);
  const oauth = new ShikimoriOAuth({
    userAgent: USER_AGENT,
    baseUrl: server.baseUrl,
    scheduler: new ShikimoriScheduler({ ...FAST_LIMITS }),
  });
  try {
    const tokens = await oauth.exchangeCode({
      clientId: CLIENT_ID,
      clientSecret: CLIENT_SECRET,
      code: 'test-auth-code',
      redirectUri: REDIRECT_URI,
      codeVerifier: 'test-code-verifier-43-characters-long-verifier',
    });
    assert.equal(tokens.refreshToken, 'test-refresh-token');
    assert.equal(tokenRequests(server.requests, '/oauth/token'), 1);
    assert.deepEqual(server.requests[0]?.form, {
      grant_type: 'authorization_code',
      client_id: CLIENT_ID,
      client_secret: CLIENT_SECRET,
      redirect_uri: REDIRECT_URI,
      code: 'test-auth-code',
      code_verifier: 'test-code-verifier-43-characters-long-verifier',
    });
  } finally {
    await server.close();
  }
});

test('C26: refresh_token form — exactly the §3.8 fields, with and without secret', async () => {
  const server = await startMockServer([
    {
      match: (r) => r.form?.grant_type === 'refresh_token' && r.form.client_secret === undefined,
      body: fixture('oauth-token-refreshed.json'),
    },
    {
      match: (r) => r.form?.grant_type === 'refresh_token',
      body: fixture('oauth-token-refreshed.json'),
    },
  ]);
  const oauth = new ShikimoriOAuth({
    userAgent: USER_AGENT,
    baseUrl: server.baseUrl,
    scheduler: new ShikimoriScheduler({ ...FAST_LIMITS }),
  });
  try {
    await oauth.refreshToken({ clientId: CLIENT_ID, refreshToken: 'test-refresh-token' });
    await oauth.refreshToken({
      clientId: CLIENT_ID,
      clientSecret: CLIENT_SECRET,
      refreshToken: 'test-refresh-token-2',
    });
    assert.equal(tokenRequests(server.requests, '/oauth/token'), 2);
    assert.deepEqual(server.requests[0]?.form, {
      grant_type: 'refresh_token',
      client_id: CLIENT_ID,
      refresh_token: 'test-refresh-token',
    });
    assert.deepEqual(server.requests[1]?.form, {
      grant_type: 'refresh_token',
      client_id: CLIENT_ID,
      client_secret: CLIENT_SECRET,
      refresh_token: 'test-refresh-token-2',
    });
  } finally {
    await server.close();
  }
});

test('C27: OAuth error responses map to kinds, one request each (AUTH-1)', async () => {
  // один дубль на все кейсы: сценарии матчатся маркером в refresh_token/code,
  // подъём/закрытие сервера на каждый кейс стоило ~130 мс реального времени
  const cases: readonly {
    title: string;
    marker: string;
    scenario: Record<string, unknown>;
    grant: 'refresh_token' | 'authorization_code';
    kind: string;
    temporary: boolean;
    oauthError?: string;
  }[] = [
    {
      title: '400 invalid_grant on refresh',
      marker: 'rt-grant-refresh',
      scenario: { status: 400, body: fixture('oauth-error-invalid-grant.json') },
      grant: 'refresh_token',
      kind: 'reauth_required',
      temporary: false,
      oauthError: 'invalid_grant',
    },
    {
      title: '400 invalid_grant on code exchange',
      marker: 'code-grant-exchange',
      scenario: { status: 400, body: fixture('oauth-error-invalid-grant.json') },
      grant: 'authorization_code',
      kind: 'invalid_grant',
      temporary: false,
    },
    {
      title: '401 invalid_client',
      marker: 'rt-invalid-client',
      scenario: { status: 401, body: fixture('oauth-error-invalid-client.json') },
      grant: 'refresh_token',
      kind: 'invalid_client',
      temporary: false,
    },
    {
      title: '400 invalid_request',
      marker: 'rt-invalid-request',
      scenario: { status: 400, body: fixture('oauth-error-invalid-request.json') },
      grant: 'refresh_token',
      kind: 'rejected',
      temporary: false,
    },
    {
      title: '400 without body, details from WWW-Authenticate',
      marker: 'rt-www-authenticate',
      scenario: {
        status: 400,
        body: '',
        headers: {
          'www-authenticate':
            'Bearer realm="Doorkeeper", error="invalid_grant", error_description="the grant is invalid"',
        },
      },
      grant: 'refresh_token',
      kind: 'reauth_required',
      temporary: false,
      oauthError: 'invalid_grant',
    },
    {
      title: '429 with Retry-After',
      marker: 'rt-rate-limited',
      scenario: { status: 429, body: '', headers: { 'retry-after': '1' } },
      grant: 'refresh_token',
      kind: 'rate_limited',
      temporary: true,
    },
    {
      title: '500 HTML',
      marker: 'rt-server-error',
      scenario: {
        status: 500,
        body: '<html>oops</html>',
        headers: { 'content-type': 'text/html' },
      },
      grant: 'refresh_token',
      kind: 'server_error',
      temporary: true,
    },
    {
      title: '200 malformed body',
      marker: 'rt-malformed',
      scenario: { status: 200, body: 'not json', headers: { 'content-type': 'text/plain' } },
      grant: 'refresh_token',
      kind: 'invalid_response',
      temporary: false,
    },
    {
      title: '302 not followed',
      marker: 'rt-redirect',
      scenario: { status: 302, body: '', headers: { location: 'https://shikimori.example/' } },
      grant: 'refresh_token',
      kind: 'unexpected_status',
      temporary: false,
    },
  ];
  const server = await startMockServer(
    cases.map((testCase) => ({
      ...testCase.scenario,
      match: (request: { form?: Record<string, string> | undefined }) =>
        request.form?.refresh_token === testCase.marker || request.form?.code === testCase.marker,
    })),
  );
  try {
    for (const testCase of cases) {
      // свежий планировщик на кейс: сценарий 429 ставит паузу общему планировщику
      const freshScheduler = new ShikimoriScheduler({ ...FAST_LIMITS });
      const oauth = new ShikimoriOAuth({
        userAgent: USER_AGENT,
        baseUrl: server.baseUrl,
        scheduler: freshScheduler,
      });
      const before = server.requests.length;
      const error = await captureError(
        () =>
          testCase.grant === 'refresh_token'
            ? oauth.refreshToken({ clientId: CLIENT_ID, refreshToken: testCase.marker })
            : oauth.exchangeCode({
                clientId: CLIENT_ID,
                code: testCase.marker,
                redirectUri: REDIRECT_URI,
                codeVerifier: 'v'.repeat(43),
              }),
        ShikimoriOAuthError,
      );
      assert.equal(error.kind, testCase.kind, testCase.title);
      assert.equal(error.temporary, testCase.temporary, testCase.title);
      assert.equal(error.status, testCase.scenario.status, testCase.title);
      if (testCase.oauthError !== undefined) {
        assert.equal(error.oauthError, testCase.oauthError, testCase.title);
      }
      // AUTH-1: ровно один запрос на вызов, без ретраев
      assert.equal(server.requests.length - before, 1, testCase.title);
      freshScheduler.close();
    }
  } finally {
    await server.close();
  }
});

test('C27: 429 pauses the shared scheduler for the next call', async () => {
  const server = await startMockServer([
    {
      match: (r) => r.form?.grant_type === 'refresh_token',
      status: 429,
      body: '',
      headers: { 'retry-after': '1' },
    },
    {
      match: (r) => r.form?.grant_type === 'refresh_token',
      body: fixture('oauth-token-refreshed.json'),
    },
  ]);
  // Пауза планировщика — на ручных часах шва: t.mock.timers подменяет
  // глобальный setTimeout и калечит таймеры глобального undici-агента
  const manual = new ManualTimers();
  const scheduler = new ShikimoriScheduler({ ...FAST_LIMITS }, manual);
  const oauth = new ShikimoriOAuth({ userAgent: USER_AGENT, baseUrl: server.baseUrl, scheduler });
  try {
    await captureError(
      () => oauth.refreshToken({ clientId: CLIENT_ID, refreshToken: 'test-refresh-token' }),
      ShikimoriOAuthError,
    );
    const second = oauth.refreshToken({ clientId: CLIENT_ID, refreshToken: 'test-refresh-token' });
    // пауза 1 c + запас 500 мс: второй вызов стоит в очереди планировщика
    await waitFor(() => scheduler.size === 1, 'second call did not queue behind the pause');
    manual.tick(1_500);
    const tokens = await second;
    assert.equal(tokens.accessToken, 'test-access-token-2');
    assert.equal(tokenRequests(server.requests, '/oauth/token'), 2);
  } finally {
    scheduler.close();
    await server.close();
  }
});

test('C27: connection failure is a temporary network error, one attempt', async () => {
  const server = await startMockServer([]);
  const baseUrl = server.baseUrl;
  await server.close();
  const scheduler = new ShikimoriScheduler({ ...FAST_LIMITS });
  const oauth = new ShikimoriOAuth({ userAgent: USER_AGENT, baseUrl, scheduler });
  const error = await captureError(
    () => oauth.refreshToken({ clientId: CLIENT_ID, refreshToken: 'test-refresh-token' }),
    ShikimoriOAuthError,
  );
  assert.equal(error.kind, 'network_error');
  assert.equal(error.temporary, true);
  scheduler.close();
});

test('C27: per-call timeoutMs covers the single attempt', async () => {
  // ответ удерживается до отказа по таймауту: реальный таймаут, без mock.timers
  // (глобальная подмена ломает таймеры undici-агента); окно обязано с запасом
  // покрывать доставку запроса до дубля на нагруженном раннере, иначе проверка
  // «ровно один запрос» превращается в гонку
  let releaseResponse!: () => void;
  const hold = new Promise<void>((resolve) => {
    releaseResponse = resolve;
  });
  const server = await startMockServer([
    {
      match: (r) => r.url === '/oauth/token',
      body: fixture('oauth-token-success.json'),
      hold,
    },
  ]);
  const oauth = new ShikimoriOAuth({
    userAgent: USER_AGENT,
    baseUrl: server.baseUrl,
    scheduler: new ShikimoriScheduler({ ...FAST_LIMITS }),
    timeoutMs: 10_000,
  });
  try {
    const error = await captureError(
      () =>
        oauth.refreshToken(
          { clientId: CLIENT_ID, refreshToken: 'test-refresh-token' },
          { timeoutMs: 1_000 },
        ),
      ShikimoriOAuthError,
    );
    assert.equal(error.kind, 'timeout');
    assert.equal(error.temporary, true);
    assert.equal(server.requests.length, 1);
  } finally {
    releaseResponse();
    await server.close();
  }
});

test('I5: BOM before a valid JSON body is ignored, not invalid_response', async () => {
  const server = await startMockServer([
    {
      match: (r) => r.url === '/oauth/token',
      body: `\uFEFF${fixture('oauth-token-success.json')}`,
    },
  ]);
  const oauth = new ShikimoriOAuth({
    userAgent: USER_AGENT,
    baseUrl: server.baseUrl,
    scheduler: new ShikimoriScheduler({ ...FAST_LIMITS }),
  });
  try {
    const tokens = await oauth.refreshToken({
      clientId: CLIENT_ID,
      refreshToken: 'test-refresh-token',
    });
    assert.equal(tokens.accessToken, 'test-access-token');
    assert.equal(tokenRequests(server.requests, '/oauth/token'), 1);
  } finally {
    oauth.close();
    await server.close();
  }
});

test('B4: OAuth response body over 64 KiB is invalid_response (content-length)', async () => {
  // тело — валидный JSON больше лимита: старый код разобрал бы его успешно
  const oversized = JSON.stringify({
    access_token: 'at',
    token_type: 'Bearer',
    scope: 'x'.repeat(70_000),
  });
  const server = await startMockServer([
    { match: (r) => r.url === '/oauth/token', body: oversized },
  ]);
  const oauth = new ShikimoriOAuth({
    userAgent: USER_AGENT,
    baseUrl: server.baseUrl,
    scheduler: new ShikimoriScheduler({ ...FAST_LIMITS }),
  });
  try {
    const error = await captureError(
      () => oauth.refreshToken({ clientId: CLIENT_ID, refreshToken: 'test-refresh-token' }),
      ShikimoriOAuthError,
    );
    assert.equal(error.kind, 'invalid_response');
    assert.equal(error.temporary, false);
    assert.equal(server.requests.length, 1);
  } finally {
    await server.close();
  }
});

test('B4: OAuth response body over 64 KiB is invalid_response (chunked stream)', async () => {
  const oversized = JSON.stringify({
    access_token: 'at',
    token_type: 'Bearer',
    scope: 'x'.repeat(70_000),
  });
  // чанкованная передача без content-length: лимит срабатывает при чтении
  const half = Math.ceil(oversized.length / 2);
  const server = await startMockServer([
    {
      match: (r) => r.url === '/oauth/token',
      chunks: [{ piece: oversized.slice(0, half) }, { piece: oversized.slice(half) }],
    },
  ]);
  const oauth = new ShikimoriOAuth({
    userAgent: USER_AGENT,
    baseUrl: server.baseUrl,
    scheduler: new ShikimoriScheduler({ ...FAST_LIMITS }),
  });
  try {
    const error = await captureError(
      () => oauth.refreshToken({ clientId: CLIENT_ID, refreshToken: 'test-refresh-token' }),
      ShikimoriOAuthError,
    );
    assert.equal(error.kind, 'invalid_response');
    assert.equal(error.temporary, false);
    assert.equal(server.requests.length, 1);
  } finally {
    await server.close();
  }
});

test('N3: 429 with a body over the limit still pauses the scheduler', async () => {
  const oversized = JSON.stringify({
    error: 'throttled',
    error_description: 'x'.repeat(70_000),
  });
  const server = await startMockServer([
    {
      match: (r) => r.url === '/oauth/token',
      status: 429,
      body: oversized,
      headers: { 'retry-after': '2' },
    },
    {
      match: (r) => r.url === '/oauth/token',
      body: fixture('oauth-token-refreshed.json'),
    },
  ]);
  const manual = new ManualTimers();
  const scheduler = new ShikimoriScheduler({ ...FAST_LIMITS }, manual);
  const events: ShikimoriEvent[] = [];
  const oauth = new ShikimoriOAuth({
    userAgent: USER_AGENT,
    baseUrl: server.baseUrl,
    scheduler,
    onEvent: (event) => events.push(event),
  });
  try {
    const error = await captureError(
      () => oauth.refreshToken({ clientId: CLIENT_ID, refreshToken: 'test-refresh-token' }),
      ShikimoriOAuthError,
    );
    assert.equal(error.kind, 'rate_limited');
    assert.equal(error.temporary, true);
    assert.equal(error.status, 429);
    assert.equal(error.retryAfterMs, 2_000);

    const rateLimited = events.findLast((event) => event.type === 'rate_limited');
    if (rateLimited?.type !== 'rate_limited') {
      assert.fail('rate_limited event missing');
    }
    assert.equal(rateLimited.source, 'retry_after');
    assert.equal(rateLimited.retryAfterMs, 2_000);

    // пауза 2 с + запас: следующий старт не начинается до тика ручных часов
    const next = oauth.refreshToken({ clientId: CLIENT_ID, refreshToken: 'test-refresh-token' });
    await waitFor(() => scheduler.size === 1, 'next call did not queue behind the pause');
    assert.equal(tokenRequests(server.requests, '/oauth/token'), 1);
    manual.tick(2_500);
    const tokens = await next;
    assert.equal(tokens.accessToken, 'test-access-token-2');
    assert.equal(tokenRequests(server.requests, '/oauth/token'), 2);
  } finally {
    scheduler.close();
    await server.close();
  }
});

test('N3: 200 with a body over the limit is invalid_response without a rate_limited event', async () => {
  const oversized = JSON.stringify({
    access_token: 'at',
    token_type: 'Bearer',
    scope: 'x'.repeat(70_000),
  });
  const server = await startMockServer([
    { match: (r) => r.url === '/oauth/token', body: oversized },
    { match: (r) => r.url === '/oauth/token', body: fixture('oauth-token-success.json') },
  ]);
  const manual = new ManualTimers();
  const scheduler = new ShikimoriScheduler({ ...FAST_LIMITS }, manual);
  const events: ShikimoriEvent[] = [];
  const oauth = new ShikimoriOAuth({
    userAgent: USER_AGENT,
    baseUrl: server.baseUrl,
    scheduler,
    onEvent: (event) => events.push(event),
  });
  try {
    const error = await captureError(
      () => oauth.refreshToken({ clientId: CLIENT_ID, refreshToken: 'test-refresh-token' }),
      ShikimoriOAuthError,
    );
    assert.equal(error.kind, 'invalid_response');
    assert.equal(error.status, 200);
    assert.equal(
      events.some((event) => event.type === 'rate_limited'),
      false,
    );
    // планировщик не поставлен на паузу: второй вызов стартует без тика
    const tokens = await oauth.refreshToken({
      clientId: CLIENT_ID,
      refreshToken: 'test-refresh-token',
    });
    assert.equal(tokens.accessToken, 'test-access-token');
  } finally {
    scheduler.close();
    await server.close();
  }
});

test('N3: a received non-429 response with a body over the limit resets the 429 counter', async () => {
  const oversized = JSON.stringify({
    access_token: 'at',
    token_type: 'Bearer',
    scope: 'x'.repeat(70_000),
  });
  const throttled = {
    match: (r: { url: string }) => r.url === '/oauth/token',
    status: 429,
    body: '',
    headers: { 'retry-after': '1' },
  };
  const server = await startMockServer([
    throttled,
    { match: (r) => r.url === '/oauth/token', body: oversized },
    throttled,
    { match: (r) => r.url === '/oauth/token', body: fixture('oauth-token-success.json') },
  ]);
  const manual = new ManualTimers();
  const scheduler = new ShikimoriScheduler({ ...FAST_LIMITS }, manual);
  const events: ShikimoriEvent[] = [];
  const oauth = new ShikimoriOAuth({
    userAgent: USER_AGENT,
    baseUrl: server.baseUrl,
    scheduler,
    onEvent: (event) => events.push(event),
  });
  const call = () =>
    oauth.refreshToken({ clientId: CLIENT_ID, refreshToken: 'test-refresh-token' });
  try {
    await assert.rejects(call(), ShikimoriOAuthError);
    // второй вызов ждёт конца паузы первого 429
    const behindPause = call();
    await waitFor(() => scheduler.size === 1, 'call did not queue behind the pause');
    manual.tick(1_500);
    await assert.rejects(behindPause, ShikimoriOAuthError);
    await assert.rejects(call(), ShikimoriOAuthError);
    const limited = events.filter(
      (event): event is Extract<ShikimoriEvent, { type: 'rate_limited' }> =>
        event.type === 'rate_limited',
    );
    // 200 с телом сверх лимита — полученный ответ: счётчик 429 сброшен до второго 429
    assert.deepEqual(
      limited.map((event) => event.consecutive),
      [1, 1],
    );
  } finally {
    scheduler.close();
    await server.close();
  }
});

test('C28: revoke sends token + client auth and accepts 200 {}', async () => {
  const server = await startMockServer([
    { match: (r) => r.url === '/oauth/revoke', body: fixture('oauth-revoke.json') },
    { match: (r) => r.url === '/oauth/revoke', body: fixture('oauth-revoke.json') },
  ]);
  const oauth = new ShikimoriOAuth({
    userAgent: USER_AGENT,
    baseUrl: server.baseUrl,
    scheduler: new ShikimoriScheduler({ ...FAST_LIMITS }),
  });
  try {
    await oauth.revoke({ clientId: CLIENT_ID, token: 'test-refresh-token' });
    await oauth.revoke({
      clientId: CLIENT_ID,
      clientSecret: CLIENT_SECRET,
      token: 'test-access-token',
    });
    assert.equal(tokenRequests(server.requests, '/oauth/revoke'), 2);
    assert.deepEqual(server.requests[0]?.form, {
      token: 'test-refresh-token',
      client_id: CLIENT_ID,
    });
    assert.deepEqual(server.requests[1]?.form, {
      token: 'test-access-token',
      client_id: CLIENT_ID,
      client_secret: CLIENT_SECRET,
    });
  } finally {
    await server.close();
  }
});

test('client.oauth binding: shared scheduler, UA, fetch and events; baseUrl follows the setter', async () => {
  const serverA = await startMockServer([
    {
      match: (r) => r.url === '/oauth/token',
      body: fixture('oauth-token-refreshed.json'),
    },
    { match: (r) => r.url === '/api/graphql', body: fixture('success-animes.json') },
  ]);
  const serverB = await startMockServer([
    { match: (r) => r.url === '/oauth/token', body: fixture('oauth-token-success.json') },
  ]);
  let fetchCalls = 0;
  const fetchFn: typeof globalThis.fetch = (input, init) => {
    fetchCalls += 1;
    return globalThis.fetch(input, init);
  };
  const events: ShikimoriEvent[] = [];
  const client = new ShikimoriClient({
    userAgent: USER_AGENT,
    baseUrl: serverA.baseUrl,
    graphqlEndpoint: '/api/graphql',
    fetch: fetchFn,
    rateLimit: { minIntervalMs: 0, requestsPerSecond: 100, requestsPerMinute: 1_000, headroom: 0 },
    onEvent: (event) => events.push(event),
  });
  try {
    const tokens = await client.oauth.refreshToken({
      clientId: CLIENT_ID,
      refreshToken: 'test-refresh-token',
    });
    assert.equal(tokens.accessToken, 'test-access-token-2');
    await client.request('{ animes { id } }');
    assert.equal(fetchCalls, 2);
    assert.equal(serverA.requests[0]?.headers['user-agent'], USER_AGENT);

    // сеттер baseUrl виден следующему OAuth-вызову
    client.baseUrl = serverB.baseUrl;
    const moved = await client.oauth.refreshToken({
      clientId: CLIENT_ID,
      refreshToken: 'test-refresh-token',
    });
    assert.equal(moved.accessToken, 'test-access-token');
    assert.equal(
      serverA.requests.filter((r) => r.url === '/oauth/token').length,
      1,
      'no further calls to the old base',
    );
    assert.equal(
      serverB.requests.filter((r) => r.url === '/oauth/token').length,
      1,
      'the next call went to the new base',
    );
    // oauth_call идёт через приёмник клиента
    const oauthCalls = events.filter((event) => event.type === 'oauth_call');
    assert.equal(oauthCalls.length, 2);
    const firstCall = oauthCalls[0];
    if (firstCall?.type !== 'oauth_call') {
      assert.fail('oauth_call event missing');
    }
    assert.equal(firstCall.grant, 'refresh_token');
    assert.equal(firstCall.ok, true);
    assert.equal(firstCall.status, 200);
  } finally {
    await client.close();
    await serverA.close();
    await serverB.close();
  }
});

test('client.oauth binding: shares the client scheduler (paused queue is visible)', async () => {
  const server = await startMockServer([
    { match: (r) => r.url === '/api/graphql', body: fixture('success-animes.json') },
    { match: (r) => r.url === '/oauth/token', body: fixture('oauth-token-success.json') },
  ]);
  const client = new ShikimoriClient({
    userAgent: USER_AGENT,
    baseUrl: server.baseUrl,
    graphqlEndpoint: '/api/graphql',
    // большой интервал: второй старт любого типа встанет в очередь планировщика
    rateLimit: {
      minIntervalMs: 60_000,
      requestsPerSecond: 100,
      requestsPerMinute: 1_000,
      headroom: 0,
    },
  });
  try {
    await client.request('{ animes { id } }');
    const controller = new AbortController();
    const pending = client.oauth.refreshToken(
      { clientId: CLIENT_ID, refreshToken: 'test-refresh-token' },
      { signal: controller.signal },
    );
    const guarded = pending.then(
      () => {
        throw new Error('expected the queued call to abort');
      },
      (error: unknown) => error,
    );
    await waitFor(
      () => client.scheduler.size === 1,
      'oauth call did not queue on the client scheduler',
    );
    const reason = new Error('stop oauth');
    controller.abort(reason);
    const error = await guarded;
    assert.equal(error, reason);
    assert.equal(server.requests.length, 1);
  } finally {
    await client.close();
    await server.close();
  }
});

test('B1: bound client.oauth rejects non-loopback http before any I/O', async () => {
  let fetchCalls = 0;
  const fetchStub: typeof globalThis.fetch = () => {
    fetchCalls += 1;
    return Promise.resolve(
      new Response(fixture('success-animes.json'), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    );
  };
  const client = new ShikimoriClient({
    userAgent: USER_AGENT,
    baseUrl: 'http://mirror.example:8080',
    allowInsecureHttp: true,
    fetch: fetchStub,
    retries: 0,
    rateLimit: { minIntervalMs: 0, requestsPerSecond: 100, requestsPerMinute: 1_000, headroom: 0 },
  });
  try {
    // GraphQL-запросы клиента поведение allowInsecureHttp не меняют
    const result = await client.request('{ animes { id } }');
    assert.ok(Array.isArray((result as { animes: unknown[] }).animes));
    // OAuth-вызовы отклоняются всегда: client_secret не ходит по открытому каналу
    await assert.rejects(
      client.oauth.refreshToken({ clientId: CLIENT_ID, refreshToken: 'test-refresh-token' }),
      (error: unknown) => (error as { code?: string }).code === 'invalid_argument',
    );
    await assert.rejects(
      client.oauth.revoke({ clientId: CLIENT_ID, token: 'test-access-token' }),
      (error: unknown) => (error as { code?: string }).code === 'invalid_argument',
    );
    // I9: beginAuthorization тоже отказывает, до открытия браузера
    assert.throws(
      () =>
        client.oauth.beginAuthorization({
          clientId: CLIENT_ID,
          redirectUri: 'http://127.0.0.1:8500/login',
          scopes: [],
        }),
      (error: unknown) => (error as { code?: string }).code === 'invalid_argument',
    );
    assert.equal(fetchCalls, 1);
  } finally {
    await client.close();
  }

  // loopback http для OAuth по-прежнему разрешён — на нём работают контрактные тесты
  const server = await startMockServer([
    { match: (r) => r.url === '/oauth/token', body: fixture('oauth-token-success.json') },
  ]);
  const loopbackClient = new ShikimoriClient({
    userAgent: USER_AGENT,
    baseUrl: server.baseUrl,
    rateLimit: { minIntervalMs: 0, requestsPerSecond: 100, requestsPerMinute: 1_000, headroom: 0 },
  });
  try {
    const tokens = await loopbackClient.oauth.refreshToken({
      clientId: CLIENT_ID,
      refreshToken: 'test-refresh-token',
    });
    assert.equal(tokens.accessToken, 'test-access-token');
  } finally {
    await loopbackClient.close();
    await server.close();
  }
});

test('B2: a poisoned stored token is rejected before I/O without leaking', async () => {
  const server = await startMockServer([{ body: fixture('success-animes.json') }]);
  const client = new ShikimoriClient({
    userAgent: USER_AGENT,
    baseUrl: server.baseUrl,
    retries: 0,
    rateLimit: { minIntervalMs: 0, requestsPerSecond: 100, requestsPerMinute: 1_000, headroom: 0 },
  });
  const store = new MemoryTokenStore();
  await store.save({
    accessToken: 'at\r\nX-Injected: 1',
    tokenType: 'Bearer',
    scope: '',
    refreshToken: 'test-refresh-token',
    expiresAt: Date.now() + 3_600_000,
  });
  const auth = new ShikimoriAuth({
    oauth: client.oauth,
    credentials: { clientId: CLIENT_ID },
    tokenStore: store,
  });
  client.auth = auth;
  try {
    const error = await captureError(() => client.request('{ animes { id } }'), ShikimoriAuthError);
    assert.equal(error.reauthRequired, true);
    assert.equal(error.cause, undefined);
    // undici включила бы значение заголовка в сообщение отказа — здесь его нет
    assert.ok(!inspect(error, { depth: 10 }).includes('X-Injected'));
    assert.ok(!String(error).includes('X-Injected'));
    assert.equal(server.requests.length, 0);
  } finally {
    await client.close();
    await server.close();
  }
});

test('e2e: three parallel 401s with ShikimoriAuth give one refresh and retried requests', async () => {
  const server = await startMockServer([
    {
      match: (r) => r.headers.authorization === 'Bearer test-access-token',
      status: 401,
      body: fixture('unauthorized.json'),
    },
    {
      match: (r) => r.headers.authorization === 'Bearer test-access-token',
      status: 401,
      body: fixture('unauthorized.json'),
    },
    {
      match: (r) => r.headers.authorization === 'Bearer test-access-token',
      status: 401,
      body: fixture('unauthorized.json'),
    },
    { match: (r) => r.url === '/oauth/token', body: fixture('oauth-token-refreshed.json') },
    {
      match: (r) => r.headers.authorization === 'Bearer test-access-token-2',
      body: fixture('success-animes.json'),
    },
    {
      match: (r) => r.headers.authorization === 'Bearer test-access-token-2',
      body: fixture('success-animes.json'),
    },
    {
      match: (r) => r.headers.authorization === 'Bearer test-access-token-2',
      body: fixture('success-animes.json'),
    },
  ]);
  const client = new ShikimoriClient({
    userAgent: USER_AGENT,
    baseUrl: server.baseUrl,
    rateLimit: { minIntervalMs: 0, requestsPerSecond: 100, requestsPerMinute: 1_000, headroom: 0 },
  });
  const store = new MemoryTokenStore();
  await store.save({
    accessToken: 'test-access-token',
    tokenType: 'Bearer',
    scope: 'user_rates',
    refreshToken: 'test-refresh-token',
    expiresAt: Date.now() + 86_400_000,
  });
  const authEvents: ShikimoriEvent[] = [];
  const auth = new ShikimoriAuth({
    oauth: client.oauth,
    credentials: { clientId: CLIENT_ID, clientSecret: CLIENT_SECRET },
    tokenStore: store,
    onEvent: (event) => authEvents.push(event),
  });
  client.auth = auth;
  try {
    const results = await Promise.all([
      client.request('{ a }'),
      client.request('{ b }'),
      client.request('{ c }'),
    ]);
    assert.equal(results.length, 3);
    // ровно один refresh на три параллельных 401 (AUTH-2)
    assert.equal(tokenRequests(server.requests, '/oauth/token'), 1);
    assert.equal(server.requests.filter((r) => r.url === '/api/v3/titles/graphql').length, 6);
    const tokenUsages = server.requests
      .filter((r) => r.url === '/api/v3/titles/graphql')
      .map((r) => r.headers.authorization);
    assert.deepEqual(tokenUsages, [
      'Bearer test-access-token',
      'Bearer test-access-token',
      'Bearer test-access-token',
      'Bearer test-access-token-2',
      'Bearer test-access-token-2',
      'Bearer test-access-token-2',
    ]);
    // повторы прошли с новым токеном, refresh-токен ротирован и сохранён
    assert.equal(auth.currentAccessToken, 'test-access-token-2');
    assert.equal((await store.load())?.refreshToken, 'test-refresh-token-2');
    const kinds = authEvents.map((event) => event.type);
    assert.deepEqual(kinds, ['auth_refresh_start', 'auth_refresh_end']);
  } finally {
    await client.close();
    await server.close();
  }
});

test('e2e: proactive refresh by skew happens once before parallel requests', async () => {
  const server = await startMockServer([
    { match: (r) => r.url === '/oauth/token', body: fixture('oauth-token-refreshed.json') },
    {
      match: (r) => r.headers.authorization === 'Bearer test-access-token-2',
      body: fixture('success-animes.json'),
    },
    {
      match: (r) => r.headers.authorization === 'Bearer test-access-token-2',
      body: fixture('success-animes.json'),
    },
  ]);
  const client = new ShikimoriClient({
    userAgent: USER_AGENT,
    baseUrl: server.baseUrl,
    rateLimit: { minIntervalMs: 0, requestsPerSecond: 100, requestsPerMinute: 1_000, headroom: 0 },
  });
  const store = new MemoryTokenStore();
  // запас до истечения меньше skew (60 с): обновление запускается до acquire (API-5)
  await store.save({
    accessToken: 'test-access-token',
    tokenType: 'Bearer',
    scope: '',
    refreshToken: 'test-refresh-token',
    expiresAt: Date.now() + 30_000,
  });
  const auth = new ShikimoriAuth({
    oauth: client.oauth,
    credentials: { clientId: CLIENT_ID },
    tokenStore: store,
  });
  client.auth = auth;
  try {
    const results = await Promise.all([client.request('{ a }'), client.request('{ b }')]);
    assert.equal(results.length, 2);
    assert.equal(tokenRequests(server.requests, '/oauth/token'), 1);
    assert.equal(server.requests.filter((r) => r.url === '/api/v3/titles/graphql').length, 2);
    assert.ok(
      server.requests
        .filter((r) => r.url === '/api/v3/titles/graphql')
        .every((r) => r.headers.authorization === 'Bearer test-access-token-2'),
    );
  } finally {
    await client.close();
    await server.close();
  }
});

test('e2e: invalid_grant leads to reauth_required; auto mode continues anonymously', async () => {
  const server = await startMockServer([
    {
      match: (r) => r.headers.authorization === 'Bearer test-access-token',
      status: 401,
      body: fixture('unauthorized.json'),
    },
    {
      match: (r) => r.url === '/oauth/token',
      status: 400,
      body: fixture('oauth-error-invalid-grant.json'),
    },
    { match: (r) => r.headers.authorization === undefined, body: fixture('success-animes.json') },
  ]);
  const client = new ShikimoriClient({
    userAgent: USER_AGENT,
    baseUrl: server.baseUrl,
    rateLimit: { minIntervalMs: 0, requestsPerSecond: 100, requestsPerMinute: 1_000, headroom: 0 },
  });
  const store = new MemoryTokenStore();
  const seeded: TokenSet = {
    accessToken: 'test-access-token',
    tokenType: 'Bearer',
    scope: '',
    refreshToken: 'test-refresh-token',
    expiresAt: Date.now() + 86_400_000,
  };
  await store.save(seeded);
  const authEvents: ShikimoriEvent[] = [];
  const auth = new ShikimoriAuth({
    oauth: client.oauth,
    credentials: { clientId: CLIENT_ID },
    tokenStore: store,
    onEvent: (event) => authEvents.push(event),
  });
  client.auth = auth;
  try {
    // 401 → refresh → invalid_grant: запрос завершается ShikimoriAuthError
    const error = await captureError(() => client.request('{ a }'), ShikimoriAuthError);
    assert.equal(error.reauthRequired, true);
    assert.equal(auth.status, 'reauth_required');
    assert.equal(await store.load(), null);
    assert.ok(authEvents.some((event) => event.type === 'reauth_required'));

    // auto-режим продолжает анонимно: getAccessToken → null, запрос без токена
    assert.equal(await auth.getAccessToken(), null);
    const anonymous = await client.request('{ animes { id } }');
    assert.ok(Array.isArray((anonymous as { animes: unknown[] }).animes));
    assert.equal(tokenRequests(server.requests, '/oauth/token'), 1);
  } finally {
    await client.close();
    await server.close();
  }
});
