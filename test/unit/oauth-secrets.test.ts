// OBS-2/OBS-4 для слоя авторизации (§5.12): ни message/toString()/stack ошибок,
// ни util.inspect, ни события, ни записи логгера не содержат значений
// access/refresh-токенов, client_secret, кода авторизации, code_verifier,
// code_challenge, state; authorize URL содержит client_id/state/code_challenge,
// но не верификатор и не секрет; поле code ошибки библиотеки остаётся читаемым.

import test from 'node:test';
import assert from 'node:assert/strict';
import { inspect } from 'node:util';

import { ShikimoriClient } from '../../src/client.ts';
import { ShikimoriAuth } from '../../src/auth/oauth-auth.ts';
import { MemoryTokenStore } from '../../src/auth/token-store.ts';
import type { TokenSet } from '../../src/auth/token-store.ts';
import { ShikimoriAuthError, ShikimoriOAuthError } from '../../src/errors.ts';
import { ShikimoriOAuth } from '../../src/oauth/client.ts';
import type { ShikimoriEvent, ShikimoriLogFields } from '../../src/observability.ts';
import { ShikimoriScheduler } from '../../src/scheduler/scheduler.ts';

const CLIENT_ID = 'public-client-id';
const CLIENT_SECRET = 'SECRET-client-secret-value';
const ACCESS_TOKEN = 'SECRET-access-token-value';
const REFRESH_TOKEN = 'SECRET-refresh-token-value';
const AUTH_CODE = 'SECRET-authorization-code';
const REDIRECT_URI = 'http://127.0.0.1:8500/login';

const RED_ZONE: readonly string[] = [ACCESS_TOKEN, REFRESH_TOKEN, CLIENT_SECRET, AUTH_CODE];

const FAST_LIMITS = {
  minIntervalMs: 0,
  requestsPerSecond: 100,
  requestsPerMinute: 1_000,
  headroom: 0,
} as const;

function jsonResponse(status: number, body: string): Response {
  return new Response(body, {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

// C4: стек и глубокий inspect — те же исходящие поверхности, что message/toString
function errorSurfaces(error: unknown): string[] {
  if (!(error instanceof Error)) {
    return [String(error)];
  }
  return [error.message, String(error), error.stack ?? '', inspect(error, { depth: 10 })];
}

test('OBS: authorize URL carries client_id/state/challenge but never verifier or secret', () => {
  const oauth = new ShikimoriOAuth({ userAgent: 'secrets-test/0' });
  const pending = oauth.beginAuthorization({
    clientId: CLIENT_ID,
    redirectUri: REDIRECT_URI,
    scopes: ['user_rates'],
  });
  assert.ok(pending.url.includes(CLIENT_ID));
  assert.ok(pending.url.includes(pending.state));
  assert.ok(pending.url.includes(pending.codeChallenge));
  assert.ok(!pending.url.includes(pending.codeVerifier));
  assert.ok(!pending.url.includes(CLIENT_SECRET));
});

test('OBS: no secret appears in errors, events or logs across the OAuth flows', async () => {
  const oauthEvents: ShikimoriEvent[] = [];
  const authEvents: ShikimoriEvent[] = [];
  const logEntries: string[] = [];
  const logger = {
    debug(message: string, fields?: ShikimoriLogFields): void {
      logEntries.push(`${message} ${JSON.stringify(fields ?? {})}`);
    },
    info(message: string, fields?: ShikimoriLogFields): void {
      logEntries.push(`${message} ${JSON.stringify(fields ?? {})}`);
    },
    warn(message: string, fields?: ShikimoriLogFields): void {
      logEntries.push(`${message} ${JSON.stringify(fields ?? {})}`);
    },
    error(message: string, fields?: ShikimoriLogFields): void {
      logEntries.push(`${message} ${JSON.stringify(fields ?? {})}`);
    },
  };
  // «Злой» сервер: повторяет в error_description секреты, реально пришедшие
  // в форме вызова (реалистичная модель — сервер знает только отправленное)
  const evilFetch: typeof globalThis.fetch = (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const body = typeof init?.body === 'string' ? init.body : '';
    const form = new URLSearchParams(body);
    const echoed = ['client_secret', 'code', 'code_verifier', 'refresh_token', 'token']
      .map((field) => form.get(field))
      .filter((value): value is string => value !== null && value !== '')
      .join(' ');
    if (url.endsWith('/oauth/revoke')) {
      return Promise.resolve(
        jsonResponse(400, `{"error":"invalid_request","error_description":"saw ${echoed}"}`),
      );
    }
    return Promise.resolve(
      jsonResponse(400, `{"error":"invalid_grant","error_description":"saw ${echoed}"}`),
    );
  };

  const directOauth = new ShikimoriOAuth({
    userAgent: 'secrets-test/0',
    fetch: evilFetch,
    scheduler: new ShikimoriScheduler({ ...FAST_LIMITS }),
    onEvent: (event) => oauthEvents.push(event),
  });
  const store = new MemoryTokenStore();
  const seeded: TokenSet = {
    accessToken: ACCESS_TOKEN,
    tokenType: 'Bearer',
    scope: '',
    refreshToken: REFRESH_TOKEN,
    expiresAt: null,
  };
  await store.save(seeded);
  const auth = new ShikimoriAuth({
    oauth: directOauth,
    credentials: { clientId: CLIENT_ID, clientSecret: CLIENT_SECRET },
    tokenStore: store,
    logger,
    onEvent: (event) => authEvents.push(event),
  });

  const pending = auth.beginAuthorization({ redirectUri: REDIRECT_URI, scopes: [] });
  const outgoing: string[] = [];

  const exchangeError = await auth
    .completeAuthorization(pending, {
      callbackUrl: `${REDIRECT_URI}?code=${AUTH_CODE}&state=${pending.state}`,
    })
    .then(
      () => undefined,
      (error: unknown) => error,
    );
  assert.ok(exchangeError instanceof ShikimoriOAuthError);
  assert.equal(exchangeError.code, 'oauth_error');
  assert.ok(exchangeError.errorDescription?.includes('[REDACTED]'));
  outgoing.push(...errorSurfaces(exchangeError), JSON.stringify(exchangeError));

  const refreshError = await auth.refresh().then(
    () => undefined,
    (error: unknown) => error,
  );
  assert.ok(refreshError instanceof ShikimoriAuthError);
  assert.equal(refreshError.reauthRequired, true);
  outgoing.push(...errorSurfaces(refreshError), JSON.stringify(refreshError));

  // Ни state, ни code_verifier, ни code_challenge не выходят наружу, хотя
  // известны библиотеке (code_challenge публичен только в authorize URL)
  outgoing.push(JSON.stringify(oauthEvents), JSON.stringify(authEvents), ...logEntries);
  for (const text of outgoing) {
    for (const secret of [
      ...RED_ZONE,
      pending.state,
      pending.codeVerifier,
      pending.codeChallenge,
    ]) {
      assert.ok(!text.includes(secret), `secret leaked: ${secret}`);
    }
  }
  // код ошибки библиотеки читаем после шлюза (OBS-4)
  assert.equal(refreshError.code, 'unauthorized');
  assert.equal(exchangeError.code, 'oauth_error');
  assert.ok(authEvents.some((event) => event.type === 'reauth_required'));
});

test('OBS: revoke failure surfaces no token values', async () => {
  const oauth = new ShikimoriOAuth({
    userAgent: 'secrets-test/0',
    scheduler: new ShikimoriScheduler({ ...FAST_LIMITS }),
    fetch: (_input, init) => {
      const body = typeof init?.body === 'string' ? init.body : '';
      const token = new URLSearchParams(body).get('token') ?? '';
      return Promise.resolve(
        jsonResponse(500, `{"error":"server_error","error_description":"cannot revoke ${token}"}`),
      );
    },
  });
  const error = await oauth
    .revoke({ clientId: CLIENT_ID, clientSecret: CLIENT_SECRET, token: REFRESH_TOKEN })
    .then(
      () => undefined,
      (caught: unknown) => caught,
    );
  assert.ok(error instanceof ShikimoriOAuthError);
  assert.equal(error.kind, 'server_error');
  assert.equal(error.errorDescription, 'cannot revoke [REDACTED]');
  for (const surface of errorSurfaces(error)) {
    assert.ok(!surface.includes(REFRESH_TOKEN));
  }
});

test('OBS (C4): a throwing fetch surfaces no secret through cause chains', async () => {
  const oauth = new ShikimoriOAuth({
    userAgent: 'secrets-test/0',
    scheduler: new ShikimoriScheduler({ ...FAST_LIMITS }),
    // как undici: сетевой сбой без тела запроса в сообщении; cause цепочка
    // системных ошибок сохраняется намеренно (systemErrorCode, U15)
    fetch: () => Promise.reject(new TypeError('fetch failed')),
  });
  const error = await oauth
    .refreshToken({ clientId: CLIENT_ID, clientSecret: CLIENT_SECRET, refreshToken: REFRESH_TOKEN })
    .then(
      () => undefined,
      (caught: unknown) => caught,
    );
  assert.ok(error instanceof ShikimoriOAuthError);
  assert.equal(error.kind, 'network_error');
  assert.equal(error.temporary, true);
  for (const surface of errorSurfaces(error)) {
    assert.ok(!surface.includes(REFRESH_TOKEN), 'refresh token leaked');
    assert.ok(!surface.includes(CLIENT_SECRET), 'client secret leaked');
  }
});

test('OBS (C4/B2): a poisoned stored token never reaches the Authorization surface', async () => {
  const poisoned = 'SECRET-poisoned\r\nX-Injected: 1';
  let sawAuthorization = false;
  const fetchSpy: typeof globalThis.fetch = (_input, init) => {
    const headers = new Headers(init?.headers);
    sawAuthorization = headers.has('authorization');
    return Promise.resolve(jsonResponse(200, JSON.stringify({ data: { animes: [{ id: '1' }] } })));
  };
  const client = new ShikimoriClient({
    userAgent: 'secrets-test/0',
    baseUrl: 'http://127.0.0.1:8500',
    fetch: fetchSpy,
    retries: 0,
    rateLimit: { ...FAST_LIMITS },
  });
  const store = new MemoryTokenStore();
  await store.save({
    accessToken: poisoned,
    tokenType: 'Bearer',
    scope: '',
    refreshToken: REFRESH_TOKEN,
    expiresAt: Date.now() + 3_600_000,
  });
  const auth = new ShikimoriAuth({
    oauth: client.oauth,
    credentials: { clientId: CLIENT_ID },
    tokenStore: store,
  });
  client.auth = auth;
  try {
    const error = await client.request('{ animes { id } }').then(
      () => undefined,
      (caught: unknown) => caught,
    );
    assert.ok(error instanceof ShikimoriAuthError);
    assert.equal(error.reauthRequired, true);
    assert.equal(sawAuthorization, false);
    for (const surface of errorSurfaces(error)) {
      assert.ok(!surface.includes('X-Injected'));
      assert.ok(!surface.includes(poisoned));
    }
  } finally {
    await client.close();
  }
});

test('OBS (L2): a live auth instance exposes no secrets on its enumerable surface', async () => {
  const oauth = new ShikimoriOAuth({
    userAgent: 'secrets-test/0',
    scheduler: new ShikimoriScheduler({ ...FAST_LIMITS }),
  });
  const store = new MemoryTokenStore();
  await store.save({
    accessToken: ACCESS_TOKEN,
    tokenType: 'Bearer',
    scope: '',
    refreshToken: REFRESH_TOKEN,
    expiresAt: Date.now() + 3_600_000,
  });
  const auth = new ShikimoriAuth({
    oauth,
    credentials: { clientId: CLIENT_ID, clientSecret: CLIENT_SECRET },
    tokenStore: store,
  });
  try {
    await auth.getAccessToken();

    const originalLog = console.log;
    let logged = '';
    console.log = ((...args: unknown[]) => {
      logged += args.map((arg) => JSON.stringify(arg)).join(' ');
    }) as typeof console.log;
    try {
      console.log(auth);
    } finally {
      console.log = originalLog;
    }

    const surfaces = [
      inspect(auth, { depth: 10 }),
      logged,
      JSON.stringify(auth),
      JSON.stringify({ ...auth }),
    ];
    for (const text of surfaces) {
      for (const secret of RED_ZONE) {
        assert.ok(!text.includes(secret), `secret leaked on a live instance: ${secret}`);
      }
    }
    // диагностика не пуста: статус остаётся виден
    assert.equal(auth.status, 'authorized');
  } finally {
    oauth.close();
  }
});

test('OBS (I1): an oversized stored token is rejected before I/O', async () => {
  let fetchCalls = 0;
  const fetchSpy: typeof globalThis.fetch = () => {
    fetchCalls += 1;
    return Promise.resolve(jsonResponse(200, JSON.stringify({ data: { animes: [{ id: '1' }] } })));
  };
  const client = new ShikimoriClient({
    userAgent: 'secrets-test/0',
    baseUrl: 'http://127.0.0.1:8500',
    fetch: fetchSpy,
    retries: 0,
    rateLimit: { ...FAST_LIMITS },
  });
  const store = new MemoryTokenStore();
  await store.save({
    accessToken: 'a'.repeat(8193),
    tokenType: 'Bearer',
    scope: '',
    refreshToken: REFRESH_TOKEN,
    expiresAt: Date.now() + 3_600_000,
  });
  const auth = new ShikimoriAuth({
    oauth: client.oauth,
    credentials: { clientId: CLIENT_ID },
    tokenStore: store,
  });
  client.auth = auth;
  try {
    const error = await client.request('{ animes { id } }').then(
      () => undefined,
      (caught: unknown) => caught,
    );
    assert.ok(error instanceof ShikimoriAuthError);
    assert.equal(error.reauthRequired, true);
    assert.equal(fetchCalls, 0);
  } finally {
    await client.close();
  }
});
