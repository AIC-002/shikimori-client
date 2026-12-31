// U25/U27-стиль для ShikimoriOAuth и ShikimoriAuth (§6.1): валидация конструкторов
// бросает синхронно, публичные async-методы невалидные аргументы отклоняют
// промисом, close() закрывает только собственный планировщик.

import test from 'node:test';
import assert from 'node:assert/strict';

import { ShikimoriAuth } from '../../src/auth/oauth-auth.ts';
import { MemoryTokenStore } from '../../src/auth/token-store.ts';
import {
  ShikimoriArgumentError,
  ShikimoriOAuthError,
  ShikimoriTimeoutError,
} from '../../src/errors.ts';
import { ShikimoriOAuth } from '../../src/oauth/client.ts';
import type { ShikimoriEvent } from '../../src/observability.ts';
import { ShikimoriScheduler } from '../../src/scheduler/scheduler.ts';

const USER_AGENT = 'oauth-validation-test/0';

test('ShikimoriOAuth constructor validates options synchronously', () => {
  assert.throws(() => new ShikimoriOAuth({ userAgent: '' }), ShikimoriArgumentError);
  assert.throws(() => new ShikimoriOAuth({ userAgent: '  ' }), ShikimoriArgumentError);
  assert.throws(
    () => new ShikimoriOAuth({ userAgent: USER_AGENT, timeoutMs: 0 }),
    ShikimoriArgumentError,
  );
  assert.throws(
    () =>
      new ShikimoriOAuth({
        userAgent: USER_AGENT,
        fetch: 'not a function' as unknown as typeof fetch,
      }),
    ShikimoriArgumentError,
  );
  assert.throws(
    () => new ShikimoriOAuth({ userAgent: USER_AGENT, baseUrl: 'ftp://shikimori.example' }),
    ShikimoriArgumentError,
  );
  // §4.10: http вне loopback запрещён; loopback разрешён
  assert.throws(
    () => new ShikimoriOAuth({ userAgent: USER_AGENT, baseUrl: 'http://shikimori.example' }),
    ShikimoriArgumentError,
  );
  assert.doesNotThrow(
    () => new ShikimoriOAuth({ userAgent: USER_AGENT, baseUrl: 'http://127.0.0.1:8500/' }),
  );
});

test('ShikimoriOAuth: async methods reject on invalid arguments, never throw sync', async () => {
  const oauth = new ShikimoriOAuth({ userAgent: USER_AGENT, baseUrl: 'http://127.0.0.1:8500' });
  await assert.rejects(
    oauth.refreshToken({ clientId: '', refreshToken: 'rt' }),
    ShikimoriArgumentError,
  );
  await assert.rejects(
    oauth.refreshToken({ clientId: 'cid', clientSecret: '', refreshToken: 'rt' }),
    ShikimoriArgumentError,
  );
  await assert.rejects(
    oauth.exchangeCode({ clientId: 'cid', code: '', redirectUri: 'http://127.0.0.1:8500/login' }),
    ShikimoriArgumentError,
  );
  await assert.rejects(
    oauth.exchangeCode({ clientId: 'cid', code: 'c', redirectUri: '' }),
    ShikimoriArgumentError,
  );
  await assert.rejects(
    oauth.exchangeCode({
      clientId: 'cid',
      code: 'c',
      redirectUri: 'http://127.0.0.1:8500/login',
      codeVerifier: '',
    }),
    ShikimoriArgumentError,
  );
  await assert.rejects(oauth.revoke({ clientId: 'cid', token: '' }), ShikimoriArgumentError);
  await assert.rejects(
    oauth.refreshToken({ clientId: 'cid', refreshToken: 'rt' }, { timeoutMs: -1 }),
    ShikimoriArgumentError,
  );
  // beginAuthorization — синхронный метод, бросает синхронно
  assert.throws(
    () =>
      oauth.beginAuthorization({
        clientId: 'cid',
        redirectUri: 'http://127.0.0.1:8500/login',
        scopes: [''],
      }),
    ShikimoriArgumentError,
  );
});

test('N1: userAgent with CR/LF is rejected synchronously by the oauth constructor', () => {
  assert.throws(() => new ShikimoriOAuth({ userAgent: 'audit/0\r\nX: 1' }), ShikimoriArgumentError);
});

test('ShikimoriOAuth: close() closes the own scheduler and leaves an injected one alone', async () => {
  const own = new ShikimoriOAuth({ userAgent: USER_AGENT, baseUrl: 'http://127.0.0.1:8500' });
  own.close();
  await assert.rejects(
    own.refreshToken({ clientId: 'cid', refreshToken: 'rt' }),
    (error: unknown) =>
      error instanceof Error && (error as { code?: unknown }).code === 'client_closed',
  );

  const shared = new ShikimoriScheduler({ minIntervalMs: 0 });
  const injected = new ShikimoriOAuth({
    userAgent: USER_AGENT,
    baseUrl: 'http://127.0.0.1:8500',
    scheduler: shared,
  });
  injected.close();
  // планировщик владельца жив — API-10
  await shared.acquire();
  shared.close();
});

test('ShikimoriOAuth: throwing onEvent listener does not fail the call', async () => {
  const oauth = new ShikimoriOAuth({
    userAgent: USER_AGENT,
    baseUrl: 'http://127.0.0.1:8500',
    scheduler: new ShikimoriScheduler({ minIntervalMs: 0 }),
    fetch: () =>
      Promise.resolve(
        new Response('{"access_token":"at","token_type":"Bearer","scope":""}', {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      ),
    onEvent: () => {
      throw new Error('listener broken');
    },
    logger: {
      error(message: string): void {
        assert.equal(message, 'onEvent listener failed');
      },
    },
  });
  const tokens = await oauth.refreshToken({ clientId: 'cid', refreshToken: 'rt' });
  assert.equal(tokens.accessToken, 'at');
});

test('ShikimoriAuth constructor validates options synchronously', () => {
  const oauth = new ShikimoriOAuth({ userAgent: USER_AGENT });
  const store = new MemoryTokenStore();
  assert.throws(
    () =>
      new ShikimoriAuth({
        oauth: undefined as unknown as ShikimoriOAuth,
        credentials: { clientId: 'cid' },
        tokenStore: store,
      }),
    ShikimoriArgumentError,
  );
  assert.throws(
    () =>
      new ShikimoriAuth({
        oauth,
        credentials: { clientId: '' },
        tokenStore: store,
      }),
    ShikimoriArgumentError,
  );
  assert.throws(
    () =>
      new ShikimoriAuth({
        oauth,
        credentials: { clientId: 'cid' },
        tokenStore: store,
        refreshSkewMs: -1,
      }),
    ShikimoriArgumentError,
  );
  // I4: clientSecret — undefined или непустая строка без управляющих символов
  for (const clientSecret of ['', 'sec\r\nX-Injected: 1', 'sec\u0000', 'sec\uD800']) {
    assert.throws(
      () =>
        new ShikimoriAuth({
          oauth,
          credentials: { clientId: 'cid', clientSecret },
          tokenStore: store,
        }),
      ShikimoriArgumentError,
      `clientSecret: ${JSON.stringify(clientSecret)}`,
    );
  }
  // N7: не-строковый clientId отвергается конструктором синхронно
  assert.throws(
    () =>
      new ShikimoriAuth({
        oauth,
        credentials: { clientId: 42 as unknown as string },
        tokenStore: store,
      }),
    ShikimoriArgumentError,
  );
});

test('B5: refreshRecovery is validated — confidential requires clientSecret, typos rejected', () => {
  const oauth = new ShikimoriOAuth({ userAgent: USER_AGENT });
  const store = new MemoryTokenStore();
  // AUTH-8: окно восстановления только у конфиденциального клиента
  assert.throws(
    () =>
      new ShikimoriAuth({
        oauth,
        credentials: { clientId: 'cid' },
        tokenStore: store,
        refreshRecovery: 'confidential',
      }),
    ShikimoriArgumentError,
  );
  // опечатка не должна молча давать 'none'
  assert.throws(
    () =>
      new ShikimoriAuth({
        oauth,
        credentials: { clientId: 'cid', clientSecret: 'sec' },
        tokenStore: store,
        refreshRecovery: 'confidentail' as unknown as 'confidential',
      }),
    ShikimoriArgumentError,
  );
  // допустимые комбинации по-прежнему работают
  assert.doesNotThrow(
    () =>
      new ShikimoriAuth({
        oauth,
        credentials: { clientId: 'cid', clientSecret: 'sec' },
        tokenStore: store,
        refreshRecovery: 'confidential',
      }),
  );
  assert.doesNotThrow(
    () =>
      new ShikimoriAuth({
        oauth,
        credentials: { clientId: 'cid', clientSecret: 'sec' },
        tokenStore: store,
        refreshRecovery: 'none',
      }),
  );
});

test('ShikimoriAuth: refresh without a refresh token rejects before any oauth call', async () => {
  const store = new MemoryTokenStore();
  await store.save({
    accessToken: 'access-only',
    tokenType: 'Bearer',
    scope: '',
    expiresAt: null,
  });
  const events: ShikimoriEvent[] = [];
  let oauthCalled = false;
  const oauth = new ShikimoriOAuth({
    userAgent: USER_AGENT,
    fetch: () => {
      oauthCalled = true;
      return Promise.resolve(new Response('{}'));
    },
  });
  const auth = new ShikimoriAuth({
    oauth,
    credentials: { clientId: 'cid' },
    tokenStore: store,
    onEvent: (event) => events.push(event),
  });
  await assert.rejects(
    auth.refresh(),
    (error: unknown) =>
      error instanceof Error && (error as { reauthRequired?: boolean }).reauthRequired === true,
  );
  assert.equal(oauthCalled, false);
  // auth_refresh_start не публикуется: сетевого обновления не было
  assert.equal(events.length, 0);
});

test('N6: caller abort with a library reason is rethrown as is (API-9)', async () => {
  const oauth = new ShikimoriOAuth({
    userAgent: USER_AGENT,
    baseUrl: 'http://127.0.0.1:8500',
    scheduler: new ShikimoriScheduler({ minIntervalMs: 0 }),
    fetch: () => Promise.reject(new Error('fetch must not be called')),
  });
  const reason = new ShikimoriTimeoutError({
    cause: undefined,
    url: 'http://127.0.0.1:8500/oauth/token',
    attempts: 1,
  });
  const controller = new AbortController();
  controller.abort(reason);
  const caught = await oauth
    .refreshToken({ clientId: 'cid', refreshToken: 'rt' }, { signal: controller.signal })
    .then(
      () => undefined,
      (error: unknown) => error,
    );
  assert.equal(caught, reason);
  oauth.close();
});

test('N6: oauth_call { ok: false } is published on caller abort, without kind', async () => {
  const events: ShikimoriEvent[] = [];
  const oauth = new ShikimoriOAuth({
    userAgent: USER_AGENT,
    baseUrl: 'http://127.0.0.1:8500',
    scheduler: new ShikimoriScheduler({ minIntervalMs: 0 }),
    onEvent: (event) => events.push(event),
  });
  const controller = new AbortController();
  const reason = new Error('caller aborted');
  controller.abort(reason);
  await assert.rejects(
    oauth.refreshToken({ clientId: 'cid', refreshToken: 'rt' }, { signal: controller.signal }),
    (error: unknown) => error === reason,
  );
  const calls = events.filter((event) => event.type === 'oauth_call');
  assert.equal(calls.length, 1);
  const call = calls[0];
  if (call?.type !== 'oauth_call') {
    assert.fail('missing oauth_call event');
  }
  assert.equal(call.ok, false);
  assert.equal(call.grant, 'refresh_token');
  assert.equal('kind' in call, false);
  oauth.close();
});

test('N6: oauth_call { ok: false } is published on a closed scheduler, without kind', async () => {
  const events: ShikimoriEvent[] = [];
  const scheduler = new ShikimoriScheduler({ minIntervalMs: 0 });
  const oauth = new ShikimoriOAuth({
    userAgent: USER_AGENT,
    baseUrl: 'http://127.0.0.1:8500',
    scheduler,
    onEvent: (event) => events.push(event),
  });
  scheduler.close();
  await assert.rejects(
    oauth.refreshToken({ clientId: 'cid', refreshToken: 'rt' }),
    (error: unknown) => (error as { code?: string }).code === 'client_closed',
  );
  const calls = events.filter((event) => event.type === 'oauth_call');
  assert.equal(calls.length, 1);
  const call = calls[0];
  if (call?.type !== 'oauth_call') {
    assert.fail('missing oauth_call event');
  }
  assert.equal(call.ok, false);
  assert.equal('kind' in call, false);
  oauth.close();
});

test('ShikimoriOAuth: no retries at the OAuth layer — one attempt on network failure (AUTH-1)', async () => {
  let fetchCalls = 0;
  const oauth = new ShikimoriOAuth({
    userAgent: USER_AGENT,
    fetch: () => {
      fetchCalls += 1;
      return Promise.reject(new TypeError('fetch failed'));
    },
  });
  const error = await oauth
    .refreshToken({ clientId: 'cid', clientSecret: 'sec', refreshToken: 'rt' })
    .then(
      () => undefined,
      (caught: unknown) => caught,
    );
  assert.ok(error instanceof ShikimoriOAuthError);
  assert.equal(error.kind, 'network_error');
  assert.equal(error.temporary, true);
  assert.equal(fetchCalls, 1);
});
